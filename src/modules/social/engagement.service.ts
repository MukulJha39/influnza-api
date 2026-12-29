import type { Request } from 'express';
import { Types, isValidObjectId } from 'mongoose';
import { AppError } from '../../utils/AppError';
import { audit } from '../audit/audit.service';
import { brandBriefs } from '../brands/brands.service';
import { CampaignApplicationModel, CampaignModel } from '../campaigns/campaign.models';
import { handlesOf } from '../creators/creatorIdentity';
import { isListedCreator } from '../discovery/discovery.service';
import { creatorBriefs } from '../orders/orders.service';
import { UserModel } from '../users/user.model';
import { containsHandle, hasContactDetails, hasInstagramHandle, maskIdentity } from './contactDetails';
import { requireApprovedCreator, type Viewer } from './follows.service';
import { notifySocial } from './socialNotifications';
import { CommentModel, CommentReportModel, ReactionModel, type CommentDocument, type ReactionKind, type ReportReason, type TargetType } from './social.models';

interface Target {
  type: TargetType;
  id: string;
  ownerId: string;
  /** Used in notifications */
  label: string;
  link: string;
}

/**
 * Who may see and join in: brands on listed creators, approved creators on
 * open campaign posts (or posts they applied to), and each owner on their own.
 */
async function loadTarget(viewer: Viewer, type: TargetType, id: string): Promise<Target> {
  const notFound = () => new AppError(404, 'NOT_FOUND', type === 'creator' ? 'Creator not found' : 'Campaign post not found');
  if (!isValidObjectId(id)) throw notFound();
  if (type === 'creator') {
    if (viewer.role === 'creator' && viewer.userId !== id) throw notFound();
    if (!(await isListedCreator(id))) throw notFound();
    return { type, id, ownerId: id, label: 'your profile', link: `/creators/${id}#comments` };
  }
  const campaign = await CampaignModel.findById(id).select('buyerId title status').lean();
  if (!campaign) throw notFound();
  const target = { type, id, ownerId: String(campaign.buyerId), label: `“${campaign.title}”`, link: `/dashboard/campaigns/${id}#comments` };
  if (viewer.role === 'buyer') {
    if (target.ownerId !== viewer.userId) throw notFound();
    return target;
  }
  if (campaign.status !== 'open' && !(await CampaignApplicationModel.exists({ campaignId: campaign._id, creatorId: viewer.userId }))) throw notFound();
  await requireApprovedCreator(viewer.userId);
  return target;
}

export interface Engagement {
  likes: number;
  comments: number;
  liked: boolean;
  saved: boolean;
}

/** Counts and the viewer's own like and save, for many targets of one type at once. */
export async function engagementFor(viewerId: string | undefined, type: TargetType, ids: Array<Types.ObjectId | string>): Promise<Map<string, Engagement>> {
  const targetIds = ids.map((id) => new Types.ObjectId(String(id)));
  const [likes, comments, mine] = await Promise.all([
    ReactionModel.aggregate<{ _id: Types.ObjectId; n: number }>([
      { $match: { targetType: type, targetId: { $in: targetIds }, kind: 'like' } },
      { $group: { _id: '$targetId', n: { $sum: 1 } } },
    ]),
    CommentModel.aggregate<{ _id: Types.ObjectId; n: number }>([
      { $match: { targetType: type, targetId: { $in: targetIds }, hidden: false } },
      { $group: { _id: '$targetId', n: { $sum: 1 } } },
    ]),
    viewerId ? ReactionModel.find({ userId: viewerId, targetType: type, targetId: { $in: targetIds } }).select('targetId kind').lean() : [],
  ]);
  const likesBy = new Map(likes.map((r) => [String(r._id), r.n]));
  const commentsBy = new Map(comments.map((r) => [String(r._id), r.n]));
  const mineSet = new Set(mine.map((r) => `${r.kind}:${r.targetId}`));
  return new Map(
    targetIds.map((oid) => {
      const id = String(oid);
      return [id, { likes: likesBy.get(id) ?? 0, comments: commentsBy.get(id) ?? 0, liked: mineSet.has(`like:${id}`), saved: mineSet.has(`save:${id}`) }];
    }),
  );
}

export async function getEngagement(viewer: Viewer, type: TargetType, id: string) {
  const target = await loadTarget(viewer, type, id);
  return { engagement: (await engagementFor(viewer.userId, type, [id])).get(id)!, isOwner: target.ownerId === viewer.userId };
}

/** Likes, unlikes, saves or unsaves. Safe to repeat. */
export async function setReaction(viewer: Viewer, type: TargetType, id: string, kind: ReactionKind, on: boolean) {
  if (on) {
    const target = await loadTarget(viewer, type, id);
    if (target.ownerId === viewer.userId) throw new AppError(403, 'OWN_POST', 'You cannot like or save your own post');
    const row = { userId: new Types.ObjectId(viewer.userId), kind, targetType: type, targetId: new Types.ObjectId(id) };
    const result = await ReactionModel.updateOne(row, { $setOnInsert: row }, { upsert: true });
    if (result.upsertedCount && kind === 'like') {
      await notifySocial(viewer.userId, target.ownerId, 'social.liked', (name) => ({
        title: `${name} liked ${target.label}`,
        body: `${name} liked ${target.label} in the feed.`,
        link: target.link,
      }));
    }
  } else {
    // Undoing always works, even after a post closed
    if (!isValidObjectId(id)) throw new AppError(404, 'NOT_FOUND', 'Post not found');
    await ReactionModel.deleteOne({ userId: viewer.userId, kind, targetType: type, targetId: id });
  }
  return { engagement: (await engagementFor(viewer.userId, type, [id])).get(id)! };
}

