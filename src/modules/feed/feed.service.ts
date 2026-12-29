import { Types, isValidObjectId, type PipelineStage } from 'mongoose';
import { z } from 'zod';
import { AppError } from '../../utils/AppError';
import { BrandProfileModel } from '../brands/brandProfile.model';
import { brandBriefs } from '../brands/brands.service';
import { CampaignApplicationModel, CampaignModel } from '../campaigns/campaign.models';
import { campaignsForCreator } from '../campaigns/campaigns.service';
import { NicheModel } from '../catalog/catalog.models';
import { CreatorProfileModel } from '../creators/creatorProfile.model';
import { catalogNames, listedCreatorsPipeline, rowHandles, toCard, type CreatorCard, type ListedRow } from '../discovery/discovery.service';
import { InstagramMediaSnapshotModel } from '../instagram/instagramSnapshots.model';
import { getPlatformSettings } from '../settings/platformSettings';
import { maskIdentity } from '../social/contactDetails';
import { engagementFor, type Engagement } from '../social/engagement.service';
import { followedAmong, requireApprovedCreator, type Viewer } from '../social/follows.service';
import { FollowModel, ReactionModel } from '../social/social.models';

/*
 * The feed. Brands see listed creators; approved creators see open campaign posts.
 *
 * Ranking: a niche match always comes first (the tier), then a score made of
 * shared niches, whether the account is followed, and freshness or quality.
 *
 * Paging: the cursor holds the time of the first page and the last item's
 * score. Every page is scored as of that first time, so posts and follows
 * that arrive while someone scrolls cannot shift the list under them.
 */

export const FEED_TABS = ['for_you', 'following', 'saved'] as const;
export type FeedTab = (typeof FEED_TABS)[number];

const HOUR_MS = 60 * 60 * 1000;
const TIER = 1000;
const MEDIA_PER_CREATOR = 5;
const STORY_LIMIT = 20;
const SUGGESTION_LIMIT = 5;
/** A ring lights up when there is something this new. */
const FRESH_MS = 72 * HOUR_MS;

/** Why an item is shown: shares a niche, a post open to every niche, or neither. */
export type FeedReason = 'niche' | 'open' | 'suggested';

const cursorSchema = z.object({ t: z.number().int().positive(), s: z.number(), id: z.string().refine((v) => isValidObjectId(v)) });
type Cursor = z.infer<typeof cursorSchema>;

function encodeCursor(c: Cursor): string {
  return Buffer.from(JSON.stringify(c)).toString('base64url');
}

