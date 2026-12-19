import { Router } from 'express';
import { z } from 'zod';
import { adminOnly, authenticate, requireAudience, requireRole } from '../../middlewares/authenticate';
import { disputeLimiter } from '../../middlewares/rateLimiters';
import { parse } from '../../utils/validation';
import { DISPUTE_OUTCOMES, DISPUTE_REASONS } from './dispute.model';
import {
  addAdminMessage,
  addPartyMessage,
  getDisputeForAdmin,
  getOrderDispute,
  listDisputes,
  openDispute,
  resolveDispute,
} from './disputes.service';

const marketplaceUser = [authenticate, requireRole('buyer', 'creator'), requireAudience('web')];
const party = (role: string) => role as 'buyer' | 'creator';

const httpsLink = z
  .string()
  .trim()
  .max(500)
  .refine((value) => {
    try {
      return new URL(value).protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Links must start with https://');

const messageSchema = z
  .object({
    text: z.string().trim().min(2, 'Write a message').max(2000, 'Keep messages under 2,000 characters'),
    links: z.array(httpsLink).max(5, 'Add up to 5 links').default([]),
  })
  .strict();

const openSchema = z
  .object({
    reason: z.enum(DISPUTE_REASONS, { error: 'Pick a reason' }),
    description: z.string().trim().min(20, 'Explain what went wrong in at least 20 characters').max(2000),
    links: z.array(httpsLink).max(5, 'Add up to 5 links').default([]),
  })
  .strict();

/** Mounted on /api/v1/orders: the brand's and creator's side of a dispute. */
export const orderDisputeRouter = Router();

orderDisputeRouter.get('/:id/dispute', ...marketplaceUser, async (req, res) => {
  res.json(await getOrderDispute(String(req.params.id), req.auth!.userId, party(req.auth!.role)));
});

orderDisputeRouter.post('/:id/dispute', disputeLimiter, ...marketplaceUser, async (req, res) => {
  res.status(201).json(await openDispute(String(req.params.id), req.auth!.userId, party(req.auth!.role), parse(openSchema, req.body), req));
});

orderDisputeRouter.post('/:id/dispute/messages', disputeLimiter, ...marketplaceUser, async (req, res) => {
  res.status(201).json(await addPartyMessage(String(req.params.id), req.auth!.userId, party(req.auth!.role), parse(messageSchema, req.body), req));
});

/** /api/v1/admin/disputes */
export const adminDisputesRouter = Router();

const listQuery = z.object({
  status: z.enum(['open', 'resolved']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

adminDisputesRouter.get('/', ...adminOnly, async (req, res) => {
  res.json(await listDisputes(parse(listQuery, req.query)));
});

adminDisputesRouter.get('/:id', ...adminOnly, async (req, res) => {
  res.json(await getDisputeForAdmin(String(req.params.id)));
});

adminDisputesRouter.post('/:id/messages', ...adminOnly, async (req, res) => {
  res.status(201).json(await addAdminMessage(String(req.params.id), req.auth!.userId, parse(messageSchema, req.body), req));
});

const resolveSchema = z
  .object({
    outcome: z.enum(DISPUTE_OUTCOMES),
    refundPaise: z.number().int().min(0).optional(),
    note: z.string().trim().min(10, 'Explain the decision in at least 10 characters (both sides see it)').max(2000),
  })
  .strict()
  .refine((v) => v.outcome !== 'refund' || v.refundPaise !== undefined, { message: 'Enter the refund amount (0 for none)', path: ['refundPaise'] });

adminDisputesRouter.post('/:id/resolve', ...adminOnly, async (req, res) => {
  res.json(await resolveDispute(String(req.params.id), req.auth!.userId, parse(resolveSchema, req.body), req));
});
