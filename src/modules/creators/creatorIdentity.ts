import { Types } from 'mongoose';
import { AppError } from '../../utils/AppError';
import { InstagramConnectionModel } from '../instagram/instagramConnection.model';
import { OrderModel } from '../orders/orders.models';
import { containsHandle, hasContactDetails, hasInstagramHandle } from '../social/contactDetails';
import { CreatorProfileModel } from './creatorProfile.model';

/*
 * Who may know a creator's Instagram account.
 *
 * A brand sees a creator's numbers, bio and posts, but not the Instagram
 * username or any link to the account, until it has paid a booking amount to
 * that creator. Orders are created only when that payment succeeds, so an
 * order that is not cancelled is the proof. Phone and email are never shown.
 */

type Id = Types.ObjectId | string;

/** The subset of `creatorIds` this brand has a paid, not cancelled booking with. */
export async function unlockedCreators(buyerId: Id, creatorIds: Id[]): Promise<Set<string>> {
  if (!creatorIds.length) return new Set();
  const ids = await OrderModel.distinct('creatorId', { buyerId, creatorId: { $in: creatorIds }, status: { $ne: 'cancelled' } });
  return new Set(ids.map(String));
}

/** Every Instagram username known for each creator, used to keep them out of public text. */
export async function handlesOf(creatorIds: Id[]): Promise<Map<string, string[]>> {
  if (!creatorIds.length) return new Map();
  const [connections, profiles] = await Promise.all([
    InstagramConnectionModel.find({ userId: { $in: creatorIds } }).select('userId username').lean(),
    CreatorProfileModel.find({ userId: { $in: creatorIds } }).select('userId manualVerification.instagramHandle').lean(),
  ]);
  const handles = new Map<string, string[]>();
  const add = (id: unknown, handle?: string | null) => {
    if (handle) handles.set(String(id), [...(handles.get(String(id)) ?? []), handle]);
  };
  for (const c of connections) add(c.userId, c.username);
  for (const p of profiles) add(p.userId, p.manualVerification?.instagramHandle);
  return handles;
}

export interface InstagramIdentity {
  unlocked: boolean;
  username?: string;
  profileUrl?: string;
}

/** A creator's Instagram account, for a brand that booked them or the creator themselves. */
export async function instagramIdentity(viewer: { userId: string; role: string }, creatorId: string): Promise<InstagramIdentity> {
  const allowed = viewer.role === 'creator' ? viewer.userId === creatorId : (await unlockedCreators(viewer.userId, [creatorId])).has(creatorId);
  if (!allowed) return { unlocked: false };
  const [connection, profile] = await Promise.all([
    InstagramConnectionModel.findOne({ userId: creatorId, status: 'active' }).select('username').lean(),
    CreatorProfileModel.findOne({ userId: creatorId }).select('manualVerification.instagramHandle').lean(),
  ]);
  const username = connection?.username ?? profile?.manualVerification?.instagramHandle ?? undefined;
  return { unlocked: true, username, profileUrl: username ? `https://www.instagram.com/${username}/` : undefined };
}

/** Rejects a creator's public text that gives away their Instagram account or contact details. */
export async function assertNoIdentity(creatorId: string, fields: Record<string, string | undefined>): Promise<void> {
  const given = Object.entries(fields).filter((f): f is [string, string] => Boolean(f[1]));
  if (!given.length) return;
  const handles = (await handlesOf([creatorId])).get(creatorId) ?? [];
  const bad = given.filter(([, text]) => hasContactDetails(text) || hasInstagramHandle(text) || handles.some((h) => containsHandle(text, h)));
  if (!bad.length) return;
  const message = 'Remove usernames, phone numbers, emails and links. Brands see your Instagram once they pay the booking amount.';
  throw new AppError(400, 'VALIDATION_ERROR', message, bad.map(([path]) => ({ path, message })));
}
