import type { Request } from 'express';
import { Types, isValidObjectId } from 'mongoose';
import { AppError } from '../../utils/AppError';
import { audit } from '../audit/audit.service';
import { money, notify } from '../notifications/orderNotifications';
import { OrderModel, type OrderDocument } from '../orders/orders.models';
import { cancelWithRefund, orderDetailFor, paidFor, transition } from '../orders/orders.service';
import { UserModel } from '../users/user.model';
import { COMPLETED_DISPUTE_DAYS, DISPUTE_IN_WORK as IN_WORK, canOpenDispute } from './disputeRules';
import {
  DisputeModel,
  MAX_DISPUTE_MESSAGES,
  type DisputeDocument,
  type DisputeOutcome,
  type DisputeReason,
} from './dispute.model';

const HOUR_MS = 60 * 60 * 1000;

type Party = 'buyer' | 'creator';

const REASON_LABELS: Record<DisputeReason, string> = {
  not_delivered: 'Not delivered',
  poor_quality: 'Poor quality',
  not_as_briefed: 'Does not follow the brief',
  brand_unresponsive: 'Brand not responding',
  scope_change: 'Work beyond the brief',
  other: 'Other',
};

async function loadOrderAs(orderId: string, userId: string, role: Party): Promise<OrderDocument> {
  const order = isValidObjectId(orderId) ? await OrderModel.findOne({ _id: orderId, [role === 'buyer' ? 'buyerId' : 'creatorId']: userId }) : null;
  if (!order) throw new AppError(404, 'NOT_FOUND', 'Order not found');
  return order;
}

/** What the brand and creator see. Admins are shown as "Influnza support". */
export function disputeView(dispute: DisputeDocument, viewerId?: string) {
  return {
    id: String(dispute._id),
    orderId: String(dispute.orderId),
    orderNumber: dispute.orderNumber,
    status: dispute.status,
    reason: dispute.reason,
    reasonLabel: REASON_LABELS[dispute.reason as DisputeReason],
    openedBy: dispute.openedBy,
    openedAt: (dispute as unknown as { createdAt: Date }).createdAt,
    messages: dispute.messages.map((m) => ({
      id: String(m._id),
      by: m.by,
      mine: viewerId ? String(m.userId) === viewerId : false,
      text: m.text,
      links: m.links ?? [],
      at: m.at,
    })),
    resolution: dispute.resolution?.outcome
      ? { outcome: dispute.resolution.outcome, refundPaise: dispute.resolution.refundPaise, note: dispute.resolution.note, at: dispute.resolution.at }
      : undefined,
  };
}

async function notifyParties(dispute: DisputeDocument, to: Party[], title: string, body: string, urgent: boolean) {
  for (const party of to) {
    await notify({
      userId: party === 'buyer' ? dispute.buyerId : dispute.creatorId,
      type: 'dispute.updated',
      title,
      body,
      link: `/dashboard/orders/${dispute.orderId}`,
      orderId: dispute.orderId,
      email: true,
      sms: urgent,
    });
  }
}

const other = (party: Party): Party => (party === 'buyer' ? 'creator' : 'buyer');

export async function openDispute(
  orderId: string,
  userId: string,
  role: Party,
  input: { reason: DisputeReason; description: string; links: string[] },
  req: Request,
) {
  const order = await loadOrderAs(orderId, userId, role);
  if (!canOpenDispute(order)) {
    throw new AppError(
      409,
      'DISPUTE_NOT_ALLOWED',
      order.dispute?.status === 'open'
        ? 'There is already an open dispute for this order'
        : `Disputes can be opened while work is under way, or within ${COMPLETED_DISPUTE_DAYS} days of completion before the creator is paid`,
      { status: order.status },
    );
  }
  const now = new Date();
  const disputeId = new Types.ObjectId();
  // Pause the order first, conditionally, so a racing action or payout cannot slip through
  const paused = await OrderModel.findOneAndUpdate(
    { _id: order._id, status: order.status, 'dispute.status': { $ne: 'open' }, 'payout.payoutId': { $exists: false } },
    {
      $set: { dispute: { disputeId, status: 'open', openedAt: now } },
      $push: { events: { type: 'dispute_opened', actor: role, at: now, note: REASON_LABELS[input.reason] } },
    },
    { returnDocument: 'after' },
  );
  if (!paused) throw new AppError(409, 'DISPUTE_NOT_ALLOWED', 'This order changed just now. Reload and try again.');
  let dispute: DisputeDocument;
  try {
    dispute = await DisputeModel.create({
      _id: disputeId,
      orderId: order._id,
      orderNumber: order.number,
      buyerId: order.buyerId,
      creatorId: order.creatorId,
      openedBy: role,
      reason: input.reason,
      orderStatus: order.status,
      messages: [{ by: role, userId, text: input.description, links: input.links.length ? input.links : undefined, at: now }],
    });
  } catch (error) {
    await OrderModel.updateOne({ _id: order._id, 'dispute.disputeId': disputeId }, { $unset: { dispute: 1 } });
    throw error;
  }
  await audit({ action: 'dispute.opened', actorId: userId, actorRole: role, targetType: 'order', targetId: String(order._id), metadata: { number: order.number, disputeId: String(disputeId), reason: input.reason } }, req);
  const who = role === 'buyer' ? 'The brand' : 'The creator';
  await notifyParties(
    dispute,
    [other(role)],
    `Dispute opened on ${order.number}`,
    `${who} opened a dispute on "${order.service.title}" (${REASON_LABELS[input.reason]}). The order is paused while our team reviews it. Add your side on the order page.`,
    true,
  );
  return { dispute: disputeView(dispute, userId), order: await orderDetailFor(paused, role) };
}

