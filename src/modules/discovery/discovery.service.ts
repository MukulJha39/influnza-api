import { Types, type PipelineStage } from 'mongoose';
import { escapeRegex } from '../../utils/validation';
import { NicheModel, ServiceCategoryModel } from '../catalog/catalog.models';
import { CreatorProfileModel } from '../creators/creatorProfile.model';
import { InstagramMediaSnapshotModel } from '../instagram/instagramSnapshots.model';
import { CreatorServiceModel } from '../services/creatorService.model';
import { maskIdentity } from '../social/contactDetails';
import { FollowModel } from '../social/social.models';
import { imageUrl, type StoredImage } from '../uploads/imageUploads.service';
import { creatorPriceRange, getPlatformSettings, listPriceFor } from '../settings/platformSettings';

/**
 * Public creator discovery (Milestone 5).
 *
 * Everything is computed from the source collections on each request, so a
 * suspension, revoked Instagram connection or paused service takes effect
 * immediately. The starting $match uses the review/verification index; the
 * rest runs over approved creators only. If that set grows into the tens of
 * thousands, denormalize a listing document instead.
 */

export const DISCOVERY_SORTS = ['followers', 'engagement', 'rating', 'price_asc', 'price_desc', 'newest'] as const;
export type DiscoverySort = (typeof DISCOVERY_SORTS)[number];

export interface DiscoveryQuery {
  q?: string;
  niche?: string;
  category?: string;
  city?: string;
  state?: string;
  language?: string;
  minPricePaise?: number;
  maxPricePaise?: number;
  minFollowers?: number;
  maxFollowers?: number;
  sort: DiscoverySort;
  page: number;
  limit: number;
}

interface NamedRef {
  slug: string;
  name: string;
}

/** Never the username or a link: brands get those after booking (creatorIdentity.ts). */
export interface PublicInstagram {
  /** "instagram": numbers synced from the connected account; "manual": followers stated by the creator and checked by our team */
  source: 'instagram' | 'manual';
  profilePictureUrl?: string;
  followersCount?: number;
  engagementRateBp?: number;
}

export interface CreatorCard {
  id: string;
  name: string;
  bio?: string;
  city?: string;
  state?: string;
  languages: string[];
  niches: NamedRef[];
  instagram: PublicInstagram;
  /** Lowest listed price (platform fee included) among the services that match the filters */
  startingPricePaise: number;
  activeServices: number;
  serviceCategories: NamedRef[];
  /** Brands' average rating (one decimal) and number of reviews; average is absent with no reviews */
  rating: { average?: number; count: number };
}

/** Instagram connection fields the pipeline needs (never tokens). igUserId and username are for internal use only. */
const PUBLIC_CONNECTION_FIELDS = {
  _id: 0,
  status: 1,
  igUserId: 1,
  username: 1,
  accountType: 1,
  profilePictureUrl: 1,
  followersCount: 1,
  followsCount: 1,
  mediaCount: 1,
  engagementRateBp: 1,
  avgLikes: 1,
  avgComments: 1,
  lastSyncedAt: 1,
};

/**
 * Approved creator profiles that buyers may see, with user, Instagram and
 * active services joined in. Mirrors getVisibility() in creatorProfile.service.ts:
 * active account, approved Instagram verification (with a working connection
 * when verified through Instagram login), approved profile, one active service.
 */
export function listedCreatorsPipeline(firstMatch: Record<string, unknown> = {}): PipelineStage[] {
  return [
    { $match: { ...firstMatch, 'review.status': 'approved', 'verification.status': 'approved' } },
    {
      $lookup: {
        from: 'users',
        localField: 'userId',
        foreignField: '_id',
        as: 'user',
        pipeline: [{ $match: { role: 'creator', status: 'active' } }, { $project: { _id: 0, name: 1, createdAt: 1 } }],
      },
    },
    { $unwind: '$user' },
    {
      $lookup: {
        from: 'instagramConnections',
        localField: 'userId',
        foreignField: 'userId',
        as: 'ig',
        pipeline: [{ $project: PUBLIC_CONNECTION_FIELDS }],
      },
    },
    { $set: { ig: { $first: '$ig' } } },
    { $match: { $or: [{ 'verification.method': { $ne: 'instagram_oauth' } }, { 'ig.status': 'active' }] } },
    {
      $lookup: {
        from: 'creatorServices',
        localField: 'userId',
        foreignField: 'creatorId',
        as: 'services',
        pipeline: [{ $match: { status: 'active' } }, { $project: { categoryId: 1, pricePaise: 1 } }],
      },
    },
    { $match: { 'services.0': { $exists: true } } },
    {
      $set: {
        // Synced numbers when the account is connected; otherwise the manually verified claim
        fromInstagram: { $eq: ['$ig.status', 'active'] },
      },
    },
    {
      $set: {
        followers: { $cond: ['$fromInstagram', '$ig.followersCount', '$manualVerification.followersClaimed'] },
        engagementRateBp: { $cond: ['$fromInstagram', '$ig.engagementRateBp', null] },
      },
    },
  ];
}

