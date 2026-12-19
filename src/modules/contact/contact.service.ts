import type { Request } from 'express';
import { Types } from 'mongoose';
import { getMessageSender } from '../../integrations/messaging';
import { AppError } from '../../utils/AppError';
import { audit } from '../audit/audit.service';
import { getPlatformSettings } from '../settings/platformSettings';
import { CONTACT_TOPICS, ContactMessageModel, type ContactTopic } from './contactMessage.model';

export const CONTACT_TOPIC_LABELS: Record<ContactTopic, string> = {
  general: 'General question',
  brand: 'Booking creators (brands)',
  creator: 'Selling as a creator',
  payments: 'Payments and refunds',
  partnership: 'Partnerships',
  press: 'Press and media',
  other: 'Something else',
};

/** The business details admins set under Commission, for the contact and legal pages. */
export async function getContactInfo() {
  const { business } = await getPlatformSettings();
  return {
    legalName: business.legalName,
    address: business.address,
    email: business.email,
    topics: CONTACT_TOPICS.map((value) => ({ value, label: CONTACT_TOPIC_LABELS[value] })),
  };
}

export async function createContactMessage(input: { name: string; email: string; phone?: string; topic: ContactTopic; message: string }, req: Request) {
  const doc = await ContactMessageModel.create(input);
  await audit({ action: 'contact.message.received', actorRole: 'public', targetType: 'contactMessage', targetId: String(doc._id), metadata: { topic: input.topic } }, req);

  // Let the team know, at the business email when one is set. Never fails the request.
  const { business } = await getPlatformSettings();
  if (business.email) {
    getMessageSender()
      .sendEmail({
        to: business.email,
        subject: `New contact message: ${CONTACT_TOPIC_LABELS[input.topic]}`,
        text: `From: ${input.name} <${input.email}>${input.phone ? ` · ${input.phone}` : ''}\nTopic: ${CONTACT_TOPIC_LABELS[input.topic]}\n\n${input.message}\n\nReply from the admin portal under Messages.`,
      })
      .catch((error: Error) => console.error('[contact] could not email the team', error.message));
  }
  return { message: { id: String(doc._id), createdAt: doc.createdAt } };
}

function view(m: { _id: Types.ObjectId; name: string; email: string; phone?: string | null; topic: ContactTopic; message: string; status: string; note?: string | null; resolvedAt?: Date | null; createdAt: Date }) {
  return {
    id: String(m._id),
    name: m.name,
    email: m.email,
    phone: m.phone ?? undefined,
    topic: m.topic,
    topicLabel: CONTACT_TOPIC_LABELS[m.topic],
    message: m.message,
    status: m.status,
    note: m.note ?? undefined,
    resolvedAt: m.resolvedAt ?? undefined,
    createdAt: m.createdAt,
  };
}

export async function listContactMessages(query: { status?: 'new' | 'resolved'; page: number; limit: number }) {
  const filter = query.status ? { status: query.status } : {};
  const [rows, total, unresolved] = await Promise.all([
    ContactMessageModel.find(filter).sort({ createdAt: -1 }).skip((query.page - 1) * query.limit).limit(query.limit).lean(),
    ContactMessageModel.countDocuments(filter),
    ContactMessageModel.countDocuments({ status: 'new' }),
  ]);
  return {
    data: rows.map((r) => view(r as Parameters<typeof view>[0])),
    counts: { new: unresolved },
    pagination: { page: query.page, limit: query.limit, total, totalPages: Math.max(1, Math.ceil(total / query.limit)) },
  };
}

export async function setContactMessageStatus(adminId: string, id: string, input: { status: 'new' | 'resolved'; note?: string }, req: Request) {
  if (!Types.ObjectId.isValid(id)) throw new AppError(404, 'NOT_FOUND', 'Message not found');
  const resolved = input.status === 'resolved';
  const updated = await ContactMessageModel.findByIdAndUpdate(
    id,
    resolved
      ? { $set: { status: 'resolved', resolvedBy: new Types.ObjectId(adminId), resolvedAt: new Date(), ...(input.note ? { note: input.note } : {}) } }
      : { $set: { status: 'new' }, $unset: { resolvedBy: 1, resolvedAt: 1 } },
    { returnDocument: 'after' },
  ).lean();
  if (!updated) throw new AppError(404, 'NOT_FOUND', 'Message not found');
  await audit({ action: resolved ? 'contact.message.resolved' : 'contact.message.reopened', actorId: adminId, actorRole: 'admin', targetType: 'contactMessage', targetId: id }, req);
  return { message: view(updated as Parameters<typeof view>[0]) };
}
