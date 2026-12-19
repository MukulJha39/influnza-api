import type { Types } from 'mongoose';
import { UserModel } from '../users/user.model';
import { notify, notifyMany } from './notifications.service';

/** The order fields the messages need (an order document satisfies it). */
export interface NotifiableOrder {
  _id: Types.ObjectId;
  number: string;
  buyerId: Types.ObjectId;
  creatorId: Types.ObjectId;
  status: string;
  service: { title: string };
  pricePaise: number;
  balancePaise?: number | null;
  acceptBy?: Date | null;
  payBy?: Date | null;
  deliverBy?: Date | null;
  reviewBy?: Date | null;
  postBy?: Date | null;
  cancellation?: { reason?: string | null; note?: string | null } | null;
  refund?: { amountPaise?: number | null } | null;
  drafts?: Array<{ feedback?: string | null }>;
}

export type OrderNotice =
  | 'placed'
  | 'hired'
  | 'accepted'
  | 'balance_paid'
  | 'draft_submitted'
  | 'revision_requested'
  | 'approved'
  | 'auto_approved'
  | 'completed'
  | 'cancelled'
  | 'refund_processed'
  | 'accept_reminder'
  | 'pay_reminder'
  | 'review_reminder'
  | 'deliver_reminder';

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2, minimumFractionDigits: 0 });
export const money = (paise: number) => inr.format(paise / 100);

const when = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
/** "18 Dec, 3:30 pm" in India time. */
export const at = (date?: Date | null) => (date ? when.format(date) : 'soon');

