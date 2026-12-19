import { Types, isValidObjectId } from 'mongoose';
import env from '../../config/env';
import { getMessageSender } from '../../integrations/messaging';
import { AppError } from '../../utils/AppError';
import { UserModel } from '../users/user.model';
import { MAX_DELIVERY_ATTEMPTS, NotificationModel, type DeliveryStatus } from './notification.model';

export interface NotifyInput {
  userId: Types.ObjectId | string;
  type: string;
  title: string;
  body: string;
  /** Website path, e.g. /dashboard/orders/{id} */
  link?: string;
  orderId?: Types.ObjectId | string;
  /** Also send by email / SMS (when the user has an address and a provider is configured) */
  email?: boolean;
  sms?: boolean;
}

const LOCK_MS = 60 * 1000;

/**
 * Saves an in-app notification and sends the email and SMS. Never throws:
 * a notification problem must not undo the action that caused it.
 */
export async function notify(input: NotifyInput): Promise<void> {
  try {
    const user = await UserModel.findById(input.userId).select('email phone status').lean();
    if (!user) return;
    const sender = getMessageSender();
    const channel = (wanted: boolean | undefined, enabled: boolean, address: string | null | undefined): { status: DeliveryStatus } | undefined =>
      wanted ? { status: enabled && address ? 'pending' : 'skipped' } : undefined;
    const created = await NotificationModel.create({
      userId: input.userId,
      type: input.type,
      title: input.title.slice(0, 200),
      body: input.body.slice(0, 1000),
      link: input.link,
      orderId: input.orderId,
      email: channel(input.email, sender.channels.email, user.email),
      sms: channel(input.sms, sender.channels.sms, user.phone),
    });
    if (created.email?.status === 'pending' || created.sms?.status === 'pending') await deliver(created._id);
  } catch (error) {
    console.warn(`[notifications] could not notify (${input.type}): ${(error as Error).message}`);
  }
}

export async function notifyMany(userIds: Array<Types.ObjectId | string>, input: Omit<NotifyInput, 'userId'>): Promise<void> {
  for (const userId of new Set(userIds.map(String))) await notify({ ...input, userId });
}

const absolute = (link?: string | null) => `${env.websiteUrl}${link ?? '/dashboard'}`;

/** Sends a notification's pending email and SMS. Safe to run twice: a lock stops double sends. */
export async function deliver(notificationId: Types.ObjectId): Promise<void> {
  const now = new Date();
  const claimed = await NotificationModel.findOneAndUpdate(
    {
      _id: notificationId,
      $and: [
        { $or: [{ 'email.status': 'pending' }, { 'sms.status': 'pending' }] },
        { $or: [{ lockedUntil: { $exists: false } }, { lockedUntil: { $lt: now } }] },
      ],
    },
    { $set: { lockedUntil: new Date(now.getTime() + LOCK_MS) } },
    { returnDocument: 'after' },
  );
  if (!claimed) return;
  const user = await UserModel.findById(claimed.userId).select('email phone').lean();
  const sender = getMessageSender();
  const set: Record<string, unknown> = {};
  const inc: Record<string, number> = {};

  async function attempt(kind: 'email' | 'sms', send: () => Promise<void>) {
    const delivery = claimed![kind];
    if (delivery?.status !== 'pending') return;
    inc[`${kind}.attempts`] = 1;
    try {
      await send();
      set[`${kind}.status`] = 'sent';
      set[`${kind}.sentAt`] = new Date();
    } catch (error) {
      set[`${kind}.lastError`] = (error as Error).message.slice(0, 300);
      if ((delivery.attempts ?? 0) + 1 >= MAX_DELIVERY_ATTEMPTS) set[`${kind}.status`] = 'failed';
    }
  }

  await attempt('email', async () => {
    if (!user?.email) throw new Error('No email address');
    await sender.sendEmail({
      to: user.email,
      subject: claimed.title,
      text: `${claimed.body}\n\nOpen: ${absolute(claimed.link)}\n\nInflunza`,
    });
  });
  await attempt('sms', async () => {
    if (!user?.phone) throw new Error('No phone number');
    await sender.sendSms({ to: user.phone, text: `Influnza: ${claimed.title}. ${absolute(claimed.link)}` });
  });

  await NotificationModel.updateOne({ _id: claimed._id }, { $set: set, $inc: inc, $unset: { lockedUntil: 1 } });
}

/** Worker: retries emails and SMS that did not go out (provider down, crash mid-send). */
export async function processPendingDeliveries(now = new Date()): Promise<{ retried: number }> {
  const due = await NotificationModel.find({
    $or: [{ 'email.status': 'pending' }, { 'sms.status': 'pending' }],
    createdAt: { $lte: new Date(now.getTime() - LOCK_MS) },
  })
    .select('_id')
    .limit(200)
    .lean();
  for (const { _id } of due) await deliver(_id);
  return { retried: due.length };
}

// ---------------------------------------------------------------------------
// In-app inbox
// ---------------------------------------------------------------------------

function view(n: { _id: Types.ObjectId; type: string; title: string; body: string; link?: string | null; orderId?: Types.ObjectId | null; readAt?: Date | null; createdAt: Date }) {
  return {
    id: String(n._id),
    type: n.type,
    title: n.title,
    body: n.body,
    link: n.link ?? undefined,
    orderId: n.orderId ? String(n.orderId) : undefined,
    read: Boolean(n.readAt),
    createdAt: n.createdAt,
  };
}

export async function unreadCount(userId: string): Promise<number> {
  return NotificationModel.countDocuments({ userId, readAt: { $exists: false } });
}

export async function listNotifications(userId: string, query: { unread?: boolean; page: number; limit: number }) {
  const filter = { userId: new Types.ObjectId(userId), ...(query.unread ? { readAt: { $exists: false } } : {}) };
  const [rows, total, unread] = await Promise.all([
    NotificationModel.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .select('type title body link orderId readAt createdAt')
      .lean(),
    NotificationModel.countDocuments(filter),
    unreadCount(userId),
  ]);
  return {
    data: rows.map((n) => view(n as Parameters<typeof view>[0])),
    unreadCount: unread,
    pagination: { page: query.page, limit: query.limit, total, totalPages: Math.max(1, Math.ceil(total / query.limit)) },
  };
}

export async function markRead(userId: string, notificationId: string) {
  if (isValidObjectId(notificationId)) {
    await NotificationModel.updateOne({ _id: notificationId, userId, readAt: { $exists: false } }, { $set: { readAt: new Date() } });
  }
  const updated = isValidObjectId(notificationId) ? await NotificationModel.findOne({ _id: notificationId, userId }).lean() : null;
  if (!updated) throw new AppError(404, 'NOT_FOUND', 'Notification not found');
  return { notification: view(updated as Parameters<typeof view>[0]), unreadCount: await unreadCount(userId) };
}

export async function markAllRead(userId: string) {
  const result = await NotificationModel.updateMany({ userId, readAt: { $exists: false } }, { $set: { readAt: new Date() } });
  return { updated: result.modifiedCount, unreadCount: 0 };
}
