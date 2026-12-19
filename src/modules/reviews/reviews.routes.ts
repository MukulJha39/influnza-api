import { Router } from 'express';
import { z } from 'zod';
import { adminOnly, authenticate, requireAudience, requireRole } from '../../middlewares/authenticate';
import { disputeLimiter } from '../../middlewares/rateLimiters';
import { parse } from '../../utils/validation';
import { createReview, listReviewsForAdmin, setReviewHidden } from './reviews.service';

const buyerOnly = [authenticate, requireRole('buyer'), requireAudience('web')];

/** Mounted on /api/v1/orders: the brand rates a completed order. */
export const orderReviewRouter = Router();

const reviewSchema = z
  .object({
    rating: z.number().int('Pick 1 to 5 stars').min(1, 'Pick 1 to 5 stars').max(5, 'Pick 1 to 5 stars'),
    comment: z.string().trim().max(1000, 'Keep the review under 1,000 characters').optional(),
  })
  .strict();

orderReviewRouter.post('/:id/review', disputeLimiter, ...buyerOnly, async (req, res) => {
  res.status(201).json(await createReview(String(req.params.id), req.auth!.userId, parse(reviewSchema, req.body), req));
});

/** /api/v1/admin/reviews */
export const adminReviewsRouter = Router();

const listQuery = z.object({
  hidden: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
  maxRating: z.coerce.number().int().min(1).max(5).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

adminReviewsRouter.get('/', ...adminOnly, async (req, res) => {
  res.json(await listReviewsForAdmin(parse(listQuery, req.query)));
});

const hideSchema = z
  .object({
    hidden: z.boolean(),
    reason: z.string().trim().min(5, 'Give a reason (at least 5 characters)').max(500).optional(),
  })
  .strict()
  .refine((v) => !v.hidden || Boolean(v.reason), { message: 'Give a reason for hiding this review', path: ['reason'] });

adminReviewsRouter.patch('/:id', ...adminOnly, async (req, res) => {
  res.json(await setReviewHidden(String(req.params.id), req.auth!.userId, parse(hideSchema, req.body), req));
});