const excerpt = (text: string | null | undefined, max = 160) => {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

async function names(order: NotifiableOrder) {
  const users = await UserModel.find({ _id: { $in: [order.buyerId, order.creatorId] } }).select('name').lean();
  const byId = new Map(users.map((u) => [String(u._id), u.name]));
  return { brand: byId.get(String(order.buyerId)) ?? 'The brand', creator: byId.get(String(order.creatorId)) ?? 'The creator' };
}

function refundLine(order: NotifiableOrder): string {
  const amount = order.refund?.amountPaise ?? 0;
  return amount > 0
    ? `${money(amount)} will be refunded to your original payment method, usually within 5–7 working days.`
    : 'No refund is due for this order under the refund policy.';
}

/**
 * Tells the brand and/or creator what happened to an order. Called after the
 * change is saved; never throws.
 */
export async function notifyOrder(order: NotifiableOrder, notice: OrderNotice): Promise<void> {
  try {
    const { brand, creator } = await names(order);
    const link = `/dashboard/orders/${order._id}`;
    const service = order.service.title;
    const base = { link, orderId: order._id, type: `order.${notice}` };
    const toBrand = (title: string, body: string, channels: { email?: boolean; sms?: boolean } = { email: true }) =>
      notify({ ...base, userId: order.buyerId, title, body, ...channels });
    const toCreator = (title: string, body: string, channels: { email?: boolean; sms?: boolean } = { email: true }) =>
      notify({ ...base, userId: order.creatorId, title, body, ...channels });
    const urgent = { email: true, sms: true };

    switch (notice) {
      case 'placed':
        return toCreator(
          `New booking: ${service}`,
          `${brand} booked "${service}" (${order.number}) for ${money(order.pricePaise)}. Read the brief and accept or decline by ${at(order.acceptBy)}.`,
          urgent,
        );
      case 'hired':
        // The brand paid the booking amount for a creator who applied to their campaign post
        if (order.status === 'awaiting_payment') {
          await toCreator(
            `You're hired: ${service}`,
            `${brand} hired you for "${service}" (${order.number}) at ${money(order.pricePaise)}. Work starts once they pay the balance, due by ${at(order.payBy)}; we'll let you know.`,
            urgent,
          );
          return toBrand(
            `Booking confirmed: pay the balance for ${service}`,
            `You hired ${creator} for "${service}" (${order.number}). Pay the balance of ${money(order.balancePaise ?? 0)} by ${at(order.payBy)} to start the work. If it is not paid in time, the order is cancelled and the booking amount is kept.`,
            urgent,
          );
        }
        return toCreator(
          `You're hired: start work on ${service}`,
          `${brand} hired you for "${service}" (${order.number}) at ${money(order.pricePaise)} and paid in full. Share your draft by ${at(order.deliverBy)}.`,
          urgent,
        );
      case 'accepted':
        return order.status === 'awaiting_payment'
          ? toBrand(
              `${creator} accepted your booking`,
              `Pay the balance of ${money(order.balancePaise ?? 0)} for "${service}" (${order.number}) by ${at(order.payBy)} to start the work. If it is not paid in time, the order is cancelled and the booking amount is kept.`,
              urgent,
            )
          : toBrand(`${creator} accepted your booking`, `Work on "${service}" (${order.number}) has started. The draft is due by ${at(order.deliverBy)}.`, urgent);
      case 'balance_paid':
        return toCreator(
          `Balance paid: start work on ${service}`,
          `${brand} paid in full for "${service}" (${order.number}). Share your draft by ${at(order.deliverBy)}.`,
          urgent,
        );
      case 'draft_submitted':
        return toBrand(
          `Draft ready for review: ${service}`,
          `${creator} shared a draft for "${service}" (${order.number}). Approve it or ask for changes by ${at(order.reviewBy)}; after that it is approved automatically.`,
          urgent,
        );
      case 'revision_requested': {
        const feedback = excerpt(order.drafts?.at(-1)?.feedback);
        return toCreator(
          `Changes requested: ${service}`,
          `${brand} asked for changes to "${service}" (${order.number})${feedback ? `: "${feedback}"` : ''}. Share the new draft by ${at(order.deliverBy)}.`,
          urgent,
        );
      }
      case 'approved':
      case 'auto_approved': {
        const how = notice === 'auto_approved' ? 'was approved automatically (the review time ended)' : `was approved by ${brand}`;
        if (order.status === 'completed') return notifyOrder(order, 'completed');
        return toCreator(
          `Draft approved: post it on Instagram`,
          `Your draft for "${service}" (${order.number}) ${how}. Publish it and share the live post link by ${at(order.postBy)}.`,
          urgent,
        );
      }
      case 'completed':
        await toCreator(
          `Order completed: ${service}`,
          `"${service}" (${order.number}) is complete. You earn ${money(order.pricePaise)}; it will be paid to your bank account.`,
        );
        return toBrand(`Order completed: ${service}`, `${creator} completed "${service}" (${order.number}). Rate your experience to help other brands.`);
      case 'cancelled':
        return notifyCancelled(order, { brand, creator, service, toBrand, toCreator, urgent });
      case 'refund_processed':
        return toBrand(`Refund processed: ${money(order.refund?.amountPaise ?? 0)}`, `Your refund for "${service}" (${order.number}) has been processed. It can take a few working days to show in your account.`);
      case 'accept_reminder':
        return toCreator(`Reminder: accept ${service}`, `${brand}'s booking "${service}" (${order.number}) is waiting. Accept or decline by ${at(order.acceptBy)}, or it is cancelled.`, urgent);
      case 'pay_reminder':
        return toBrand(`Reminder: pay the balance for ${service}`, `Pay ${money(order.balancePaise ?? 0)} for "${service}" (${order.number}) by ${at(order.payBy)}, or the order is cancelled and the booking amount is kept.`, urgent);
      case 'review_reminder':
        return toBrand(`Reminder: review the draft for ${service}`, `The draft for "${service}" (${order.number}) is approved automatically at ${at(order.reviewBy)} unless you approve it or ask for changes first.`, urgent);
      case 'deliver_reminder':
        return toCreator(`Reminder: draft due for ${service}`, `Share your draft for "${service}" (${order.number}) by ${at(order.deliverBy)}. After that the brand may cancel.`, urgent);
    }
  } catch (error) {
    console.warn(`[notifications] order ${order.number} ${notice}: ${(error as Error).message}`);
  }
}

type Send = (title: string, body: string, channels?: { email?: boolean; sms?: boolean }) => Promise<void>;

async function notifyCancelled(
  order: NotifiableOrder,
  ctx: { brand: string; creator: string; service: string; toBrand: Send; toCreator: Send; urgent: { email: boolean; sms: boolean } },
) {
  const { brand, creator, service, toBrand, toCreator, urgent } = ctx;
  const ref = `"${service}" (${order.number})`;
  const refund = refundLine(order);
  const note = excerpt(order.cancellation?.note);
  switch (order.cancellation?.reason) {
    case 'creator_declined':
      return toBrand(`${creator} declined your booking`, `${creator} cannot do ${ref}${note ? `: "${note}"` : ''}. ${refund}`, urgent);
    case 'accept_timeout':
      await toCreator(`Booking expired: ${service}`, `You did not accept ${ref} in time, so it was cancelled.`);
      return toBrand(`${creator} did not accept in time`, `Your booking ${ref} was cancelled because ${creator} did not accept within 48 hours. ${refund}`, urgent);
    case 'buyer_cancelled':
      return toCreator(`${brand} cancelled a booking`, `${brand} cancelled ${ref}. You do not need to do anything.`, urgent);
    case 'payment_timeout':
      await toCreator(`Booking cancelled: ${service}`, `${brand} did not pay the balance for ${ref} in time, so it was cancelled. You do not need to do anything.`);
      return toBrand(`Order cancelled: balance not paid`, `${ref} was cancelled because the balance was not paid in time. ${refund}`);
    case 'late_delivery':
      await toCreator(`${brand} cancelled: deadline missed`, `${brand} cancelled ${ref} because the delivery date passed.`, urgent);
      return toBrand(`Order cancelled: ${service}`, `You cancelled ${ref}. ${refund}`);
    default: {
      const why = note ? ` Reason: "${note}".` : '';
      await toCreator(`Order cancelled by Influnza: ${service}`, `Our team cancelled ${ref}.${why}`, urgent);
      return toBrand(`Order cancelled by Influnza: ${service}`, `Our team cancelled ${ref}.${why} ${refund}`, urgent);
    }
  }
}

export async function notifyPayout(creatorId: Types.ObjectId | string, amountPaise: number, orders: number, reference: string) {
  await notify({
    userId: creatorId,
    type: 'payout.recorded',
    title: `Payout sent: ${money(amountPaise)}`,
    body: `We sent ${money(amountPaise)} for ${orders} completed ${orders === 1 ? 'order' : 'orders'} (reference ${reference}). It can take a few hours to reach your account.`,
    link: '/dashboard/earnings',
    email: true,
    sms: true,
  });
}

export { notify, notifyMany };