function decodeCursor(raw: string | undefined): Cursor | null {
  if (!raw) return null;
  try {
    return cursorSchema.parse(JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')));
  } catch {
    throw new AppError(400, 'INVALID_CURSOR', 'Reload the feed and try again');
  }
}

interface Page {
  tab: FeedTab;
  cursor?: string;
  limit: number;
}

async function nichesOf(viewer: Viewer): Promise<Types.ObjectId[]> {
  const profile = viewer.role === 'buyer'
    ? await BrandProfileModel.findOne({ userId: viewer.userId }).select('nicheIds').lean()
    : await CreatorProfileModel.findOne({ userId: viewer.userId }).select('nicheIds').lean();
  if (!profile?.nicheIds?.length) return [];
  // A niche an admin switched off no longer matches anything
  const active = await NicheModel.find({ _id: { $in: profile.nicheIds }, active: true }).select('_id').lean();
  return active.map((n) => n._id);
}

async function followedIds(userId: string, asOf: Date): Promise<Types.ObjectId[]> {
  const rows = await FollowModel.find({ followerId: userId, createdAt: { $lte: asOf } }).select('followeeId').lean();
  return rows.map((r) => r.followeeId);
}

/** `weight` for something brand new, halving about every 0.7 × `days`. */
function freshness(date: string, asOf: Date, days: number, weight: number) {
  const ageDays = { $divide: [{ $max: [0, { $subtract: [asOf, { $ifNull: [date, new Date(0)] }] }] }, 24 * HOUR_MS] };
  return { $multiply: [weight, { $exp: { $multiply: [-1, { $divide: [ageDays, days] }] } }] };
}

const shared = (niches: Types.ObjectId[]) => ({ $size: { $setIntersection: [{ $ifNull: ['$nicheIds', []] }, niches] } });

/** Highest score first, continuing after the cursor. One extra row tells whether there is a next page. */
function pageStages(cursor: Cursor | null, limit: number): PipelineStage[] {
  const after = cursor ? [{ $match: { $or: [{ score: { $lt: cursor.s } }, { score: cursor.s, _id: { $gt: new Types.ObjectId(cursor.id) } }] } }] : [];
  return [...after, { $sort: { score: -1, _id: 1 } }, { $limit: limit + 1 }];
}

function cut<T extends { _id: Types.ObjectId; score: number }>(rows: T[], limit: number, asOf: Date) {
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { page, nextCursor: rows.length > limit && last ? encodeCursor({ t: asOf.getTime(), s: last.score, id: String(last._id) }) : null };
}

// ---------------------------------------------------------------------------
// Brands: creators
// ---------------------------------------------------------------------------

type CreatorRow = ListedRow & { _id: Types.ObjectId; score: number; matched: number };

export interface FeedMedia {
  id: string;
  kind: 'image' | 'video';
  /** The image, or the video file when Instagram shares it */
  url?: string;
  posterUrl?: string;
  caption?: string;
  postedAt?: Date;
}

export interface CreatorFeedItem {
  type: 'creator';
  id: string;
  reason: FeedReason;
  following: boolean;
  engagement: Engagement;
  creator: CreatorCard;
  media: FeedMedia[];
}

function rankedCreators(match: Record<string, unknown>, niches: Types.ObjectId[], followed: Types.ObjectId[], asOf: Date, useTiers: boolean): PipelineStage[] {
  return [
    ...listedCreatorsPipeline(match),
    {
      $lookup: {
        from: 'instagramMediaSnapshots',
        let: { ig: '$ig.igUserId', connected: '$fromInstagram' },
        localField: 'userId',
        foreignField: 'userId',
        as: 'latest',
        pipeline: [{ $match: { $expr: { $and: ['$$connected', { $eq: ['$igUserId', '$$ig'] }] } } }, { $sort: { postedAt: -1 } }, { $limit: 1 }, { $project: { _id: 0, postedAt: 1 } }],
      },
    },
    { $set: { matched: shared(niches), startingPricePaise: { $min: '$services.pricePaise' }, latestAt: { $first: '$latest.postedAt' } } },
    {
      $set: {
        score: {
          $round: [
            {
              $add: [
                useTiers ? { $cond: [{ $gt: ['$matched', 0] }, TIER, 0] } : 0,
                { $multiply: ['$matched', 10] },
                { $cond: [{ $in: ['$userId', followed] }, 15, 0] },
                freshness('$latestAt', asOf, 7, 40),
                { $multiply: [{ $ifNull: ['$rating.average', 0] }, 4] },
                // Engagement rate, capped at 10% so one viral account does not lead forever
                { $min: [20, { $divide: [{ $ifNull: ['$engagementRateBp', 0] }, 50] }] },
              ],
            },
            4,
          ],
        },
      },
    },
  ];
}

async function mediaFor(rows: CreatorRow[]): Promise<FeedMedia[][]> {
  return Promise.all(
    rows.map(async (row) => {
      if (!row.fromInstagram || !row.ig?.igUserId) return [];
      const media = await InstagramMediaSnapshotModel.find({ userId: row.userId, igUserId: row.ig.igUserId })
        .sort({ postedAt: -1 })
        .limit(MEDIA_PER_CREATOR)
        .select('caption mediaType thumbnailUrl mediaUrl postedAt')
        .lean();
      return media.map((m) => {
        const video = m.mediaType === 'VIDEO';
        return {
          id: String(m._id),
          kind: video ? ('video' as const) : ('image' as const),
          url: m.mediaUrl ?? (video ? undefined : (m.thumbnailUrl ?? undefined)),
          posterUrl: video ? (m.thumbnailUrl ?? undefined) : undefined,
          caption: maskIdentity(m.caption, rowHandles(row))?.slice(0, 200) ?? undefined,
          postedAt: m.postedAt ?? undefined,
        };
      });
    }),
  );
}

async function creatorItems(viewer: Viewer, rows: CreatorRow[]): Promise<CreatorFeedItem[]> {
  const ids = rows.map((r) => r.userId);
  const [names, { platformFeeBps }, media, engagement, following] = await Promise.all([
    catalogNames(),
    getPlatformSettings(),
    mediaFor(rows),
    engagementFor(viewer.userId, 'creator', ids),
    followedAmong(viewer.userId, ids),
  ]);
  return rows.map((row, i) => {
    const id = String(row.userId);
    return {
      type: 'creator',
      id,
      reason: row.matched > 0 ? 'niche' : 'suggested',
      following: following.has(id),
      engagement: engagement.get(id)!,
      creator: toCard(row, names, platformFeeBps),
      media: media[i]!,
    };
  });
}

// ---------------------------------------------------------------------------
// Creators: campaign posts
// ---------------------------------------------------------------------------

export interface CampaignFeedItem {
  type: 'campaign';
  id: string;
  reason: FeedReason;
  following: boolean;
  engagement: Engagement;
  campaign: Awaited<ReturnType<typeof campaignsForCreator>>[number];
}

interface CampaignRow {
  _id: Types.ObjectId;
  buyerId: Types.ObjectId;
  nicheIds: Types.ObjectId[];
  score: number;
  matched: number;
}

const openPosts = (asOf: Date) => ({ status: 'open', applyBy: { $gt: new Date() }, approvedAt: { $lte: asOf } });

function rankedCampaigns(match: Record<string, unknown>, niches: Types.ObjectId[], followed: Types.ObjectId[], applied: Types.ObjectId[], asOf: Date, useTiers: boolean): PipelineStage[] {
  return [
    { $match: match },
    { $lookup: { from: 'users', localField: 'buyerId', foreignField: '_id', as: 'buyer', pipeline: [{ $match: { status: 'active' } }, { $project: { _id: 1 } }] } },
    { $match: { 'buyer.0': { $exists: true } } },
    { $project: { buyerId: 1, nicheIds: 1, approvedAt: 1, matched: shared(niches) } },
    {
      $set: {
        // Shares a niche, then open to every niche, then the rest
        tier: useTiers ? { $switch: { branches: [{ case: { $gt: ['$matched', 0] }, then: 2 }, { case: { $eq: [{ $size: '$nicheIds' }, 0] }, then: 1 }], default: 0 } } : 0,
        base: {
          $add: [
            { $multiply: ['$matched', 10] },
            { $cond: [{ $in: ['$buyerId', followed] }, 30, 0] },
            { $cond: [{ $in: ['$_id', applied] }, -40, 0] },
            freshness('$approvedAt', asOf, 7, 60),
          ],
        },
      },
    },
    // Each further post by the same brand drops a little, so one brand cannot fill the feed
    { $setWindowFields: { partitionBy: { brand: '$buyerId', tier: '$tier' }, sortBy: { base: -1 }, output: { nth: { $documentNumber: {} } } } },
    { $set: { score: { $round: [{ $add: [{ $multiply: ['$tier', TIER] }, '$base', { $multiply: [-15, { $min: [6, { $subtract: ['$nth', 1] }] }] }] }, 4] } } },
  ];
}

async function campaignItems(viewer: Viewer, rows: Pick<CampaignRow, '_id' | 'buyerId' | 'nicheIds' | 'matched'>[]): Promise<CampaignFeedItem[]> {
  const ids = rows.map((r) => r._id);
  const docs = await CampaignModel.find({ _id: { $in: ids } });
  const byId = new Map(docs.map((d) => [String(d._id), d]));
  const present = rows.filter((r) => byId.has(String(r._id)));
  const [views, engagement, following] = await Promise.all([
    campaignsForCreator(viewer.userId, present.map((r) => byId.get(String(r._id))!), true),
    engagementFor(viewer.userId, 'campaign', ids),
    followedAmong(viewer.userId, rows.map((r) => r.buyerId)),
  ]);
  return present.map((r, i) => {
    const id = String(r._id);
    return {
      type: 'campaign',
      id,
      reason: r.matched > 0 ? 'niche' : r.nicheIds.length ? 'suggested' : 'open',
      following: following.has(String(r.buyerId)),
      engagement: engagement.get(id)!,
      campaign: views[i]!,
    };
  });
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

type FeedItem = CreatorFeedItem | CampaignFeedItem;

/** Saved items, last saved first. Items no longer available are left out. */
async function savedPage(viewer: Viewer, niches: Types.ObjectId[], cursor: Cursor | null, limit: number) {
  const type = viewer.role === 'buyer' ? 'creator' : 'campaign';
  const saves = await ReactionModel.find({ userId: viewer.userId, kind: 'save', targetType: type, ...(cursor ? { _id: { $lt: new Types.ObjectId(cursor.id) } } : {}) })
    .sort({ _id: -1 })
    .limit(limit + 1)
    .lean();
  const page = saves.slice(0, limit);
  const ids = page.map((s) => s.targetId);
  const now = new Date();
  let items: FeedItem[];
  if (type === 'creator') {
    items = await creatorItems(viewer, await CreatorProfileModel.aggregate<CreatorRow>(rankedCreators({ userId: { $in: ids } }, niches, [], now, false)));
  } else {
    items = await campaignItems(viewer, await CampaignModel.aggregate<CampaignRow>(rankedCampaigns({ ...openPosts(now), _id: { $in: ids } }, niches, [], [], now, false)));
  }
  const byId = new Map(items.map((i) => [i.id, i]));
  return {
    items: ids.map((id) => byId.get(String(id))).filter((i): i is FeedItem => Boolean(i)),
    nextCursor: saves.length > limit ? encodeCursor({ t: now.getTime(), s: 0, id: String(page[page.length - 1]!._id) }) : null,
  };
}

export async function getFeed(viewer: Viewer, query: Page) {
  if (viewer.role === 'creator') await requireApprovedCreator(viewer.userId);
  const cursor = decodeCursor(query.cursor);
  const asOf = cursor ? new Date(cursor.t) : new Date();
  const niches = await nichesOf(viewer);
  const needsNiches = niches.length === 0;
  if (query.tab === 'saved') return { ...(await savedPage(viewer, niches, cursor, query.limit)), needsNiches };

  const followed = await followedIds(viewer.userId, asOf);
  const following = query.tab === 'following';
  if (following && !followed.length) return { items: [] as FeedItem[], nextCursor: null, needsNiches };

  if (viewer.role === 'buyer') {
    const rows = await CreatorProfileModel.aggregate<CreatorRow>([
      ...rankedCreators(following ? { userId: { $in: followed } } : {}, niches, followed, asOf, !following),
      ...pageStages(cursor, query.limit),
    ]);
    const { page, nextCursor } = cut(rows, query.limit, asOf);
    return { items: await creatorItems(viewer, page), nextCursor, needsNiches };
  }

  const applied = await CampaignApplicationModel.find({ creatorId: viewer.userId, status: { $ne: 'withdrawn' }, createdAt: { $lte: asOf } }).distinct('campaignId');
  const rows = await CampaignModel.aggregate<CampaignRow>([
    ...rankedCampaigns({ ...openPosts(asOf), ...(following ? { buyerId: { $in: followed } } : {}) }, niches, followed, applied, asOf, !following),
    ...pageStages(cursor, query.limit),
  ]);
  const { page, nextCursor } = cut(rows, query.limit, asOf);
  return { items: await campaignItems(viewer, page), nextCursor, needsNiches };
}

// ---------------------------------------------------------------------------
// The ring row and "suggested for you"
// ---------------------------------------------------------------------------

interface RailEntry {
  id: string;
  name: string;
  imageUrl?: string;
  /** Shared niches, or what makes the account relevant */
  detail?: string;
}

export async function getRail(viewer: Viewer) {
  if (viewer.role === 'creator') await requireApprovedCreator(viewer.userId);
  const now = new Date();
  const [niches, followed] = await Promise.all([nichesOf(viewer), followedIds(viewer.userId, now)]);
  const fresh = (at?: Date | null) => Boolean(at && now.getTime() - at.getTime() < FRESH_MS);
  const newest = (a: { at?: Date }, b: { at?: Date }) => (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0);
  type Story = RailEntry & { at?: Date };
  const finish = (stories: Story[], suggestions: RailEntry[]) => ({
    stories: stories.sort(newest).slice(0, STORY_LIMIT).map(({ at, ...s }) => ({ ...s, hasNew: fresh(at) })),
    suggestions: suggestions.slice(0, SUGGESTION_LIMIT),
  });

  if (viewer.role === 'buyer') {
    type Row = CreatorRow & { latestAt?: Date };
    const [mine, others, names] = await Promise.all([
      followed.length ? CreatorProfileModel.aggregate<Row>(rankedCreators({ userId: { $in: followed } }, niches, [], now, false)) : [],
      CreatorProfileModel.aggregate<Row>([...rankedCreators({ userId: { $nin: followed } }, niches, [], now, true), { $sort: { score: -1, _id: 1 } }, { $limit: SUGGESTION_LIMIT }]),
      catalogNames(),
    ]);
    const entry = (r: Row): RailEntry => ({
      id: String(r.userId),
      name: r.user.name,
      imageUrl: r.fromInstagram ? r.ig?.profilePictureUrl : undefined,
      detail: (r.nicheIds ?? []).map((id) => names.niches.get(String(id))).filter((n) => n?.active).map((n) => n!.name).slice(0, 2).join(' · ') || undefined,
    });
    return finish(mine.map((r) => ({ ...entry(r), at: r.latestAt ?? undefined })), others.map(entry));
  }

  // Creators: brands, by their newest open post
  const rows = await CampaignModel.aggregate<CampaignRow & { approvedAt: Date }>([
    ...rankedCampaigns(openPosts(now), niches, [], [], now, true),
    { $sort: { score: -1, _id: 1 } },
  ]);
  const newestBy = new Map<string, Date>();
  const order: string[] = [];
  for (const r of rows) {
    const id = String(r.buyerId);
    if (!newestBy.has(id)) order.push(id);
    if (!newestBy.has(id) || newestBy.get(id)! < r.approvedAt) newestBy.set(id, r.approvedAt);
  }
  const mine = followed.map(String);
  const suggested = order.filter((id) => !mine.includes(id)).slice(0, SUGGESTION_LIMIT);
  const briefs = await brandBriefs([...mine, ...suggested]);
  const posts = new Map<string, number>();
  for (const r of rows) posts.set(String(r.buyerId), (posts.get(String(r.buyerId)) ?? 0) + 1);
  const entry = (id: string): RailEntry | null => {
    const b = briefs.get(id);
    const n = posts.get(id) ?? 0;
    return b ? { id, name: b.name, imageUrl: b.logoUrl, detail: n ? `${n} open ${n === 1 ? 'post' : 'posts'}` : undefined } : null;
  };
  const present = (ids: string[]) => ids.map(entry).filter((e): e is RailEntry => Boolean(e));
  return finish(present(mine).map((e) => ({ ...e, at: newestBy.get(e.id) })), present(suggested));
}
