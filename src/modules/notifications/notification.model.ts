import { Schema, Types, model, type HydratedDocumentFromSchema } from 'mongoose';

export const DELIVERY_STATUSES = ['pending', 'sent', 'failed', 'skipped'] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

/** Gives up on an email or SMS after this many attempts. */
export const MAX_DELIVERY_ATTEMPTS = 5;
/** Notifications are deleted after this long. */
export const NOTIFICATION_RETENTION_DAYS = 180;

const deliverySchema = new Schema(
  {
    status: { type: String, enum: DELIVERY_STATUSES, required: true },
    attempts: { type: Number, default: 0 },
    sentAt: { type: Date },
    lastError: { type: String, maxlength: 300 },
  },
  { _id: false },
);

const notificationSchema = new Schema(
  {
    userId: { type: Types.ObjectId, ref: 'User', required: true },
    /** e.g. order.placed, order.accepted, dispute.opened, payout.recorded */
    type: { type: String, required: true },
    title: { type: String, required: true, maxlength: 200 },
    body: { type: String, required: true, maxlength: 1000 },
    /** Website path to open, e.g. /dashboard/orders/{id} */
    link: { type: String, maxlength: 300 },
    orderId: { type: Types.ObjectId, ref: 'Order' },
    readAt: { type: Date },
    email: { type: deliverySchema },
    sms: { type: deliverySchema },
    /** Stops two processes sending the same email or SMS at once */
    lockedUntil: { type: Date },
  },
  { timestamps: true },
);
notificationSchema.index({ userId: 1, createdAt: -1 });
notificationSchema.index({ userId: 1, readAt: 1 });
// Retry sweep for emails and SMS that did not go out
notificationSchema.index({ 'email.status': 1, createdAt: 1 }, { partialFilterExpression: { 'email.status': 'pending' } });
notificationSchema.index({ 'sms.status': 1, createdAt: 1 }, { partialFilterExpression: { 'sms.status': 'pending' } });
notificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: NOTIFICATION_RETENTION_DAYS * 24 * 60 * 60 });

export type NotificationDocument = HydratedDocumentFromSchema<typeof notificationSchema>;
export const NotificationModel = model('Notification', notificationSchema, 'notifications');
