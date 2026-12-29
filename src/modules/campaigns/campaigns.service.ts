import type { Request } from 'express';
import { Types, isValidObjectId } from 'mongoose';
import { AppError } from '../../utils/AppError';
import { escapeRegex } from '../../utils/validation';
import { audit } from '../audit/audit.service';
import { brandBriefs, type BrandBrief } from '../brands/brands.service';
import { NicheModel, ServiceCategoryModel } from '../catalog/catalog.models';
import { assertNoIdentity, handlesOf, unlockedCreators } from '../creators/creatorIdentity';
import { CreatorProfileModel } from '../creators/creatorProfile.model';
import { notify } from '../notifications/notifications.service';
import { createHirePayment, creatorBriefs, listedCreatorIds } from '../orders/orders.service';
import { creatorPriceRange, getPlatformSettings, listPriceFor } from '../settings/platformSettings';
import { maskIdentity } from '../social/contactDetails';
import { claimImage, discardImage, imageUrl } from '../uploads/imageUploads.service';
import { UserModel } from '../users/user.model';
import {
  CampaignApplicationModel,
  CampaignModel,
  MAX_ACTIVE_CAMPAIGNS,
  type ApplicationDocument,
  type CampaignDocument,
  type CampaignStatus,
} from './campaign.models';

/*
 * Campaign posts (see campaign.models.ts). Brands never see the platform fee:
 * creators' quotes are shown with it built in. Creators never see it either:
 * a brand's budget is shown to them in creator prices.
 */

export interface CampaignInput {
  title: string;
  categoryId: string;
  description: string;
  links: string[];
  nicheIds: string[];
  city?: string;
  languages: string[];
  budgetMinPaise?: number;
  budgetMaxPaise?: number;
  applyBy: Date;
  creatorsNeeded: number;
  /** An upload id sets a new cover, null removes it, undefined keeps it */
  coverUploadId?: string | null;
}

export interface ApplicationInput {
  pricePaise: number;
  deliveryDays: number;
  revisionsIncluded: number;
  pitch: string;
}

type Page = { page: number; limit: number };

const pagination = (q: Page, total: number) => ({ page: q.page, limit: q.limit, total, totalPages: Math.max(1, Math.ceil(total / q.limit)) });
const notFound = () => new AppError(404, 'NOT_FOUND', 'Campaign post not found');
const oid = (id: string) => (isValidObjectId(id) ? new Types.ObjectId(id) : null);
const formatRupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN')}`;

// ---------------------------------------------------------------------------
// Shared lookups and views
// ---------------------------------------------------------------------------

async function catalogNames() {
  const [niches, categories] = await Promise.all([
    NicheModel.find().select('slug name').lean(),
    ServiceCategoryModel.find().select('slug name requiresPosting').lean(),
  ]);
  return {
    niches: new Map(niches.map((n) => [String(n._id), { slug: n.slug, name: n.name }])),
    categories: new Map(categories.map((c) => [String(c._id), { slug: c.slug, name: c.name }])),
  };
}
type Names = Awaited<ReturnType<typeof catalogNames>>;

async function brandNames(ids: Array<Types.ObjectId | string>) {
  const users = await UserModel.find({ _id: { $in: [...new Set(ids.map(String))] } }).select('name').lean();
  return new Map(users.map((u) => [String(u._id), u.name]));
}

/** Fields every viewer sees. */
function baseView(c: CampaignDocument, names: Names) {
  return {
    id: String(c._id),
    title: c.title,
    coverUrl: imageUrl(c.cover),
    category: names.categories.get(String(c.categoryId)) ?? null,
    niches: c.nicheIds.map((id) => names.niches.get(String(id))).filter(Boolean),
    city: c.city ?? undefined,
    languages: c.languages,
    applyBy: c.applyBy,
    creatorsNeeded: c.creatorsNeeded,
    hiredCount: c.hiredCount,
    applicationsCount: c.applicationsCount,
    createdAt: (c as unknown as { createdAt: Date }).createdAt,
  };
}