/** The order's latest dispute, for its brand or creator. */
export async function getOrderDispute(orderId: string, userId: string, role: Party) {
  const order = await loadOrderAs(orderId, userId, role);
  const dispute = await DisputeModel.findOne({ orderId: order._id }).sort({ createdAt: -1 });
  return { dispute: dispute ? disputeView(dispute, userId) : null };
}

async function pushMessage(filter: Record<string, unknown>, message: { by: Party | 'admin'; userId: string; text: string; links: string[] }) {
  return DisputeModel.findOneAndUpdate(
    { ...filter, status: 'open', [`messages.${MAX_DISPUTE_MESSAGES - 1}`]: { $exists: false } },
    { $push: { messages: { ...message, links: message.links.length ? message.links : undefined, at: new Date() } } },
    { returnDocument: 'after' },
  );
}

export async function addPartyMessage(orderId: string, userId: string, role: Party, input: { text: string; links: string[] }, req: Request) {
  const order = await loadOrderAs(orderId, userId, role);
  if (order.dispute?.status !== 'open' || !order.dispute.disputeId) throw new AppError(409, 'DISPUTE_NOT_OPEN', 'There is no open dispute for this order');
  const dispute = await pushMessage({ _id: order.dispute.disputeId }, { by: role, userId, ...input });
  if (!dispute) throw new AppError(409, 'DISPUTE_NOT_OPEN', 'This dispute is closed or has too many messages');
  await audit({ action: 'dispute.message', actorId: userId, actorRole: role, targetType: 'dispute', targetId: String(dispute._id), metadata: { number: order.number } }, req);
  await notifyParties(dispute, [other(role)], `New message on dispute ${order.number}`, `${role === 'buyer' ? 'The brand' : 'The creator'} wrote: "${input.text.slice(0, 160)}"`, false);
  return { dispute: disputeView(dispute, userId) };
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

export async function listDisputes(query: { status?: 'open' | 'resolved'; page: number; limit: number }) {
  const filter = query.status ? { status: query.status } : {};
  const [rows, total] = await Promise.all([
    DisputeModel.find(filter)
      .sort({ status: 1, createdAt: query.status === 'resolved' ? -1 : 1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit),
    DisputeModel.countDocuments(filter),
  ]);
  const people = await UserModel.find({ _id: { $in: rows.flatMap((d) => [d.buyerId, d.creatorId]) } }).select('name').lean();
  const name = new Map(people.map((p) => [String(p._id), p.name]));
  return {
    data: rows.map((d) => ({
      id: String(d._id),
      orderId: String(d.orderId),
      orderNumber: d.orderNumber,
      status: d.status,
      reason: d.reason,
      reasonLabel: REASON_LABELS[d.reason as DisputeReason],
      openedBy: d.openedBy,
      buyer: { id: String(d.buyerId), name: name.get(String(d.buyerId)) ?? 'Brand' },
      creator: { id: String(d.creatorId), name: name.get(String(d.creatorId)) ?? 'Creator' },
      messages: d.messages.length,
      openedAt: (d as unknown as { createdAt: Date }).createdAt,
      updatedAt: (d as unknown as { updatedAt: Date }).updatedAt,
      outcome: d.resolution?.outcome,
    })),
    pagination: { page: query.page, limit: query.limit, total, totalPages: Math.max(1, Math.ceil(total / query.limit)) },
  };
}

async function loadDispute(disputeId: string): Promise<DisputeDocument> {
  const dispute = isValidObjectId(disputeId) ? await DisputeModel.findById(disputeId) : null;
  if (!dispute) throw new AppError(404, 'NOT_FOUND', 'Dispute not found');
  return dispute;
}

export async function getDisputeForAdmin(disputeId: string) {
  const dispute = await loadDispute(disputeId);
  const [order, people] = await Promise.all([
    OrderModel.findById(dispute.orderId),
    UserModel.find({ _id: { $in: [dispute.buyerId, dispute.creatorId] } }).select('name email phone').lean(),
  ]);
  const contact = new Map(people.map((p) => [String(p._id), { id: String(p._id), name: p.name, email: p.email ?? undefined, phone: p.phone ?? undefined }]));
  const view = disputeView(dispute);
  return {
    dispute: { ...view, messages: view.messages.map((m, i) => ({ ...m, userId: String(dispute.messages[i]!.userId) })) },
    order: order ? await orderDetailFor(order, 'admin') : null,
    /** The most an admin can refund now (everything the brand paid) */
    maxRefundPaise: order ? paidFor(order) : 0,
    contacts: { buyer: contact.get(String(dispute.buyerId)) ?? null, creator: contact.get(String(dispute.creatorId)) ?? null },
  };
}

export async function addAdminMessage(disputeId: string, adminId: string, input: { text: string; links: string[] }, req: Request) {
  const dispute = await pushMessage({ _id: disputeId }, { by: 'admin', userId: adminId, ...input });
  if (!dispute) throw new AppError(409, 'DISPUTE_NOT_OPEN', 'This dispute is closed or has too many messages');
  await audit({ action: 'dispute.message', actorId: adminId, actorRole: 'admin', targetType: 'dispute', targetId: String(dispute._id), metadata: { number: dispute.orderNumber } }, req);
  await notifyParties(dispute, ['buyer', 'creator'], `Influnza support replied on ${dispute.orderNumber}`, input.text.slice(0, 300), false);
  return getDisputeForAdmin(disputeId);
}

const later = (current: Date | null | undefined, minimum: Date) => (current && current > minimum ? current : minimum);

/**
 * Ends a dispute. The order change is conditional on the dispute still being
 * open on the order, so two admins cannot resolve it twice.
 */
export async function resolveDispute(
  disputeId: string,
  adminId: string,
  input: { outcome: DisputeOutcome; refundPaise?: number; note: string },
  req: Request,
) {
  const dispute = await loadDispute(disputeId);
  if (dispute.status !== 'open') throw new AppError(409, 'DISPUTE_NOT_OPEN', 'This dispute is already resolved');
  const order = await OrderModel.findById(dispute.orderId);
  if (!order) throw new AppError(404, 'NOT_FOUND', 'Order not found');
  const onThisDispute = { _id: order._id, 'dispute.status': 'open', 'dispute.disputeId': dispute._id };
  const now = new Date();
  const event = { type: 'dispute_resolved', actor: 'admin' as const, note: input.note };
  let updated: OrderDocument | null = null;
  let refundPaise: number | undefined;

  if (input.outcome === 'continue') {
    const set: Record<string, unknown> = { 'dispute.status': 'resolved' };
    if (order.status === 'draft_submitted') set.reviewBy = later(order.reviewBy, new Date(now.getTime() + 72 * HOUR_MS));
    if (order.status === 'in_progress' || order.status === 'revision_requested') set.deliverBy = later(order.deliverBy, new Date(now.getTime() + 48 * HOUR_MS));
    if (order.status === 'approved') set.postBy = later(order.postBy, new Date(now.getTime() + 72 * HOUR_MS));
    updated = await transition(onThisDispute, [order.status], set, event, { duringDispute: true });
  } else if (input.outcome === 'complete') {
    updated = await transition(
      onThisDispute,
      [...IN_WORK, 'completed'],
      { status: 'completed', completedAt: order.completedAt ?? now, 'dispute.status': 'resolved' },
      event,
      { unset: { reviewBy: 1, postBy: 1 }, duringDispute: true },
    );
  } else {
    const paid = paidFor(order);
    refundPaise = input.refundPaise ?? 0;
    if (refundPaise < 0 || refundPaise > paid) throw new AppError(400, 'INVALID_REFUND', `The refund can be up to ${money(paid)}, what the brand paid`);
    updated = await cancelWithRefund(
      { ...onThisDispute, 'payout.payoutId': { $exists: false } },
      [...IN_WORK, 'completed'],
      'dispute',
      'admin',
      input.note,
      { amountPaise: refundPaise },
      { duringDispute: true },
    );
    if (updated) {
      updated = (await OrderModel.findOneAndUpdate({ _id: order._id }, { $set: { 'dispute.status': 'resolved' } }, { returnDocument: 'after' })) ?? updated;
    }
  }
  if (!updated) throw new AppError(409, 'DISPUTE_NOT_OPEN', 'This dispute or order changed just now. Reload and try again.');

  const resolved = await DisputeModel.findOneAndUpdate(
    { _id: dispute._id, status: 'open' },
    { $set: { status: 'resolved', resolution: { outcome: input.outcome, refundPaise, note: input.note, by: adminId, at: now } } },
    { returnDocument: 'after' },
  );
  await audit({ action: 'dispute.resolved', actorId: adminId, actorRole: 'admin', targetType: 'dispute', targetId: String(dispute._id), metadata: { number: dispute.orderNumber, outcome: input.outcome, refundPaise } }, req);

  const summary =
    input.outcome === 'continue'
      ? 'The order continues where it was; any deadline that passed during the dispute has been extended.'
      : input.outcome === 'complete'
        ? 'The order is complete and the creator will be paid.'
        : `The order is cancelled${refundPaise ? ` and ${money(refundPaise)} will be refunded to the brand` : ' without a refund'}.`;
  if (resolved) {
    await notifyParties(resolved, ['buyer', 'creator'], `Dispute resolved on ${dispute.orderNumber}`, `${summary} Our team's note: "${input.note.slice(0, 300)}"`, true);
  }
  return getDisputeForAdmin(String(dispute._id));
}

export const disputeReasonLabels = REASON_LABELS;
