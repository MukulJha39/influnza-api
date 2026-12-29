import type { Request } from 'express';
import { Types, isValidObjectId } from 'mongoose';
import { AppError } from '../../utils/AppError';
import { audit } from '../audit/audit.service';
import { handlesOf } from '../creators/creatorIdentity';
import { CreatorProfileModel } from '../creators/creatorProfile.model';
import { notify } from '../notifications/notifications.service';
import { OrderModel, type OrderDocument } from '../orders/orders.models';
import { maskIdentity } from '../social/contactDetails';
import { UserModel } from '../users/user.model';
import { REVIEW_WINDOW_DAYS, ReviewModel, type ReviewDocument } from './review.model';

/** Whether the brand can rate this order now. */
export function canReview(order: Pick<OrderDocument, 'status' | 'completedAt' | 'review' | 'dispute'>, now = new Date()): boolean {
  return (
    order.status === 'completed' &&
    !order.review?.reviewId &&
    order.dispute?.status !== 'open' &&
    Boolean(order.completedAt) &&
    now.getTime() - order.completedAt!.getTime() <= REVIEW_WINDOW_DAYS * 24 * 60 * 60 * 1000
  );
}

/** Recomputes a creator's average from visible reviews. */
export async function recomputeRating(creatorId: Types.ObjectId | string): Promise<void> {
  const id = new Types.ObjectId(String(creatorId));
  const [row] = await ReviewModel.aggregate<{ average: number; count: number }>([
    { $match: { creatorId: id, hidden: false } },
    { $group: { _id: null, average: { $avg: '$rating' }, count: { $sum: 1 } } },
  ]);
  await CreatorProfileModel.updateOne(
    { userId: id },
    row?.count
      ? { $set: { 'rating.average': Math.round(row.average * 10) / 10, 'rating.count': row.count } }
      : { $set: { 'rating.count': 0 }, $unset: { 'rating.average': 1 } },
  );
}

export async function createReview(orderId: string, buyerId: string, input: { rating: number; comment?: string }, req: Request) {
  const order = isValidObjectId(orderId) ? await OrderModel.findOne({ _id: orderId, buyerId }) : null;
  if (!order) throw new AppError(404, 'NOT_FOUND', 'Order not found');
  if (!canReview(order)) {
    throw new AppError(
      409,
      'REVIEW_NOT_ALLOWED',
      order.review?.reviewId ? 'You have already rated this order' : `You can rate an order within ${REVIEW_WINDOW_DAYS} days of its completion`,
    );
  }
  const reviewId = new Types.ObjectId();
  const now = new Date();
  const marked = await OrderModel.updateOne(
    { _id: order._id, status: 'completed', 'review.reviewId': { $exists: false } },
    { $set: { review: { reviewId, rating: input.rating, at: now } }, $push: { events: { type: 'reviewed', actor: 'buyer', at: now } } },
  );
  if (!marked.modifiedCount) throw new AppError(409, 'REVIEW_NOT_ALLOWED', 'You have already rated this order');
  let review: ReviewDocument;
  try {
    review = await ReviewModel.create({
      _id: reviewId,
      orderId: order._id,
      orderNumber: order.number,
      creatorId: order.creatorId,
      buyerId: order.buyerId,
      serviceTitle: order.service.title,
      rating: input.rating,
      comment: input.comment || undefined,
    });
  } catch (error) {
    await OrderModel.updateOne({ _id: order._id, 'review.reviewId': reviewId }, { $unset: { review: 1 } });
    throw error;
  }
  await recomputeRating(order.creatorId);
  await audit({ action: 'review.created', actorId: buyerId, actorRole: 'buyer', targetType: 'order', targetId: String(order._id), metadata: { number: order.number, rating: input.rating } }, req);
  await notify({
    userId: order.creatorId,
    type: 'review.received',
    title: `New ${input.rating}-star review`,
    body: `A brand rated "${order.service.title}" (${order.number}) ${input.rating} out of 5${input.comment ? `: "${input.comment.slice(0, 160)}"` : '.'}`,
    link: `/dashboard/orders/${order._id}`,
    orderId: order._id,
    email: true,
  });
  return { review: ownReviewView(review) };
}

export function ownReviewView(review: ReviewDocument) {
  return { id: String(review._id), rating: review.rating, comment: review.comment, hidden: review.hidden, createdAt: (review as unknown as { createdAt: Date }).createdAt };
}

/** The review on one order, for its brand or creator. */
export async function reviewForOrder(orderId: Types.ObjectId) {
  const review = await ReviewModel.findOne({ orderId });
  return review ? ownReviewView(review) : null;
}