/** What the brand (and admins) see about the post itself. */
function ownerView(c: CampaignDocument, names: Names, detail: boolean) {
  return {
    ...baseView(c, names),
    status: c.status,
    /** Applications are open: approved, not closed and before the deadline */
    acceptingApplications: c.status === 'open' && c.applyBy > new Date(),
    budgetMinPaise: c.budgetMinPaise ?? undefined,
    budgetMaxPaise: c.budgetMaxPaise ?? undefined,
    submittedAt: c.submittedAt,
    approvedAt: c.approvedAt,
    rejection: c.status === 'rejected' ? { reason: c.review?.reason, at: c.review?.at } : undefined,
    closed: c.status === 'closed' ? { reason: c.closed?.reason, note: c.closed?.note, at: c.closed?.at } : undefined,
    ...(detail ? { description: c.description, links: c.links } : {}),
  };
}

/** A brand's budget, shown to creators in creator prices (the fee is never shown). */
function budgetForCreators(c: CampaignDocument, feeBps: number) {
  if (c.budgetMinPaise == null && c.budgetMaxPaise == null) return undefined;
  const range = creatorPriceRange(feeBps, c.budgetMinPaise ?? undefined, c.budgetMaxPaise ?? undefined);
  return { minPaise: range.min, maxPaise: range.max };
}

function myApplicationView(a: ApplicationDocument | null | undefined) {
  if (!a) return undefined;
  return {
    id: String(a._id),
    status: a.status,
    pricePaise: a.pricePaise,
    deliveryDays: a.deliveryDays,
    revisionsIncluded: a.revisionsIncluded,
    pitch: a.pitch,
    declineNote: a.declineNote ?? undefined,
    orderId: a.orderId ? String(a.orderId) : undefined,
    createdAt: (a as unknown as { createdAt: Date }).createdAt,
    updatedAt: (a as unknown as { updatedAt: Date }).updatedAt,
  };
}

async function loadCategory(categoryId: string) {
  const category = isValidObjectId(categoryId) ? await ServiceCategoryModel.findOne({ _id: categoryId, active: true }).lean() : null;
  if (!category) throw new AppError(400, 'VALIDATION_ERROR', 'Pick a type of content', [{ path: 'categoryId', message: 'Pick a type of content' }]);
  return category;
}

async function checkNiches(nicheIds: string[]) {
  if (!nicheIds.length) return [];
  const ids = nicheIds.filter((id) => isValidObjectId(id));
  const found = await NicheModel.find({ _id: { $in: ids }, active: true }).select('_id').lean();
  if (found.length !== new Set(nicheIds).size) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Pick niches from the list', [{ path: 'nicheIds', message: 'Pick niches from the list' }]);
  }
  return found.map((n) => n._id);
}

// ---------------------------------------------------------------------------
// Brands
// ---------------------------------------------------------------------------

export async function createCampaign(buyerId: string, { coverUploadId, ...input }: CampaignInput, req: Request) {
  await loadCategory(input.categoryId);
  const nicheIds = await checkNiches(input.nicheIds);
  const active = await CampaignModel.countDocuments({ buyerId, status: { $in: ['pending_review', 'open'] } });
  if (active >= MAX_ACTIVE_CAMPAIGNS) {
    throw new AppError(409, 'TOO_MANY_CAMPAIGNS', `You can have up to ${MAX_ACTIVE_CAMPAIGNS} posts waiting for review or open. Close one first.`);
  }
  const cover = coverUploadId ? await claimImage(buyerId, 'campaign_cover', coverUploadId) : undefined;
  const campaign = await CampaignModel.create({ ...input, cover, nicheIds, buyerId, status: 'pending_review', submittedAt: new Date() });
  await audit({ action: 'campaign.created', actorId: buyerId, actorRole: 'buyer', targetType: 'campaign', targetId: String(campaign._id), metadata: { title: campaign.title } }, req);
  return { campaign: ownerView(campaign, await catalogNames(), true) };
}

async function loadOwnCampaign(buyerId: string, campaignId: string) {
  const id = oid(campaignId);
  const campaign = id ? await CampaignModel.findOne({ _id: id, buyerId }) : null;
  if (!campaign) throw notFound();
  return campaign;
}

