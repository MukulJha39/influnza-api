import { Types, isValidObjectId } from 'mongoose';
import { AppError } from '../../utils/AppError';
import { brandBriefs, isVisibleBrand } from '../brands/brands.service';
import { unlockedCreators } from '../creators/creatorIdentity';
import { isListedCreator } from '../discovery/discovery.service';
import { creatorBriefs, listedCreatorIds } from '../orders/orders.service';
import type { Role } from '../users/user.model';
import { UserModel } from '../users/user.model';
import { notifySocial } from './socialNotifications';
import { FollowModel } from './social.models';

export interface Viewer {
  userId: string;
  role: Role;
}

/** Followers and following on Influenzaa (not Instagram). */
export async function followCounts(userId: string | Types.ObjectId): Promise<{ followers: number; following: number }> {
  const [followers, following] = await Promise.all([FollowModel.countDocuments({ followeeId: userId }), FollowModel.countDocuments({ followerId: userId })]);
  return { followers, following };
}

/** The subset of `ids` that the user follows. */
export async function followedAmong(followerId: string, ids: Array<Types.ObjectId | string>): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await FollowModel.find({ followerId, followeeId: { $in: ids } }).select('followeeId').lean();
  return new Set(rows.map((r) => String(r.followeeId)));
}

export async function requireApprovedCreator(userId: string): Promise<void> {
  if (!(await isListedCreator(userId))) {
    throw new AppError(403, 'CREATOR_NOT_LISTED', 'The feed is open to approved creators. Finish your profile and get approved to join in.');
  }
}

export async function followStatus(viewer: Viewer, userId: string) {
  if (!isValidObjectId(userId)) throw new AppError(404, 'NOT_FOUND', 'Profile not found');
  const [following, counts] = await Promise.all([FollowModel.exists({ followerId: viewer.userId, followeeId: userId }), followCounts(userId)]);
  return { following: Boolean(following), counts };
}

/** Brands follow listed creators; approved creators follow brands. Safe to repeat. */
export async function follow(viewer: Viewer, userId: string) {
  const target = isValidObjectId(userId) ? await UserModel.findOne({ _id: userId, status: 'active' }).select('role name').lean() : null;
  const wanted: Role = viewer.role === 'buyer' ? 'creator' : 'buyer';
  const visible = target?.role === wanted && (wanted === 'creator' ? await isListedCreator(userId) : await isVisibleBrand(userId));
  if (!visible) throw new AppError(404, 'NOT_FOUND', viewer.role === 'buyer' ? 'Creator not found' : 'Brand not found');
  if (viewer.role === 'creator') await requireApprovedCreator(viewer.userId);

  const result = await FollowModel.updateOne(
    { followerId: viewer.userId, followeeId: userId },
    { $setOnInsert: { followerId: new Types.ObjectId(viewer.userId), followeeId: new Types.ObjectId(userId) } },
    { upsert: true },
  );
  if (result.upsertedCount) {
    await notifySocial(viewer.userId, userId, 'social.followed', (name) => ({
      title: `${name} followed you`,
      body: `${name} is now following you on Influnza.`,
      link: viewer.role === 'creator' ? `/creators/${viewer.userId}` : `/brands/${viewer.userId}`,
    }));
  }
  return followStatus(viewer, userId);
}

/** Always allowed, even when the other account is no longer visible. */
export async function unfollow(viewer: Viewer, userId: string) {
  if (isValidObjectId(userId)) await FollowModel.deleteOne({ followerId: viewer.userId, followeeId: userId });
  return followStatus(viewer, userId);
}

/** The signed-in person's own followers or following, latest first. */
export async function listFollows(viewer: Viewer, direction: 'followers' | 'following', query: { page: number; limit: number }) {
  const mine = direction === 'followers' ? 'followeeId' : 'followerId';
  const other = direction === 'followers' ? 'followerId' : 'followeeId';
  const [rows, counts] = await Promise.all([
    FollowModel.find({ [mine]: viewer.userId }).sort({ _id: -1 }).skip((query.page - 1) * query.limit).limit(query.limit).lean(),
    followCounts(viewer.userId),
  ]);
  const ids = rows.map((r) => r[other] as Types.ObjectId);
  const following = await followedAmong(viewer.userId, ids);
  // Creators only ever connect with brands, and brands with creators
  const people = new Map<string, { name: string; handle?: string; imageUrl?: string; available: boolean }>();
  if (viewer.role === 'buyer') {
    const [briefs, listed] = await Promise.all([unlockedCreators(viewer.userId, ids).then((unlocked) => creatorBriefs(ids, unlocked)), listedCreatorIds(ids)]);
    for (const [id, b] of briefs) people.set(id, { name: b.name, handle: b.username, imageUrl: b.profilePictureUrl, available: listed.has(id) });
  } else {
    const [briefs, visible] = await Promise.all([brandBriefs(ids), Promise.all(ids.map((id) => isVisibleBrand(String(id))))]);
    const visibleIds = new Set(ids.filter((_, i) => visible[i]).map(String));
    for (const [id, b] of briefs) people.set(id, { name: b.name, imageUrl: b.logoUrl, available: visibleIds.has(id) });
  }
  const total = counts[direction];
  return {
    data: rows.map((r) => {
      const id = String(r[other]);
      const role = viewer.role === 'buyer' ? 'creator' : 'buyer';
      return { id, role, ...(people.get(id) ?? { name: 'Deleted account', available: false }), following: following.has(id), since: r.createdAt };
    }),
    counts,
    pagination: { page: query.page, limit: query.limit, total, totalPages: Math.max(1, Math.ceil(total / query.limit)) },
  };
}
