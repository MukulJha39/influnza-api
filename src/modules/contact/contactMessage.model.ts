import { Schema, Types, model, type HydratedDocumentFromSchema } from 'mongoose';

export const CONTACT_TOPICS = ['general', 'brand', 'creator', 'payments', 'partnership', 'press', 'other'] as const;
export type ContactTopic = (typeof CONTACT_TOPICS)[number];
export const CONTACT_STATUSES = ['new', 'resolved'] as const;

/** A message sent from the website's contact page. */
const contactMessageSchema = new Schema(
  {
    name: { type: String, required: true, maxlength: 80 },
    email: { type: String, required: true, maxlength: 254 },
    phone: { type: String, maxlength: 20 },
    topic: { type: String, enum: CONTACT_TOPICS, required: true },
    message: { type: String, required: true, maxlength: 3000 },
    status: { type: String, enum: CONTACT_STATUSES, default: 'new' },
    resolvedBy: { type: Types.ObjectId, ref: 'User' },
    resolvedAt: { type: Date },
    note: { type: String, maxlength: 1000 },
  },
  { timestamps: true },
);
contactMessageSchema.index({ status: 1, createdAt: -1 });

export type ContactMessageDocument = HydratedDocumentFromSchema<typeof contactMessageSchema>;
export const ContactMessageModel = model('ContactMessage', contactMessageSchema, 'contactMessages');