/** Edits are allowed before approval or after a rejection; the post goes back for review. */
export async function updateCampaign(buyerId: string, campaignId: string, { coverUploadId, ...input }: CampaignInput, req: Request) {
  const campaign = await loadOwnCampaign(buyerId, campaignId);
  if (!['pending_review', 'rejected'].includes(campaign.status)) {
    throw new AppError(409, 'INVALID_CAMPAIGN_STATE', 'Only posts waiting for review or not approved can be edited. Close this post and create a new one instead.');
  }
  await loadCategory(input.categoryId);
  const nicheIds = await checkNiches(input.nicheIds);
  const cover = coverUploadId ? await claimImage(buyerId, 'campaign_cover', coverUploadId) : undefined;
  const updated = await CampaignModel.findOneAndUpdate(
    { _id: campaign._id, status: { $in: ['pending_review', 'rejected'] } },
    {
      $set: { ...input, ...(cover ? { cover } : {}), nicheIds, status: 'pending_review', submittedAt: new Date() },
      $unset: { review: 1, ...(coverUploadId === null ? { cover: 1 } : {}), ...(input.city === undefined ? { city: 1 } : {}), ...(input.budgetMinPaise === undefined ? { budgetMinPaise: 1 } : {}), ...(input.budgetMaxPaise === undefined ? { budgetMaxPaise: 1 } : {}) },
    },
    { returnDocument: 'after' },
  );
  if (!updated) throw new AppError(409, 'INVALID_CAMPAIGN_STATE', 'This post changed meanwhile. Reload and try again.');
  if (coverUploadId !== undefined) await discardImage(campaign.cover);
  await audit({ action: 'campaign.updated', actorId: buyerId, actorRole: 'buyer', targetType: 'campaign', targetId: String(updated._id), metadata: { resubmitted: campaign.status === 'rejected' } }, req);
  return { campaign: ownerView(updated, await catalogNames(), true) };
}

export async function closeCampaign(buyerId: string, campaignId: string, req: Request) {
  const campaign = await loadOwnCampaign(buyerId, campaignId);
  const closed = await CampaignModel.findOneAndUpdate(
    { _id: campaign._id, status: { $in: ['pending_review', 'open', 'rejected'] } },
    { $set: { status: 'closed', closed: { reason: 'brand', at: new Date() } } },
    { returnDocument: 'after' },
  );
  if (!closed) throw new AppError(409, 'INVALID_CAMPAIGN_STATE', 'This post is already closed');
  await audit({ action: 'campaign.closed', actorId: buyerId, actorRole: 'buyer', targetType: 'campaign', targetId: String(closed._id) }, req);
  return { campaign: ownerView(closed, await catalogNames(), true) };
}

export async function listOwnCampaigns(buyerId: string, query: Page & { status?: CampaignStatus }) {
  const filter: Record<string, unknown> = { buyerId };
  if (query.status) filter.status = query.status;
  const [rows, total, names] = await Promise.all([
    CampaignModel.find(filter).sort({ createdAt: -1 }).skip((query.page - 1) * query.limit).limit(query.limit),
    CampaignModel.countDocuments(filter),
    catalogNames(),
  ]);
  // Applications waiting for the brand's decision
  const waiting = await CampaignApplicationModel.aggregate<{ _id: Types.ObjectId; count: number }>([
    { $match: { campaignId: { $in: rows.map((r) => r._id) }, status: { $in: ['applied', 'shortlisted'] } } },
    { $group: { _id: '$campaignId', count: { $sum: 1 } } },
  ]);
  const waitingBy = new Map(waiting.map((w) => [String(w._id), w.count]));
  return {
    data: rows.map((c) => ({ ...ownerView(c, names, false), awaitingDecision: waitingBy.get(String(c._id)) ?? 0 })),
    pagination: pagination(query, total),
  };
}