// ---------------------------------------------------------------------------
// Comments
// ---------------------------------------------------------------------------

async function authorsOf(ids: Types.ObjectId[]) {
  const users = await UserModel.find({ _id: { $in: ids } }).select('role').lean();
  const [creators, brands] = await Promise.all([
    creatorBriefs(users.filter((u) => u.role === 'creator').map((u) => u._id)),
    brandBriefs(users.filter((u) => u.role === 'buyer').map((u) => u._id)),
  ]);
  return new Map(
    users.map((u) => {
      const id = String(u._id);
      const c = creators.get(id);
      const b = brands.get(id);
      return [id, { id, role: u.role, name: c?.name ?? b?.name ?? 'Deleted account', imageUrl: c?.profilePictureUrl ?? b?.logoUrl }];
    }),
  );
}
type Authors = Awaited<ReturnType<typeof authorsOf>>;

function commentView(c: CommentDocument, viewer: Viewer, ownerId: string, authors: Authors) {
  const authorId = String(c.authorId);
  const mine = authorId === viewer.userId;
  return {
    id: String(c._id),
    body: c.body,
    author: { ...(authors.get(authorId) ?? { id: authorId, name: 'Deleted account' }), isOwner: authorId === ownerId },
    mine,
    canDelete: mine || ownerId === viewer.userId,
    createdAt: (c as unknown as { createdAt: Date }).createdAt,
  };
}

/** Newest first. `before` is the last comment id of the previous page. */
export async function listComments(viewer: Viewer, type: TargetType, id: string, query: { before?: string; limit: number }) {
  const target = await loadTarget(viewer, type, id);
  const filter = { targetType: type, targetId: new Types.ObjectId(id), hidden: false };
  const [rows, total] = await Promise.all([
    CommentModel.find({ ...filter, ...(query.before ? { _id: { $lt: new Types.ObjectId(query.before) } } : {}) }).sort({ _id: -1 }).limit(query.limit + 1),
    CommentModel.countDocuments(filter),
  ]);
  const page = rows.slice(0, query.limit);
  const authorIds = page.map((c) => c.authorId);
  const [authors, handles] = await Promise.all([authorsOf(authorIds), viewer.role === 'buyer' ? handlesOf([...authorIds, target.ownerId]) : null]);
  // Comments from before usernames were blocked
  const known = handles ? [...handles.values()].flat() : [];
  return {
    data: page.map((c) => {
      const view = commentView(c, viewer, target.ownerId, authors);
      return handles && !view.mine ? { ...view, body: maskIdentity(view.body, known) } : view;
    }),
    total,
    nextBefore: rows.length > query.limit ? String(page[page.length - 1]!._id) : null,
  };
}

export async function addComment(viewer: Viewer, type: TargetType, id: string, body: string) {
  const target = await loadTarget(viewer, type, id);
  const handles = [...(await handlesOf([viewer.userId, target.ownerId])).values()].flat();
  if (hasContactDetails(body) || hasInstagramHandle(body) || handles.some((h) => containsHandle(body, h))) {
    throw new AppError(400, 'CONTACT_DETAILS_NOT_ALLOWED', 'Comments cannot include phone numbers, emails, links, usernames or messaging apps. Keep the deal on Influnza so you stay protected.');
  }
  // A double tap on Send must not post twice
  const duplicate = await CommentModel.exists({ authorId: viewer.userId, targetType: type, targetId: id, body, createdAt: { $gt: new Date(Date.now() - 60_000) } });
  if (duplicate) throw new AppError(409, 'DUPLICATE_COMMENT', 'You already posted this comment');
  const comment = await CommentModel.create({ targetType: type, targetId: id, authorId: viewer.userId, body });
  await notifySocial(viewer.userId, target.ownerId, 'social.commented', (name) => ({
    title: `${name} commented on ${target.label}`,
    body: `“${body.length > 160 ? `${body.slice(0, 160)}…` : body}”`,
    link: target.link,
  }));
  return { comment: commentView(comment, viewer, target.ownerId, await authorsOf([comment.authorId])) };
}

const commentNotFound = () => new AppError(404, 'NOT_FOUND', 'Comment not found');

async function loadComment(id: string) {
  const comment = isValidObjectId(id) ? await CommentModel.findOne({ _id: id, hidden: false }) : null;
  if (!comment) throw commentNotFound();
  return comment;
}

