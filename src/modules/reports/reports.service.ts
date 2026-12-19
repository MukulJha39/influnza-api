import { Types, isValidObjectId } from 'mongoose';
import { AppError } from '../../utils/AppError';
import { DisputeModel } from '../disputes/dispute.model';
import { OrderModel, PaymentModel } from '../orders/orders.models';
import { STATUS_GROUPS, paidFor } from '../orders/orders.service';
import { PayoutModel } from '../payouts/payouts.models';
import { getPlatformSettings } from '../settings/platformSettings';
import { UserModel } from '../users/user.model';

/** Reports use India time: a day runs from 00:00 to 24:00 IST. */
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_REPORT_DAYS = 366;
const MAX_CSV_ROWS = 10_000;

/** "2026-12-01" (IST) → the UTC instant that day starts. */
export function istDayStart(day: string): Date {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!) - IST_OFFSET_MS);
}

export function istDay(date: Date): string {
  return new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export interface ReportRange {
  from: string;
  to: string;
}

/** The range as [start, end): both days included. */
export function rangeOf({ from, to }: ReportRange) {
  const start = istDayStart(from);
  const end = new Date(istDayStart(to).getTime() + DAY_MS);
  if (end <= start) throw new AppError(400, 'VALIDATION_ERROR', 'The start date must be on or before the end date');
  if ((end.getTime() - start.getTime()) / DAY_MS > MAX_REPORT_DAYS) throw new AppError(400, 'VALIDATION_ERROR', `Reports can cover up to ${MAX_REPORT_DAYS} days`);
  return { start, end };
}

const sum = (field: string) => ({ $sum: field });
const istDayExpr = (field: string) => ({ $dateToString: { format: '%Y-%m-%d', date: field, timezone: '+05:30' } });

/** What the brand has paid for an order, as an aggregation expression (mirrors paidFor). */
const PAID_EXPR = {
  $add: [{ $ifNull: ['$bookingPaise', '$totalPaise'] }, { $cond: [{ $ifNull: ['$balancePaidAt', false] }, { $ifNull: ['$balancePaise', 0] }, 0] }],
};

async function names(ids: Types.ObjectId[]) {
  const users = await UserModel.find({ _id: { $in: ids } }).select('name').lean();
  return new Map(users.map((u) => [String(u._id), u.name]));
}

/**
 * Money in a date range:
 * - collected: booking and balance payments received;
 * - refunded: refunds Razorpay processed (including late balance payments returned in full);
 * - revenue: platform fees on orders completed, plus what was kept from cancelled orders
 *   (the creator is not paid for those);
 * - creator earnings: prices of orders completed; payouts: transfers recorded.
 * "Now" figures ignore the range.
 */
export async function summaryReport(range: ReportRange) {
  const { start, end } = rangeOf(range);
  const within = { $gte: start, $lt: end };

  const [payments, refundParts, orphanRefunds, placed, completed, cancelled, payouts, owed, held, openDisputes, dailyCollected, dailyFees, dailyRetained, topCreators, topBrands] =
    await Promise.all([
      PaymentModel.aggregate<{ _id: string; amount: number; count: number }>([
        { $match: { status: 'paid', paidAt: within } },
        { $group: { _id: { $ifNull: ['$kind', 'booking'] }, amount: sum('$amountPaise'), count: { $sum: 1 } } },
      ]),
      OrderModel.aggregate<{ amount: number; count: number }>([
        { $match: { 'refund.parts.processedAt': within } },
        { $unwind: '$refund.parts' },
        { $match: { 'refund.parts.status': 'processed', 'refund.parts.processedAt': within } },
        { $group: { _id: null, amount: sum('$refund.parts.amountPaise'), count: { $sum: 1 } } },
      ]),
      PaymentModel.aggregate<{ amount: number; count: number }>([
        { $match: { 'orphanRefund.gatewayRefundId': { $exists: true }, 'orphanRefund.at': within } },
        { $group: { _id: null, amount: sum('$amountPaise'), count: { $sum: 1 } } },
      ]),
      OrderModel.aggregate<{ count: number; value: number }>([
        { $match: { createdAt: within } },
        { $group: { _id: null, count: { $sum: 1 }, value: sum('$totalPaise') } },
      ]),
      OrderModel.aggregate<{ count: number; earnings: number; fees: number }>([
        { $match: { status: 'completed', completedAt: within } },
        { $group: { _id: null, count: { $sum: 1 }, earnings: sum('$pricePaise'), fees: sum('$feePaise') } },
      ]),
      OrderModel.aggregate<{ count: number; retained: number; refunded: number }>([
        { $match: { status: 'cancelled', 'cancellation.at': within } },
        { $group: { _id: null, count: { $sum: 1 }, retained: sum('$refund.retainedPaise'), refunded: sum('$refund.amountPaise') } },
      ]),
      PayoutModel.aggregate<{ amount: number; count: number }>([
        { $match: { paidAt: within } },
        { $group: { _id: null, amount: sum('$amountPaise'), count: { $sum: 1 } } },
      ]),
      OrderModel.aggregate<{ amount: number; count: number }>([
        { $match: { status: 'completed', 'payout.payoutId': { $exists: false } } },
        { $group: { _id: null, amount: sum('$pricePaise'), count: { $sum: 1 } } },
      ]),
      OrderModel.aggregate<{ amount: number; count: number }>([
        { $match: { status: { $in: STATUS_GROUPS.active } } },
        { $group: { _id: null, amount: { $sum: PAID_EXPR }, count: { $sum: 1 } } },
      ]),
      DisputeModel.countDocuments({ status: 'open' }),
      PaymentModel.aggregate<{ _id: string; amount: number }>([
        { $match: { status: 'paid', paidAt: within } },
        { $group: { _id: istDayExpr('$paidAt'), amount: sum('$amountPaise') } },
      ]),
      OrderModel.aggregate<{ _id: string; amount: number }>([
        { $match: { status: 'completed', completedAt: within } },
        { $group: { _id: istDayExpr('$completedAt'), amount: sum('$feePaise') } },
      ]),
      OrderModel.aggregate<{ _id: string; amount: number }>([
        { $match: { status: 'cancelled', 'cancellation.at': within } },
        { $group: { _id: istDayExpr('$cancellation.at'), amount: sum('$refund.retainedPaise') } },
      ]),
      OrderModel.aggregate<{ _id: Types.ObjectId; earnings: number; orders: number }>([
        { $match: { status: 'completed', completedAt: within } },
        { $group: { _id: '$creatorId', earnings: sum('$pricePaise'), orders: { $sum: 1 } } },
        { $sort: { earnings: -1 } },
        { $limit: 10 },
      ]),
      PaymentModel.aggregate<{ _id: Types.ObjectId; paid: number; payments: number }>([
        { $match: { status: 'paid', paidAt: within } },
        { $group: { _id: '$buyerId', paid: sum('$amountPaise'), payments: { $sum: 1 } } },
        { $sort: { paid: -1 } },
        { $limit: 10 },
      ]),
    ]);

  const kind = (k: string) => payments.find((p) => p._id === k) ?? { amount: 0, count: 0 };
  const fees = completed[0]?.fees ?? 0;
  const retained = cancelled[0]?.retained ?? 0;
  const who = await names([...topCreators.map((c) => c._id), ...topBrands.map((b) => b._id)]);

  const days: Array<{ day: string; collectedPaise: number; revenuePaise: number }> = [];
  const collectedBy = new Map(dailyCollected.map((d) => [d._id, d.amount]));
  const feesBy = new Map(dailyFees.map((d) => [d._id, d.amount]));
  const retainedBy = new Map(dailyRetained.map((d) => [d._id, d.amount]));
  for (let t = start.getTime(); t < end.getTime(); t += DAY_MS) {
    const day = istDay(new Date(t));
    days.push({ day, collectedPaise: collectedBy.get(day) ?? 0, revenuePaise: (feesBy.get(day) ?? 0) + (retainedBy.get(day) ?? 0) });
  }

  return {
    range: { from: range.from, to: range.to, timezone: 'Asia/Kolkata' },
    collected: {
      totalPaise: kind('booking').amount + kind('balance').amount,
      bookingPaise: kind('booking').amount,
      balancePaise: kind('balance').amount,
      payments: kind('booking').count + kind('balance').count,
    },
    refunded: {
      totalPaise: (refundParts[0]?.amount ?? 0) + (orphanRefunds[0]?.amount ?? 0),
      refunds: (refundParts[0]?.count ?? 0) + (orphanRefunds[0]?.count ?? 0),
    },
    revenue: { totalPaise: fees + retained, feesPaise: fees, retainedPaise: retained },
    orders: {
      placed: placed[0]?.count ?? 0,
      placedValuePaise: placed[0]?.value ?? 0,
      completed: completed[0]?.count ?? 0,
      cancelled: cancelled[0]?.count ?? 0,
    },
    creatorEarningsPaise: completed[0]?.earnings ?? 0,
    payouts: { totalPaise: payouts[0]?.amount ?? 0, count: payouts[0]?.count ?? 0 },
    now: {
      owedToCreatorsPaise: owed[0]?.amount ?? 0,
      ordersAwaitingPayout: owed[0]?.count ?? 0,
      heldOnActiveOrdersPaise: held[0]?.amount ?? 0,
      activeOrders: held[0]?.count ?? 0,
      openDisputes,
    },
    daily: days,
    topCreators: topCreators.map((c) => ({ id: String(c._id), name: who.get(String(c._id)) ?? 'Creator', earningsPaise: c.earnings, orders: c.orders })),
    topBrands: topBrands.map((b) => ({ id: String(b._id), name: who.get(String(b._id)) ?? 'Brand', paidPaise: b.paid, payments: b.payments })),
  };
}

/** One CSV cell: quoted, and never read as a formula by spreadsheets. */
export function csvCell(value: unknown): string {
  let text = value === undefined || value === null ? '' : value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

const rupees = (paise: number | undefined | null) => (paise === undefined || paise === null ? '' : (paise / 100).toFixed(2));

/** Orders placed in the range, one row each, amounts in rupees. */
export async function ordersCsv(range: ReportRange): Promise<string> {
  const { start, end } = rangeOf(range);
  const orders = await OrderModel.find({ createdAt: { $gte: start, $lt: end } })
    .sort({ createdAt: 1 })
    .limit(MAX_CSV_ROWS)
    .lean();
  const who = await names([...new Set(orders.flatMap((o) => [String(o.buyerId), String(o.creatorId)]))].map((id) => new Types.ObjectId(id)));
  const header = [
    'Order', 'Placed (IST date)', 'Status', 'Brand', 'Creator', 'Service', 'Category',
    'Price (INR)', 'Platform fee (INR)', 'Total (INR)', 'Booking (INR)', 'Balance (INR)', 'Paid (INR)',
    'Refunded (INR)', 'Refund status', 'Kept (INR)', 'Cancel reason', 'Completed (IST date)', 'Paid out', 'Rating',
  ];
  const lines = orders.map((o) =>
    [
      o.number,
      istDay(o.createdAt),
      o.status,
      who.get(String(o.buyerId)) ?? '',
      who.get(String(o.creatorId)) ?? '',
      o.service.title,
      o.service.categoryName,
      rupees(o.pricePaise),
      rupees(o.feePaise),
      rupees(o.totalPaise),
      rupees(o.bookingPaise ?? o.totalPaise),
      rupees(o.balancePaise ?? 0),
      rupees(paidFor(o as Parameters<typeof paidFor>[0])),
      rupees(o.refund?.amountPaise),
      o.refund?.status ?? '',
      rupees(o.refund?.retainedPaise),
      o.cancellation?.reason ?? '',
      o.completedAt ? istDay(o.completedAt) : '',
      o.payout?.payoutId ? 'yes' : o.status === 'completed' ? 'no' : '',
      o.review?.rating ?? '',
    ]
      .map(csvCell)
      .join(','),
  );
  // BOM so Excel reads ₹ and Indian names correctly
  return `﻿${[header.map(csvCell).join(','), ...lines].join('\r\n')}\r\n`;
}

// ---------------------------------------------------------------------------
// Receipts
// ---------------------------------------------------------------------------

/**
 * A payment receipt (not a tax invoice: GST is not charged yet). Brands see
 * their own; admins see any.
 */
export async function receiptFor(paymentId: string, buyerId?: string) {
  const payment = isValidObjectId(paymentId) ? await PaymentModel.findOne({ _id: paymentId, ...(buyerId ? { buyerId } : {}) }) : null;
  if (!payment || payment.status !== 'paid') throw new AppError(404, 'NOT_FOUND', 'Receipt not found');
  const [settings, buyer, orders] = await Promise.all([
    getPlatformSettings(),
    UserModel.findById(payment.buyerId).select('name email phone').lean(),
    payment.kind === 'balance' ? OrderModel.find({ _id: payment.orderId }).lean() : OrderModel.find({ paymentId: payment._id }).sort({ line: 1 }).lean(),
  ]);
  const creators = await names(orders.map((o) => o.creatorId));
  const items = orders.map((o) => ({
    orderId: String(o._id),
    orderNumber: o.number,
    description:
      payment.kind === 'balance'
        ? `Balance for "${o.service.title}" by ${creators.get(String(o.creatorId)) ?? 'the creator'}`
        : `Booking amount for "${o.service.title}" by ${creators.get(String(o.creatorId)) ?? 'the creator'}`,
    // One price per order, platform fee included: receipts never show the fee
    orderTotalPaise: o.totalPaise,
    amountPaise: payment.kind === 'balance' ? payment.amountPaise : (o.bookingPaise ?? o.totalPaise),
  }));
  const refunds = [
    ...orders.flatMap((o) =>
      (o.refund?.parts ?? [])
        .filter((p) => String(p.paymentId) === String(payment._id))
        .map((p) => ({ orderNumber: o.number, amountPaise: p.amountPaise, status: p.status, processedAt: p.processedAt })),
    ),
    ...(payment.orphanRefund?.gatewayRefundId
      ? [{ orderNumber: orders[0]?.number ?? '', amountPaise: payment.amountPaise, status: 'processed', processedAt: payment.orphanRefund.at }]
      : []),
  ];
  return {
    receipt: {
      number: `RCPT-${String(payment._id).slice(-10).toUpperCase()}`,
      paymentId: String(payment._id),
      kind: payment.kind ?? 'booking',
      issuedAt: payment.paidAt,
      business: settings.business,
      billedTo: { name: buyer?.name ?? 'Brand', email: buyer?.email ?? undefined, phone: buyer?.phone ?? undefined },
      items,
      totalPaise: payment.amountPaise,
      currency: 'INR',
      method: payment.method ?? undefined,
      provider: payment.provider,
      gatewayPaymentId: payment.gatewayPaymentId ?? undefined,
      refunds,
      note: 'Payment receipt. This is not a tax invoice; GST is not charged.',
    },
  };
}

export type SummaryReport = Awaited<ReturnType<typeof summaryReport>>;