/** Applicants as the brand (or an admin) sees them: prices with the fee built in, for brands. */
async function applicationsFor(campaign: CampaignDocument, viewer: 'buyer' | 'admin') {
  const apps = await CampaignApplicationModel.find({ campaignId: campaign._id, ...(viewer === 'buyer' ? { status: { $ne: 'withdrawn' } } : {}) }).sort({ createdAt: 1 });
  const creatorIds = apps.map((a) => a.creatorId);
  const unlocked = viewer === 'buyer' ? await unlockedCreators(campaign.buyerId, creatorIds) : 'all';
  const [briefs, handles, profiles, listed, { platformFeeBps }] = await Promise.all([
    creatorBriefs(creatorIds, unlocked),
    handlesOf(creatorIds),
    CreatorProfileModel.find({ userId: { $in: creatorIds } }).select('userId city rating').lean(),
    listedCreatorIds(creatorIds),
    getPlatformSettings(),
  ]);
  const profileBy = new Map(profiles.map((p) => [String(p.userId), p]));
  return apps.map((a) => {
    const id = String(a.creatorId);
    const profile = profileBy.get(id);
    const count = profile?.rating?.count ?? 0;
    return {
      id: String(a._id),
      status: a.status,
      creator: {
        ...(briefs.get(id) ?? { id, name: 'Creator' }),
        city: profile?.city ?? undefined,
        rating: count > 0 ? { average: profile?.rating?.average ?? undefined, count } : { count: 0 },
        /** Still listed: only listed creators can be hired */
        listed: listed.has(id),
      },
      ...(viewer === 'buyer'
        ? { pricePaise: listPriceFor(a.pricePaise, platformFeeBps) }
        : { creatorPricePaise: a.pricePaise, listedPricePaise: listPriceFor(a.pricePaise, platformFeeBps) }),
      deliveryDays: a.deliveryDays,
      revisionsIncluded: a.revisionsIncluded,
      pitch: unlocked === 'all' || unlocked.has(id) ? a.pitch : maskIdentity(a.pitch, handles.get(id)),
      declineNote: a.declineNote ?? undefined,
      orderId: a.orderId ? String(a.orderId) : undefined,
      createdAt: (a as unknown as { createdAt: Date }).createdAt,
    };
  });
}

export async function getOwnCampaign(buyerId: string, campaignId: string) {
  const campaign = await loadOwnCampaign(buyerId, campaignId);
  const [names, applications] = await Promise.all([catalogNames(), applicationsFor(campaign, 'buyer')]);
  return { campaign: ownerView(campaign, names, true), applications };
}

async function loadApplicationForBrand(buyerId: string, applicationId: string) {
  const id = oid(applicationId);
  const application = id ? await CampaignApplicationModel.findOne({ _id: id, buyerId }) : null;
  if (!application) throw new AppError(404, 'NOT_FOUND', 'Application not found');
  return application;
}

/** Shortlist or pass on an application. */
export async function decideApplication(buyerId: string, applicationId: string, input: { status: 'shortlisted' | 'declined'; note?: string }, req: Request) {
  const application = await loadApplicationForBrand(buyerId, applicationId);
  const updated = await CampaignApplicationModel.findOneAndUpdate(
    { _id: application._id, status: { $in: ['applied', 'shortlisted'] } },
    input.status === 'declined' ? { $set: { status: 'declined', declineNote: input.note } } : { $set: { status: 'shortlisted' }, $unset: { declineNote: 1 } },
    { returnDocument: 'after' },
  );
  if (!updated) throw new AppError(409, 'INVALID_APPLICATION_STATE', 'This application can no longer be changed');
  const campaign = await CampaignModel.findById(updated.campaignId).select('title').lean();
  await audit({ action: `campaign.application_${input.status}`, actorId: buyerId, actorRole: 'buyer', targetType: 'campaignApplication', targetId: String(updated._id) }, req);
  if (application.status !== updated.status) {
    const title = campaign?.title ?? 'a campaign';
    await notify({
      userId: updated.creatorId,
      type: `campaign.application_${input.status}`,
      title: input.status === 'shortlisted' ? `Shortlisted: ${title}` : `Not selected: ${title}`,
      body:
        input.status === 'shortlisted'
          ? `The brand shortlisted your application for "${title}". You'll hear from us if they hire you.`
          : `The brand went with other creators for "${title}".${input.note ? ` Their note: "${input.note}"` : ''} Keep an eye on new posts.`,
      link: `/dashboard/campaigns/${updated.campaignId}`,
      email: input.status === 'shortlisted',
    });
  }
  return { application: { id: String(updated._id), status: updated.status, declineNote: updated.declineNote ?? undefined } };
}

