import type { Request } from 'express';
import { Types, isValidObjectId } from 'mongoose';
import { AppError } from '../../utils/AppError';
import { audit } from '../audit/audit.service';
import { CampaignModel } from '../campaigns/campaign.models';
import { NicheModel } from '../catalog/catalog.models';
import { normalizeCity } from '../creators/creatorProfile.service';
import { hasContactDetails } from '../social/contactDetails';
import { FollowModel } from '../social/social.models';
import { claimImage, discardImage, imageUrl } from '../uploads/imageUploads.service';
import { UserModel } from '../users/user.model';
import { BrandProfileModel, type BrandProfileDocument } from './brandProfile.model';

export interface BrandBrief {
  id: string;
  name: string;
  logoUrl?: string;
}

/** Public name and logo for brands (never contact details). */
export async function brandBriefs(ids: Array<Types.ObjectId | string>): Promise<Map<string, BrandBrief>> {
  const unique = [...new Set(ids.map(String))];
  if (!unique.length) return new Map();
  const [users, profiles] = await Promise.all([
    UserModel.find({ _id: { $in: unique }, role: 'buyer' }).select('name').lean(),
    BrandProfileModel.find({ userId: { $in: unique } }).select('userId logo').lean(),
  ]);
  const logos = new Map(profiles.map((p) => [String(p.userId), imageUrl(p.logo)]));
  return new Map(users.map((u) => [String(u._id), { id: String(u._id), name: u.name, logoUrl: logos.get(String(u._id)) }]));
}

/**
 * A brand has a public page once it saved a profile or had a post approved.
 * Until then an account that only signed up to browse stays private.
 */
export async function isVisibleBrand(userId: string): Promise<boolean> {
  if (!isValidObjectId(userId) || !(await UserModel.exists({ _id: userId, role: 'buyer', status: 'active' }))) return false;
  const [profile, post] = await Promise.all([BrandProfileModel.exists({ userId }), CampaignModel.exists({ buyerId: userId, approvedAt: { $exists: true } })]);
  return Boolean(profile || post);
}

async function nicheRefs(ids: Types.ObjectId[]) {
  if (!ids.length) return [];
  const rows = await NicheModel.find({ _id: { $in: ids }, active: true }).sort({ sortOrder: 1 }).select('slug name').lean();
  return rows.map((n) => ({ id: String(n._id), slug: n.slug, name: n.name }));
}

async function counts(userId: string) {
  const [followers, following, openCampaigns] = await Promise.all([
    FollowModel.countDocuments({ followeeId: userId }),
    FollowModel.countDocuments({ followerId: userId }),
    CampaignModel.countDocuments({ buyerId: userId, status: 'open', applyBy: { $gt: new Date() } }),
  ]);
  return { followers, following, openCampaigns };
}

async function view(user: { _id: Types.ObjectId; name: string; createdAt: Date }, profile: BrandProfileDocument | null) {
  const id = String(user._id);
  return {
    id,
    name: user.name,
    logoUrl: imageUrl(profile?.logo),
    about: profile?.about ?? undefined,
    website: profile?.website ?? undefined,
    city: profile?.city ?? undefined,
    niches: await nicheRefs(profile?.nicheIds ?? []),
    joinedAt: user.createdAt,
    ...(await counts(id)),
  };
}

type UserRow = { _id: Types.ObjectId; name: string; createdAt: Date };

export async function getOwnBrand(userId: string) {
  const [user, profile] = await Promise.all([UserModel.findById(userId).select('name createdAt').lean(), BrandProfileModel.findOne({ userId })]);
  return { brand: await view(user as unknown as UserRow, profile), complete: Boolean(profile?.nicheIds.length) };
}

export async function getPublicBrand(userId: string) {
  if (!(await isVisibleBrand(userId))) throw new AppError(404, 'NOT_FOUND', 'Brand not found');
  return { brand: (await getOwnBrand(userId)).brand };
}

export interface BrandProfileInput {
  /** Left unchanged when not given */
  name?: string;
  about?: string;
  website?: string;
  city?: string;
  nicheIds: string[];
  /** An upload id sets a new logo, null removes it, undefined keeps it */
  logoUploadId?: string | null;
}

export async function saveBrandProfile(userId: string, input: BrandProfileInput, req: Request) {
  const nicheIds = [...new Set(input.nicheIds)];
  const niches = await NicheModel.find({ _id: { $in: nicheIds.filter((id) => isValidObjectId(id)) }, active: true }).select('_id').lean();
  if (niches.length !== nicheIds.length) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Pick niches from the list', [{ path: 'nicheIds', message: 'Pick niches from the list' }]);
  }
  if (input.about && hasContactDetails(input.about)) {
    const message = 'Leave out phone numbers, emails and links. Your website has its own field.';
    throw new AppError(400, 'VALIDATION_ERROR', message, [{ path: 'about', message }]);
  }
  const before = await BrandProfileModel.findOne({ userId }).select('logo').lean();
  const logo = input.logoUploadId ? await claimImage(userId, 'brand_logo', input.logoUploadId) : undefined;
  const set: Record<string, unknown> = { nicheIds: niches.map((n) => n._id), ...(logo ? { logo } : {}) };
  const unset: Record<string, 1> = input.logoUploadId === null ? { logo: 1 } : {};
  for (const [key, value] of Object.entries({ about: input.about, website: input.website, city: input.city && normalizeCity(input.city) })) {
    if (value) set[key] = value;
    else unset[key] = 1;
  }
  await BrandProfileModel.updateOne({ userId }, { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) }, { upsert: true });
  if (input.name) await UserModel.updateOne({ _id: userId }, { $set: { name: input.name } });
  if (input.logoUploadId !== undefined) await discardImage(before?.logo);
  await audit({ action: 'brand.profile_saved', actorId: userId, actorRole: 'buyer', targetType: 'user', targetId: userId }, req);
  return getOwnBrand(userId);
}
