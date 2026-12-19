import { Router } from 'express';
import { z } from 'zod';
import { adminOnly, authenticate, requireAudience, requireRole } from '../../middlewares/authenticate';
import { parse } from '../../utils/validation';
import { istDay, ordersCsv, receiptFor, summaryReport } from './reports.service';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').refine((v) => !Number.isNaN(Date.parse(v)), 'Not a real date');

/** Defaults to the last 30 days (India time), today included. */
const rangeQuery = z
  .object({ from: day.optional(), to: day.optional() })
  .transform((v) => {
    const to = v.to ?? istDay(new Date());
    const from = v.from ?? istDay(new Date(Date.parse(`${to}T00:00:00Z`) - 29 * 24 * 60 * 60 * 1000));
    return { from, to };
  });

/** /api/v1/admin/reports */
export const adminReportsRouter = Router();

adminReportsRouter.get('/summary', ...adminOnly, async (req, res) => {
  res.json(await summaryReport(parse(rangeQuery, req.query)));
});

adminReportsRouter.get('/orders.csv', ...adminOnly, async (req, res) => {
  const range = parse(rangeQuery, req.query);
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="influenzaa-orders-${range.from}-to-${range.to}.csv"`);
  res.set('Cache-Control', 'no-store');
  res.send(await ordersCsv(range));
});

adminReportsRouter.get('/receipts/:paymentId', ...adminOnly, async (req, res) => {
  res.json(await receiptFor(String(req.params.paymentId)));
});

/** /api/v1/receipts: brands' own payment receipts. */
export const receiptsRouter = Router();

receiptsRouter.get('/:paymentId', authenticate, requireRole('buyer'), requireAudience('web'), async (req, res) => {
  res.json(await receiptFor(String(req.params.paymentId), req.auth!.userId));
});