/** Starts the booking payment that hires a creator; the order is created once it is paid. */
export async function hireApplication(buyerId: string, applicationId: string, req: Request) {
  const application = await loadApplicationForBrand(buyerId, applicationId);
  if (!['applied', 'shortlisted'].includes(application.status) || application.orderId) {
    throw new AppError(409, 'INVALID_APPLICATION_STATE', application.status === 'hired' ? 'You have already hired this creator' : 'This application can no longer be hired');
  }
  const campaign = await CampaignModel.findById(application.campaignId);
  if (!campaign || campaign.status !== 'open') throw new AppError(409, 'INVALID_CAMPAIGN_STATE', 'This post is closed, so no one more can be hired from it');
  if (campaign.hiredCount >= campaign.creatorsNeeded) throw new AppError(409, 'CAMPAIGN_FILLED', 'You have hired as many creators as this post needs');
  if (!(await listedCreatorIds([application.creatorId])).has(String(application.creatorId))) {
    throw new AppError(409, 'CREATOR_UNAVAILABLE', 'This creator is not taking bookings right now');
  }
  const category = await ServiceCategoryModel.findById(campaign.categoryId).lean();
  if (!category?.active) throw new AppError(409, 'CATEGORY_UNAVAILABLE', 'This type of content is no longer offered');

  return createHirePayment(
    buyerId,
    {
      campaignId: campaign._id,
      applicationId: application._id,
      creatorId: application.creatorId,
      categoryId: category._id,
      categoryName: category.name,
      categorySlug: category.slug,
      requiresPosting: category.requiresPosting !== false,
      title: campaign.title,
      description: application.pitch,
      pricePaise: application.pricePaise,
      deliveryDays: application.deliveryDays,
      revisionsIncluded: application.revisionsIncluded,
    },
    { requirements: campaign.description, links: campaign.links },
    req,
  );
}

// ---------------------------------------------------------------------------
// Creators (listed creators only)
// ---------------------------------------------------------------------------

async function requireListedCreator(creatorId: string) {
  if (!(await listedCreatorIds([new Types.ObjectId(creatorId)])).has(creatorId)) {
    throw new AppError(403, 'CREATOR_NOT_LISTED', 'Brand posts are open to approved creators. Finish your profile and get approved to see them and apply.');
  }
}

function creatorView(c: CampaignDocument, names: Names, brands: Map<string, BrandBrief>, feeBps: number, mine: ApplicationDocument | null | undefined, detail: boolean) {
  return {
    ...baseView(c, names),
    brand: brands.get(String(c.buyerId)) ?? { id: String(c.buyerId), name: 'Brand' },
    acceptingApplications: c.status === 'open' && c.applyBy > new Date(),
    closed: c.status !== 'open',
    budget: budgetForCreators(c, feeBps),
    myApplication: myApplicationView(mine),
    ...(detail ? { description: c.description, links: c.links } : {}),
  };
}

/** Posts as this creator sees them, in the order given. */
export async function campaignsForCreator(creatorId: string, rows: CampaignDocument[], detail: boolean) {
  const [names, brands, mine, { platformFeeBps }] = await Promise.all([
    catalogNames(),
    brandBriefs(rows.map((r) => r.buyerId)),
    CampaignApplicationModel.find({ creatorId, campaignId: { $in: rows.map((r) => r._id) } }),
    getPlatformSettings(),
  ]);
  const mineBy = new Map(mine.map((a) => [String(a.campaignId), a]));
  return rows.map((c) => creatorView(c, names, brands, platformFeeBps, mineBy.get(String(c._id)), detail));
}

