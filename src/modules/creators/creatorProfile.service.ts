import { Types } from 'mongoose';
import { NicheModel } from '../catalog/catalog.models';
import { InstagramConnectionModel, type ConnectionStatus } from '../instagram/instagramConnection.model';
import { CreatorServiceModel } from '../services/creatorService.model';
import { imageUrl } from '../uploads/imageUploads.service';
import { UserModel } from '../users/user.model';
import {
  BIO_MIN_LENGTH,
  getOrCreateCreatorProfile,
  type CreatorProfileDocument,
  type ReviewStatus,
} from './creatorProfile.model';

export type CompletionKey = 'details' | 'bio' | 'niches' | 'location' | 'languages' | 'services' | 'instagram';

export interface CompletionItem {
  key: CompletionKey;
  label: string;
  done: boolean;
}

export interface Completion {
  items: CompletionItem[];
  percent: number;
  /** Every item is done, so the profile can be submitted */
  ready: boolean;
}

export interface Visibility {
  public: boolean;
  /** Why the creator is hidden from buyers, in plain words */
  reasons: string[];
}

type ProfileLike = Pick<CreatorProfileDocument, 'gender' | 'address' | 'district' | 'contactEmail' | 'photo' | 'bio' | 'nicheIds' | 'city' | 'state' | 'languages' | 'verification' | 'review'>;

/** `accountEmail` is the verified sign-in email, when the creator has one. */
export function getCompletion(profile: ProfileLike, activeServiceCount: number, accountEmail: string | null | undefined): Completion {
  const verification = profile.verification?.status;
  const items: CompletionItem[] = [
    {
      key: 'details',
      label: 'Add your photo, email, gender, address and district',
      done: Boolean(profile.photo?.key && (accountEmail || profile.contactEmail) && profile.gender && profile.address && profile.district),
    },
    { key: 'bio', label: `Write a bio of at least ${BIO_MIN_LENGTH} characters`, done: (profile.bio?.trim().length ?? 0) >= BIO_MIN_LENGTH },
    { key: 'niches', label: 'Pick at least one niche', done: (profile.nicheIds?.length ?? 0) > 0 },
    { key: 'location', label: 'Add your city and state', done: Boolean(profile.city && profile.state) },
    { key: 'languages', label: 'Add the languages you create in', done: (profile.languages?.length ?? 0) > 0 },
    { key: 'services', label: 'Add at least one active service', done: activeServiceCount > 0 },
    {
      key: 'instagram',
      label: 'Connect Instagram or submit it for manual verification',
      done: verification === 'pending' || verification === 'approved',
    },
  ];
  const done = items.filter((i) => i.done).length;
  return { items, percent: Math.round((done / items.length) * 100), ready: done === items.length };
}

/**
 * A creator appears to buyers only when the account is active, Instagram is
 * verified, the profile is approved and at least one service is active.
 * Creators verified through Instagram login also need a working connection:
 * a revoked, expired or disconnected account hides them until they reconnect,
 * because their numbers can no longer be refreshed.
 *
 * Discovery applies the same rules in a database query
 * (discovery.service.ts, listedCreatorsPipeline); keep the two in step.
 */
export function getVisibility(
  profile: ProfileLike,
  userStatus: string | undefined,
  activeServiceCount: number,
  connectionStatus: ConnectionStatus | null | undefined,
): Visibility {
  const reasons: string[] = [];
  if (userStatus !== 'active') reasons.push('Your account is not active');
  if (profile.verification?.status !== 'approved') reasons.push('Your Instagram account is not verified yet');
  else if (profile.verification.method === 'instagram_oauth' && connectionStatus !== 'active') {
    reasons.push('Your Instagram connection has stopped working; reconnect it to appear to brands again');
  }
  const review = profile.review?.status as ReviewStatus | undefined;
  if (review === 'suspended') reasons.push('Your profile is suspended');
  else if (review !== 'approved') reasons.push('Your profile has not been approved yet');
  if (activeServiceCount === 0) reasons.push('You have no active services');
  return { public: reasons.length === 0, reasons };
}

export function countActiveServices(creatorId: Types.ObjectId | string): Promise<number> {
  return CreatorServiceModel.countDocuments({ creatorId, status: 'active' });
}

/** The profile for its owner or an admin, with a signed link to the photo. */
export function profileJson(profile: CreatorProfileDocument) {
  return { ...(profile.toJSON() as Record<string, unknown>), photoUrl: imageUrl(profile.photo) };
}

/** The creator's own view: profile, niche names, completion checklist and visibility. */
export async function buildCreatorProfileView(userId: Types.ObjectId | string) {
  const [profile, user, activeServices, connection] = await Promise.all([
    getOrCreateCreatorProfile(userId),
    UserModel.findById(userId).select('status name email').lean(),
    countActiveServices(userId),
    InstagramConnectionModel.findOne({ userId }).select('status').lean(),
  ]);
  const niches = profile.nicheIds?.length
    ? await NicheModel.find({ _id: { $in: profile.nicheIds } }).select('slug name').lean()
    : [];
  return {
    profile: { ...profileJson(profile), name: user?.name, email: user?.email ?? profile.contactEmail ?? undefined, emailVerified: Boolean(user?.email) },
    niches: niches.map((n) => ({ id: String(n._id), slug: n.slug, name: n.name })),
    activeServices,
    completion: getCompletion(profile, activeServices, user?.email),
    visibility: getVisibility(profile, user?.status, activeServices, connection?.status),
  };
}

/** Title-cases a city name and collapses whitespace ("new   delhi" → "New Delhi"). */
export function normalizeCity(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .replace(/(^|[\s\-'.])(\p{L})/gu, (_m, sep: string, ch: string) => sep + ch.toUpperCase());
}