/** By its author, or by the owner of the profile or post it is on. */
export async function deleteComment(viewer: Viewer, commentId: string, req: Request): Promise<void> {
  const comment = await loadComment(commentId);
  const isAuthor = String(comment.authorId) === viewer.userId;
  const isOwner =
    comment.targetType === 'creator'
      ? String(comment.targetId) === viewer.userId
      : Boolean(await CampaignModel.exists({ _id: comment.targetId, buyerId: viewer.userId }));
  if (!isAuthor && !isOwner) throw commentNotFound();
  await CommentModel.deleteOne({ _id: comment._id });
  await CommentReportModel.deleteMany({ commentId: comment._id });
  if (!isAuthor) {
    await audit({ action: 'comment.removed_by_owner', actorId: viewer.userId, actorRole: viewer.role, targetType: 'comment', targetId: commentId, metadata: { authorId: String(comment.authorId), body: comment.body } }, req);
  }
}

export async function reportComment(viewer: Viewer, commentId: string, reason: ReportReason) {
  const comment = await loadComment(commentId);
  await loadTarget(viewer, comment.targetType, String(comment.targetId));
  if (String(comment.authorId) === viewer.userId) throw new AppError(403, 'OWN_COMMENT', 'You cannot report your own comment');
  const row = { commentId: comment._id, reporterId: new Types.ObjectId(viewer.userId) };
  const result = await CommentReportModel.updateOne(row, { $setOnInsert: { ...row, reason } }, { upsert: true });
  if (result.upsertedCount) await CommentModel.updateOne({ _id: comment._id }, { $inc: { openReports: 1 } });
  return { reported: true };
}

// ---------------------------------------------------------------------------
// Admins
// ---------------------------------------------------------------------------

export async function listCommentsForAdmin(query: { filter: 'all' | 'reported' | 'hidden'; page: number; limit: number }) {
  const filter = query.filter === 'reported' ? { openReports: { $gt: 0 } } : query.filter === 'hidden' ? { hidden: true } : {};
  const [rows, total, reported] = await Promise.all([
    CommentModel.find(filter)
      .sort(query.filter === 'reported' ? { openReports: -1, _id: -1 } : { _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
    CommentModel.countDocuments(filter),
    CommentModel.countDocuments({ openReports: { $gt: 0 } }),
  ]);
  const idsOf = (type: TargetType) => rows.filter((r) => r.targetType === type).map((r) => r.targetId);
  const [authors, creators, campaigns, reports] = await Promise.all([
    UserModel.find({ _id: { $in: rows.map((r) => r.authorId) } }).select('name role').lean(),
    UserModel.find({ _id: { $in: idsOf('creator') } }).select('name').lean(),
    CampaignModel.find({ _id: { $in: idsOf('campaign') } }).select('title').lean(),
    CommentReportModel.aggregate<{ _id: Types.ObjectId; reasons: ReportReason[] }>([
      { $match: { commentId: { $in: rows.map((r) => r._id) } } },
      { $group: { _id: '$commentId', reasons: { $addToSet: '$reason' } } },
    ]),
  ]);
  const authorBy = new Map(authors.map((u) => [String(u._id), u]));
  const labelBy = new Map([...creators.map((u) => [String(u._id), u.name] as const), ...campaigns.map((c) => [String(c._id), c.title] as const)]);
  const reasonsBy = new Map(reports.map((r) => [String(r._id), r.reasons]));
  return {
    data: rows.map((r) => ({
      id: String(r._id),
      body: r.body,
      hidden: r.hidden,
      hiddenReason: r.hidden ? (r.moderation?.reason ?? undefined) : undefined,
      openReports: r.openReports,
      reportReasons: reasonsBy.get(String(r._id)) ?? [],
      author: { id: String(r.authorId), name: authorBy.get(String(r.authorId))?.name ?? 'Deleted account', role: authorBy.get(String(r.authorId))?.role },
      target: { type: r.targetType, id: String(r.targetId), label: labelBy.get(String(r.targetId)) ?? 'Removed' },
      createdAt: (r as unknown as { createdAt: Date }).createdAt,
    })),
    counts: { reported },
    pagination: { page: query.page, limit: query.limit, total, totalPages: Math.max(1, Math.ceil(total / query.limit)) },
  };
}

/** Hides or restores a comment. Either decision settles its open reports. */
export async function moderateComment(adminId: string, commentId: string, input: { hidden: boolean; reason?: string }, req: Request) {
  const comment = isValidObjectId(commentId)
    ? await CommentModel.findByIdAndUpdate(
        commentId,
        { $set: { hidden: input.hidden, openReports: 0, moderation: { reason: input.reason, by: new Types.ObjectId(adminId), at: new Date() } } },
        { returnDocument: 'after' },
      )
    : null;
  if (!comment) throw commentNotFound();
  await audit({ action: input.hidden ? 'comment.hidden' : 'comment.kept', actorId: adminId, actorRole: 'admin', targetType: 'comment', targetId: commentId, metadata: { reason: input.reason } }, req);
  return { comment: { id: commentId, hidden: comment.hidden, hiddenReason: comment.hidden ? (comment.moderation?.reason ?? undefined) : undefined } };
}