export async function listOpenCampaigns(creatorId: string, query: Page & { category?: string; niche?: string; q?: string; brand?: string }) {
  await requireListedCreator(creatorId);
  const filter: Record<string, unknown> = { status: 'open', applyBy: { $gt: new Date() } };
  if (query.category) {
    const category = await ServiceCategoryModel.findOne({ slug: query.category }).select('_id').lean();
    if (!category) return { data: [], pagination: pagination(query, 0) };
    filter.categoryId = category._id;
  }
  if (query.niche) {
    const niche = await NicheModel.findOne({ slug: query.niche }).select('_id').lean();
    if (!niche) return { data: [], pagination: pagination(query, 0) };
    filter.nicheIds = niche._id;
  }
  if (query.q) filter.title = new RegExp(escapeRegex(query.q), 'i');
  if (query.brand) {
    const brandId = oid(query.brand);
    if (!brandId) return { data: [], pagination: pagination(query, 0) };
    filter.buyerId = brandId;
  }

  const [rows, total] = await Promise.all([
    CampaignModel.find(filter).sort({ approvedAt: -1, _id: -1 }).skip((query.page - 1) * query.limit).limit(query.limit),
    CampaignModel.countDocuments(filter),
  ]);
  return { data: await campaignsForCreator(creatorId, rows, false), pagination: pagination(query, total) };
}

/** An open post, or any post the creator applied to. */
export async function getCampaignForCreator(creatorId: string, campaignId: string) {
  const id = oid(campaignId);
  if (!id) throw notFound();
  const [campaign, mine] = await Promise.all([CampaignModel.findById(id), CampaignApplicationModel.findOne({ campaignId: id, creatorId })]);
  if (!campaign || (!mine && campaign.status !== 'open')) throw notFound();
  if (!mine) await requireListedCreator(creatorId);
  const [view] = await campaignsForCreator(creatorId, [campaign], true);
  return { campaign: view };
}

async function checkQuote(campaign: CampaignDocument, input: ApplicationInput) {
  const category = await ServiceCategoryModel.findById(campaign.categoryId).lean();
  if (!category?.active) throw new AppError(409, 'CATEGORY_UNAVAILABLE', 'This type of content is no longer offered');
  if (input.pricePaise < category.minPricePaise || input.pricePaise > category.maxPricePaise) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Check your price', [
      { path: 'pricePaise', message: `${category.name} must be priced between ${formatRupees(category.minPricePaise)} and ${formatRupees(category.maxPricePaise)}` },
    ]);
  }
}

export async function applyToCampaign(creatorId: string, campaignId: string, input: ApplicationInput, req: Request) {
  await requireListedCreator(creatorId);
  const id = oid(campaignId);
  const campaign = id ? await CampaignModel.findById(id) : null;
  if (!campaign || campaign.status !== 'open') throw notFound();
  if (campaign.applyBy <= new Date()) throw new AppError(409, 'APPLICATIONS_CLOSED', 'Applications for this post have closed');
  await checkQuote(campaign, input);
  await assertNoIdentity(creatorId, { pitch: input.pitch });

  const existing = await CampaignApplicationModel.findOne({ campaignId: campaign._id, creatorId });
  let application: ApplicationDocument | null;
  if (existing) {
    // A withdrawn application can be sent again
    application = await CampaignApplicationModel.findOneAndUpdate(
      { _id: existing._id, status: 'withdrawn' },
      { $set: { ...input, status: 'applied' }, $unset: { declineNote: 1 } },
      { returnDocument: 'after' },
    );
    if (!application) throw new AppError(409, 'ALREADY_APPLIED', 'You have already applied to this post');
  } else {
    try {
      application = await CampaignApplicationModel.create({ ...input, campaignId: campaign._id, buyerId: campaign.buyerId, creatorId });
    } catch (error) {
      if ((error as { code?: number }).code === 11000) throw new AppError(409, 'ALREADY_APPLIED', 'You have already applied to this post');
      throw error;
    }
    await CampaignModel.updateOne({ _id: campaign._id }, { $inc: { applicationsCount: 1 } });
  }
  await audit({ action: 'campaign.applied', actorId: creatorId, actorRole: 'creator', targetType: 'campaignApplication', targetId: String(application._id), metadata: { campaignId: String(campaign._id), pricePaise: input.pricePaise } }, req);
  const creator = await UserModel.findById(creatorId).select('name').lean();
  await notify({
    userId: campaign.buyerId,
    type: 'campaign.application_received',
    title: `New application: ${campaign.title}`,
    body: `${creator?.name ?? 'A creator'} applied to "${campaign.title}". Compare applications and hire from your post.`,
    link: `/dashboard/campaigns/${campaign._id}`,
  });
  return { application: myApplicationView(application) };
}