function bioExcerpt(bio: string | undefined, max = 160): string | undefined {
  if (!bio) return undefined;
  const flat = bio.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max).replace(/\s+\S*$/, '')}…`;
}

/** The creator's own usernames, to mask in their public text. */
export function rowHandles(row: Pick<ListedRow, 'ig' | 'manualVerification'>): Array<string | undefined> {
  return [row.ig?.username, row.manualVerification?.instagramHandle];
}

export interface ListedRow {
  userId: Types.ObjectId;
  bio?: string;
  city?: string;
  state?: string;
  languages?: string[];
  nicheIds?: Types.ObjectId[];
  photo?: StoredImage;
  rating?: { average?: number; count?: number };
  user: { name: string; createdAt: Date };
  ig?: {
    username?: string;
    profilePictureUrl?: string;
    followersCount?: number;
    followsCount?: number;
    mediaCount?: number;
    accountType?: string;
    engagementRateBp?: number;
    avgLikes?: number;
    avgComments?: number;
    lastSyncedAt?: Date;
    igUserId?: string;
  };
  manualVerification?: { instagramHandle?: string };
  fromInstagram: boolean;
  followers?: number | null;
  engagementRateBp?: number | null;
  services: Array<{ _id: Types.ObjectId; categoryId: Types.ObjectId; pricePaise: number }>;
  matching: Array<{ categoryId: Types.ObjectId; pricePaise: number }>;
  startingPricePaise: number;
}

/** Niche and category names by id. Both lists are small, so they are read whole. */
export async function catalogNames() {
  const [niches, categories] = await Promise.all([
    NicheModel.find().select('slug name active').lean(),
    ServiceCategoryModel.find().select('slug name').lean(),
  ]);
  return {
    niches: new Map(niches.map((n) => [String(n._id), n])),
    categories: new Map(categories.map((c) => [String(c._id), { slug: c.slug, name: c.name }])),
  };
}

type Names = Awaited<ReturnType<typeof catalogNames>>;

function nicheRefs(ids: Types.ObjectId[] | undefined, names: Names): NamedRef[] {
  return (ids ?? [])
    .map((id) => names.niches.get(String(id)))
    .filter((n): n is NonNullable<typeof n> => Boolean(n?.active))
    .map((n) => ({ slug: n.slug, name: n.name }));
}

/** The creator's uploaded photo, or else their Instagram picture. */
export function pictureOf(row: Pick<ListedRow, 'photo' | 'fromInstagram' | 'ig'>): string | undefined {
  return imageUrl(row.photo) ?? (row.fromInstagram ? row.ig?.profilePictureUrl : undefined);
}

function publicInstagram(row: ListedRow): PublicInstagram {
  if (row.fromInstagram && row.ig) {
    return {
      source: 'instagram',
      profilePictureUrl: pictureOf(row),
      followersCount: row.ig.followersCount,
      engagementRateBp: row.ig.engagementRateBp,
    };
  }
  return {
    source: 'manual',
    profilePictureUrl: pictureOf(row),
    followersCount: row.followers ?? undefined,
  };
}

export function toCard(row: ListedRow, names: Names, feeBps: number): CreatorCard {
  const categoryIds = [...new Set(row.services.map((s) => String(s.categoryId)))];
  return {
    id: String(row.userId),
    name: row.user.name,
    bio: bioExcerpt(maskIdentity(row.bio, rowHandles(row))),
    city: row.city,
    state: row.state,
    languages: row.languages ?? [],
    niches: nicheRefs(row.nicheIds, names),
    instagram: publicInstagram(row),
    startingPricePaise: listPriceFor(row.startingPricePaise, feeBps),
    activeServices: row.services.length,
    serviceCategories: categoryIds
      .map((id) => names.categories.get(id))
      .filter((c): c is NamedRef => Boolean(c)),
    rating: ratingOf(row),
  };
}

function ratingOf(row: ListedRow): { average?: number; count: number } {
  const count = row.rating?.count ?? 0;
  return count > 0 ? { average: row.rating?.average, count } : { count: 0 };
}

const SORT_STAGES: Record<DiscoverySort, Record<string, 1 | -1>> = {
  followers: { followers: -1, _id: 1 },
  engagement: { engagementRateBp: -1, followers: -1, _id: 1 },
  rating: { 'rating.average': -1, 'rating.count': -1, followers: -1, _id: 1 },
  price_asc: { startingPricePaise: 1, followers: -1, _id: 1 },
  price_desc: { startingPricePaise: -1, followers: -1, _id: 1 },
  newest: { 'user.createdAt': -1, _id: 1 },
};

function emptyPage(query: DiscoveryQuery) {
  return { data: [] as CreatorCard[], pagination: { page: query.page, limit: query.limit, total: 0, totalPages: 1 } };
}

/** One page of listed creators matching the filters. Unknown niche or category slugs match nothing. */
export async function searchCreators(query: DiscoveryQuery) {
  const firstMatch: Record<string, unknown> = {};

  if (query.niche) {
    const niche = await NicheModel.findOne({ slug: query.niche, active: true }).select('_id').lean();
    if (!niche) return emptyPage(query);
    firstMatch.nicheIds = niche._id;
  }
  let categoryId: Types.ObjectId | undefined;
  if (query.category) {
    const category = await ServiceCategoryModel.findOne({ slug: query.category, active: true }).select('_id').lean();
    if (!category) return emptyPage(query);
    categoryId = category._id;
  }
  // City names are stored title-cased; match whole names, ignoring case
  if (query.city) firstMatch.city = new RegExp(`^${escapeRegex(query.city)}$`, 'i');
  if (query.state) firstMatch.state = query.state;
  if (query.language) firstMatch.languages = query.language;

  const pipeline = listedCreatorsPipeline(firstMatch);

  if (query.q) {
    // Name, city or niche name. Never the Instagram username: a match would give it away
    const pattern = new RegExp(escapeRegex(query.q), 'i');
    const nicheIds = (await NicheModel.find({ name: pattern, active: true }).select('_id').lean()).map((n) => n._id);
    pipeline.push({
      $match: {
        $or: [
          { 'user.name': pattern },
          { city: pattern },
          ...(nicheIds.length ? [{ nicheIds: { $in: nicheIds } }] : []),
        ],
      },
    });
  }

  // Services that satisfy the category and price filters decide the starting price.
  // Brands filter on listed prices (fee included); services store the creator's price.
  const { platformFeeBps } = await getPlatformSettings();
  const priceRange = creatorPriceRange(platformFeeBps, query.minPricePaise, query.maxPricePaise);
  const serviceConditions: unknown[] = [];
  if (categoryId) serviceConditions.push({ $eq: ['$$s.categoryId', categoryId] });
  if (priceRange.min !== undefined) serviceConditions.push({ $gte: ['$$s.pricePaise', priceRange.min] });
  if (priceRange.max !== undefined) serviceConditions.push({ $lte: ['$$s.pricePaise', priceRange.max] });
  pipeline.push(
    {
      $set: {
        matching: serviceConditions.length
          ? { $filter: { input: '$services', as: 's', cond: { $and: serviceConditions } } }
          : '$services',
      },
    },
    { $match: { 'matching.0': { $exists: true } } },
    { $set: { startingPricePaise: { $min: '$matching.pricePaise' } } },
  );

  const followers: Record<string, number> = {};
  if (query.minFollowers !== undefined) followers.$gte = query.minFollowers;
  if (query.maxFollowers !== undefined) followers.$lte = query.maxFollowers;
  if (Object.keys(followers).length) pipeline.push({ $match: { followers } });

  pipeline.push(
    { $sort: SORT_STAGES[query.sort] },
    {
      $facet: {
        data: [{ $skip: (query.page - 1) * query.limit }, { $limit: query.limit }],
        total: [{ $count: 'count' }],
      },
    },
  );

  const [[result], names] = await Promise.all([
    CreatorProfileModel.aggregate<{ data: ListedRow[]; total: Array<{ count: number }> }>(pipeline),
    catalogNames(),
  ]);
  const total = result?.total[0]?.count ?? 0;
  return {
    data: (result?.data ?? []).map((row) => toCard(row, names, platformFeeBps)),
    pagination: { page: query.page, limit: query.limit, total, totalPages: Math.max(1, Math.ceil(total / query.limit)) },
  };
}

/** Whether the creator is listed (cheaper than loading the whole public profile). */
export async function isListedCreator(userId: string): Promise<boolean> {
  const rows = await CreatorProfileModel.aggregate([...listedCreatorsPipeline({ userId: new Types.ObjectId(userId) }), { $limit: 1 }, { $project: { _id: 1 } }]);
  return rows.length > 0;
}

const RECENT_MEDIA_LIMIT = 9;

/** A listed creator's public page, or null when the creator is not listed. */
export async function getPublicCreator(userId: string) {
  const [row] = await CreatorProfileModel.aggregate<ListedRow>([
    ...listedCreatorsPipeline({ userId: new Types.ObjectId(userId) }),
    { $limit: 1 },
  ]);
  if (!row) return null;

  const [names, followers, following, services, media, { platformFeeBps }] = await Promise.all([
    catalogNames(),
    FollowModel.countDocuments({ followeeId: row.userId }),
    FollowModel.countDocuments({ followerId: row.userId }),
    CreatorServiceModel.find({ creatorId: row.userId, status: 'active' })
      .sort({ pricePaise: 1, createdAt: 1 })
      .select('categoryId title description pricePaise deliveryDays revisionsIncluded')
      .lean(),
    row.fromInstagram && row.ig?.igUserId
      ? InstagramMediaSnapshotModel.find({ igUserId: row.ig.igUserId })
          .sort({ postedAt: -1 })
          .limit(RECENT_MEDIA_LIMIT)
          .select('caption mediaType mediaProductType thumbnailUrl mediaUrl postedAt likeCount commentsCount')
          .lean()
      : [],
    getPlatformSettings(),
  ]);

  const instagram = publicInstagram(row);
  const handles = rowHandles(row);
  return {
    creator: {
      id: String(row.userId),
      name: row.user.name,
      bio: maskIdentity(row.bio, handles),
      city: row.city,
      state: row.state,
      languages: row.languages ?? [],
      niches: nicheRefs(row.nicheIds, names),
      joinedAt: row.user.createdAt,
      rating: ratingOf(row),
      /** Follows on Influenzaa, not Instagram */
      community: { followers, following },
      instagram:
        instagram.source === 'instagram'
          ? {
              ...instagram,
              accountType: row.ig?.accountType,
              followsCount: row.ig?.followsCount,
              mediaCount: row.ig?.mediaCount,
              avgLikes: row.ig?.avgLikes,
              avgComments: row.ig?.avgComments,
              lastSyncedAt: row.ig?.lastSyncedAt,
            }
          : instagram,
    },
    services: services.map((s) => ({
      id: String(s._id),
      category: names.categories.get(String(s.categoryId)) ?? null,
      title: maskIdentity(s.title, handles),
      description: maskIdentity(s.description, handles),
      // Listed price: the platform fee is included, never shown on its own
      pricePaise: listPriceFor(s.pricePaise, platformFeeBps),
      deliveryDays: s.deliveryDays,
      revisionsIncluded: s.revisionsIncluded,
    })),
    recentMedia: media.map(({ _id, ...m }) => ({ ...m, id: String(_id), caption: m.caption ? bioExcerpt(maskIdentity(m.caption, handles), 200) : undefined })),
  };
}

/** Cities with at least one listed creator, most creators first, for the city filter. */
export async function listedCities(): Promise<Array<{ city: string; state?: string; creators: number }>> {
  const rows = await CreatorProfileModel.aggregate<{ _id: { city: string; state?: string }; creators: number }>([
    ...listedCreatorsPipeline({ city: { $type: 'string', $ne: '' } }),
    { $group: { _id: { city: '$city', state: '$state' }, creators: { $sum: 1 } } },
    { $sort: { creators: -1, '_id.city': 1 } },
    { $limit: 200 },
  ]);
  return rows.map((r) => ({ city: r._id.city, state: r._id.state, creators: r.creators }));
}