/** First name and initial, e.g. "Priya S." (brands' full names are not public). */
export function shortName(name: string | undefined): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'A brand';
  return parts.length > 1 ? `${parts[0]} ${parts.at(-1)![0]!.toUpperCase()}.` : parts[0]!;
}

/** Public, visible reviews of a listed creator, newest first. */
export async function listCreatorReviews(creatorId: string, query: { page: number; limit: number }) {
  if (!isValidObjectId(creatorId)) throw new AppError(404, 'NOT_FOUND', 'Creator not found');
  const filter = { creatorId: new Types.ObjectId(creatorId), hidden: false };
  const [rows, total, profile] = await Promise.all([
    ReviewModel.find(filter).sort({ createdAt: -1 }).skip((query.page - 1) * query.limit).limit(query.limit).lean(),
    ReviewModel.countDocuments(filter),
    CreatorProfileModel.findOne({ userId: creatorId }).select('rating').lean(),
  ]);
  const brands = await UserModel.find({ _id: { $in: rows.map((r) => r.buyerId) } }).select('name').lean();
  const name = new Map(brands.map((b) => [String(b._id), b.name]));
  const handles = (await handlesOf([creatorId])).get(creatorId);
  const breakdown = await ReviewModel.aggregate<{ _id: number; count: number }>([{ $match: filter }, { $group: { _id: '$rating', count: { $sum: 1 } } }]);
  return {
    rating: profile?.rating?.count ? { average: profile.rating.average, count: profile.rating.count } : { count: 0 },
    breakdown: Object.fromEntries([5, 4, 3, 2, 1].map((stars) => [stars, breakdown.find((b) => b._id === stars)?.count ?? 0])),
    data: rows.map((r) => ({
      id: String(r._id),
      rating: r.rating,
      // Reviewers know the Instagram account; everyone else reading this does not
      comment: maskIdentity(r.comment, handles),
      serviceTitle: maskIdentity(r.serviceTitle, handles),
      brand: shortName(name.get(String(r.buyerId))),
      createdAt: r.createdAt,
    })),
    pagination: { page: query.page, limit: query.limit, total, totalPages: Math.max(1, Math.ceil(total / query.limit)) },
  };
}

// ---------------------------------------------------------------------------
// Admin moderation
// ---------------------------------------------------------------------------

export async function listReviewsForAdmin(query: { hidden?: boolean; maxRating?: number; page: number; limit: number }) {
  const filter: Record<string, unknown> = {};
  if (query.hidden !== undefined) filter.hidden = query.hidden;
  if (query.maxRating) filter.rating = { $lte: query.maxRating };
  const [rows, total] = await Promise.all([
    ReviewModel.find(filter).sort({ createdAt: -1 }).skip((query.page - 1) * query.limit).limit(query.limit).lean(),
    ReviewModel.countDocuments(filter),
  ]);
  const people = await UserModel.find({ _id: { $in: rows.flatMap((r) => [r.buyerId, r.creatorId]) } }).select('name').lean();
  const name = new Map(people.map((p) => [String(p._id), p.name]));
  return {
    data: rows.map((r) => ({
      id: String(r._id),
      orderId: String(r.orderId),
      orderNumber: r.orderNumber,
      serviceTitle: r.serviceTitle,
      rating: r.rating,
      comment: r.comment,
      hidden: r.hidden,
      hiddenReason: r.hiddenReason,
      buyer: { id: String(r.buyerId), name: name.get(String(r.buyerId)) ?? 'Brand' },
      creator: { id: String(r.creatorId), name: name.get(String(r.creatorId)) ?? 'Creator' },
      createdAt: r.createdAt,
    })),
    pagination: { page: query.page, limit: query.limit, total, totalPages: Math.max(1, Math.ceil(total / query.limit)) },
  };
}

export async function setReviewHidden(reviewId: string, adminId: string, input: { hidden: boolean; reason?: string }, req: Request) {
  const review = isValidObjectId(reviewId)
    ? await ReviewModel.findByIdAndUpdate(
        reviewId,
        input.hidden
          ? { $set: { hidden: true, hiddenReason: input.reason, hiddenBy: adminId, hiddenAt: new Date() } }
          : { $set: { hidden: false }, $unset: { hiddenReason: 1, hiddenBy: 1, hiddenAt: 1 } },
        { returnDocument: 'after' },
      )
    : null;
  if (!review) throw new AppError(404, 'NOT_FOUND', 'Review not found');
  await recomputeRating(review.creatorId);
  await audit({ action: input.hidden ? 'review.hidden' : 'review.restored', actorId: adminId, actorRole: 'admin', targetType: 'review', targetId: reviewId, metadata: { number: review.orderNumber, reason: input.reason } }, req);
  return { review: { id: String(review._id), hidden: review.hidden, hiddenReason: review.hiddenReason } };
}