async function loadOwnApplication(creatorId: string, applicationId: string) {
  const id = oid(applicationId);
  const application = id ? await CampaignApplicationModel.findOne({ _id: id, creatorId }) : null;
  if (!application) throw new AppError(404, 'NOT_FOUND', 'Application not found');
  return application;
}

/** Changes a quote or pitch the brand has not acted on yet. */
export async function updateApplication(creatorId: string, applicationId: string, input: ApplicationInput, req: Request) {
  const application = await loadOwnApplication(creatorId, applicationId);
  const campaign = await CampaignModel.findById(application.campaignId);
  if (!campaign || campaign.status !== 'open') throw new AppError(409, 'INVALID_CAMPAIGN_STATE', 'This post is closed');
  await checkQuote(campaign, input);
  await assertNoIdentity(creatorId, { pitch: input.pitch });
  const updated = await CampaignApplicationModel.findOneAndUpdate({ _id: application._id, status: 'applied', orderId: { $exists: false } }, { $set: input }, { returnDocument: 'after' });
  if (!updated) throw new AppError(409, 'INVALID_APPLICATION_STATE', 'You can change an application only before the brand shortlists or decides on it');
  await audit({ action: 'campaign.application_updated', actorId: creatorId, actorRole: 'creator', targetType: 'campaignApplication', targetId: String(updated._id), metadata: { pricePaise: input.pricePaise } }, req);
  return { application: myApplicationView(updated) };
}

export async function withdrawApplication(creatorId: string, applicationId: string, req: Request) {
  const application = await loadOwnApplication(creatorId, applicationId);
  const updated = await CampaignApplicationModel.findOneAndUpdate(
    { _id: application._id, status: { $in: ['applied', 'shortlisted'] }, orderId: { $exists: false } },
    { $set: { status: 'withdrawn' } },
    { returnDocument: 'after' },
  );
  if (!updated) throw new AppError(409, 'INVALID_APPLICATION_STATE', 'This application can no longer be withdrawn');
  await audit({ action: 'campaign.application_withdrawn', actorId: creatorId, actorRole: 'creator', targetType: 'campaignApplication', targetId: String(updated._id) }, req);
  return { application: myApplicationView(updated) };
}

export async function listMyApplications(creatorId: string, query: Page) {
  const filter = { creatorId: new Types.ObjectId(creatorId) };
  const [apps, total] = await Promise.all([
    CampaignApplicationModel.find(filter).sort({ updatedAt: -1 }).skip((query.page - 1) * query.limit).limit(query.limit),
    CampaignApplicationModel.countDocuments(filter),
  ]);
  const campaigns = await CampaignModel.find({ _id: { $in: apps.map((a) => a.campaignId) } });
  const [names, brands] = await Promise.all([catalogNames(), brandNames(campaigns.map((c) => c.buyerId))]);
  const byId = new Map(campaigns.map((c) => [String(c._id), c]));
  return {
    data: apps.map((a) => {
      const c = byId.get(String(a.campaignId));
      return {
        ...myApplicationView(a)!,
        campaign: c
          ? { id: String(c._id), title: c.title, category: names.categories.get(String(c.categoryId)) ?? null, brand: { name: brands.get(String(c.buyerId)) ?? 'Brand' }, closed: c.status !== 'open' }
          : null,
      };
    }),
    pagination: pagination(query, total),
  };
}

// ---------------------------------------------------------------------------
// Admins
// ---------------------------------------------------------------------------

export async function listCampaignsForAdmin(query: Page & { status?: CampaignStatus; q?: string }) {
  const filter: Record<string, unknown> = {};
  if (query.status) filter.status = query.status;
  if (query.q) filter.title = new RegExp(escapeRegex(query.q), 'i');
  // Waiting for review: oldest first, so nothing waits too long
  const sort: Record<string, 1 | -1> = query.status === 'pending_review' ? { submittedAt: 1 } : { createdAt: -1 };
  const [rows, total, names, pending] = await Promise.all([
    CampaignModel.find(filter).sort(sort).skip((query.page - 1) * query.limit).limit(query.limit),
    CampaignModel.countDocuments(filter),
    catalogNames(),
    CampaignModel.countDocuments({ status: 'pending_review' }),
  ]);
  const brands = await brandNames(rows.map((r) => r.buyerId));
  return {
    data: rows.map((c) => ({ ...ownerView(c, names, false), brand: { id: String(c.buyerId), name: brands.get(String(c.buyerId)) ?? 'Brand' } })),
    counts: { pending_review: pending },
    pagination: pagination(query, total),
  };
}

