import { Router } from 'express';
import { z } from 'zod';
import { adminOnly, authenticate, requireAudience, requireRole } from '../../middlewares/authenticate';
import { parse } from '../../utils/validation';
import { getEarnings, getOwnAccount, listOwedCreators, listPayouts, owedToCreator, recordPayout, saveOwnAccount } from './payouts.service';

const creatorOnly = [authenticate, requireRole('creator'), requireAudience('web')];

// ---------------------------------------------------------------------------
// /payouts (creators)
// ---------------------------------------------------------------------------

export const payoutsRouter = Router();

const holder = z.string().trim().min(2, 'Enter the name on the account').max(100);

/** Bank accounts only for now. Older UPI details stay on file and can still be paid. */
const accountSchema = z
  .object({
    method: z.literal('bank', { error: 'Payouts go to a bank account' }).default('bank'),
    accountHolderName: holder,
    accountNumber: z
      .string()
      .trim()
      .regex(/^\d{9,18}$/, 'Account numbers have 9 to 18 digits'),
    ifsc: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Enter a valid IFSC, e.g. HDFC0001234'),
  })
  .strict();

payoutsRouter.get('/account', ...creatorOnly, async (req, res) => {
  res.json({ account: await getOwnAccount(req.auth!.userId) });
});

payoutsRouter.put('/account', ...creatorOnly, async (req, res) => {
  res.json({ account: await saveOwnAccount(req.auth!.userId, parse(accountSchema, req.body), req) });
});

payoutsRouter.get('/earnings', ...creatorOnly, async (req, res) => {
  res.json(await getEarnings(req.auth!.userId));
});

// ---------------------------------------------------------------------------
// /admin/payouts
// ---------------------------------------------------------------------------

export const adminPayoutsRouter = Router();

adminPayoutsRouter.get('/owed', ...adminOnly, async (_req, res) => {
  res.json({ data: await listOwedCreators() });
});

adminPayoutsRouter.get('/owed/:creatorId', ...adminOnly, async (req, res) => {
  res.json(await owedToCreator(String(req.params.creatorId), req.auth!.userId, req));
});

const recordSchema = z
  .object({
    creatorId: z.string().trim().min(1),
    orderIds: z.array(z.string().trim().min(1)).min(1, 'Pick at least one order').max(200),
    reference: z.string().trim().min(4, 'Enter the UTR or UPI reference').max(100),
    note: z.string().trim().max(500).optional(),
  })
  .strict();

adminPayoutsRouter.post('/', ...adminOnly, async (req, res) => {
  const payout = await recordPayout(parse(recordSchema, req.body), req.auth!.userId, req);
  res.status(201).json({ payout: { id: String(payout._id), amountPaise: payout.amountPaise, orders: payout.orderIds.length, reference: payout.reference, paidAt: payout.paidAt } });
});

const listSchema = z.object({
  creatorId: z.string().trim().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

adminPayoutsRouter.get('/', ...adminOnly, async (req, res) => {
  res.json(await listPayouts(parse(listSchema, req.query)));
});