export async function getCampaignForAdmin(campaignId: string) {
  const id = oid(campaignId);
  const campaign = id ? await CampaignModel.findById(id) : null;
  if (!campaign) throw notFound();
  const [names, brands, applications] = await Promise.all([catalogNames(), brandNames([campaign.buyerId]), applicationsFor(campaign, 'admin')]);
  return {
    campaign: {
      ...ownerView(campaign, names, true),
      brand: { id: String(campaign.buyerId), name: brands.get(String(campaign.buyerId)) ?? 'Brand' },
      review: campaign.review?.decision ? { decision: campaign.review.decision, reason: campaign.review.reason, at: campaign.review.at } : undefined,
    },
    applications,
  };
}

export async function reviewCampaign(adminId: string, campaignId: string, input: { decision: 'approve' | 'reject'; reason?: string }, req: Request) {
  const id = oid(campaignId);
  if (!id) throw notFound();
  const now = new Date();
  const approve = input.decision === 'approve';
  const updated = await CampaignModel.findOneAndUpdate(
    { _id: id, status: 'pending_review' },
    {
      $set: {
        status: approve ? 'open' : 'rejected',
        review: { decision: approve ? 'approved' : 'rejected', reason: input.reason, by: new Types.ObjectId(adminId), at: now },
        ...(approve ? { approvedAt: now } : {}),
      },
    },
    { returnDocument: 'after' },
  );
  if (!updated) {
    if (!(await CampaignModel.exists({ _id: id }))) throw notFound();
    throw new AppError(409, 'INVALID_CAMPAIGN_STATE', 'This post is not waiting for review');
  }
  await audit({ action: approve ? 'campaign.approved' : 'campaign.rejected', actorId: adminId, actorRole: 'admin', targetType: 'campaign', targetId: String(updated._id), metadata: { reason: input.reason } }, req);
  await notify({
    userId: updated.buyerId,
    type: approve ? 'campaign.approved' : 'campaign.rejected',
    title: approve ? `Your post is live: ${updated.title}` : `Changes needed: ${updated.title}`,
    body: approve
      ? `"${updated.title}" is now visible to creators. We'll let you know as applications come in.`
      : `We could not approve "${updated.title}". Reason: "${input.reason}". Edit the post and send it again.`,
    link: `/dashboard/campaigns/${updated._id}`,
    email: true,
  });
  return getCampaignForAdmin(String(updated._id));
}

export async function adminCloseCampaign(adminId: string, campaignId: string, reason: string, req: Request) {
  const id = oid(campaignId);
  if (!id) throw notFound();
  const updated = await CampaignModel.findOneAndUpdate(
    { _id: id, status: { $in: ['pending_review', 'open', 'rejected'] } },
    { $set: { status: 'closed', closed: { reason: 'admin', note: reason, at: new Date() } } },
    { returnDocument: 'after' },
  );
  if (!updated) {
    if (!(await CampaignModel.exists({ _id: id }))) throw notFound();
    throw new AppError(409, 'INVALID_CAMPAIGN_STATE', 'This post is already closed');
  }
  await audit({ action: 'campaign.removed', actorId: adminId, actorRole: 'admin', targetType: 'campaign', targetId: String(updated._id), metadata: { reason } }, req);
  await notify({
    userId: updated.buyerId,
    type: 'campaign.removed',
    title: `Post closed by Influnza: ${updated.title}`,
    body: `Our team closed "${updated.title}". Reason: "${reason}". Orders already placed are not affected.`,
    link: `/dashboard/campaigns/${updated._id}`,
    email: true,
  });
  return getCampaignForAdmin(String(updated._id));
}
