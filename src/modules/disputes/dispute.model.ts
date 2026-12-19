import { Schema, Types, model, type HydratedDocumentFromSchema } from 'mongoose';

export const DISPUTE_REASONS = [
  /** Brand: the creator has not delivered, or stopped responding */
  'not_delivered',
  /** Brand: the draft or post is poor or unusable */
  'poor_quality',
  /** Brand: the content does not follow the brief */
  'not_as_briefed',
  /** Creator: the brand does not respond or review */
  'brand_unresponsive',
  /** Creator: the brand asks for work beyond the brief or the service */
  'scope_change',
  'other',
] as const;
export type DisputeReason = (typeof DISPUTE_REASONS)[number];

/**
 * continue: the order resumes where it was (deadlines that passed are extended);
 * complete: the order is completed and the creator is paid in full;
 * refund: the order is cancelled and the brand gets back the amount the admin chose.
 */
export const DISPUTE_OUTCOMES = ['continue', 'complete', 'refund'] as const;
export type DisputeOutcome = (typeof DISPUTE_OUTCOMES)[number];

export const DISPUTE_STATUSES = ['open', 'resolved'] as const;
export const MAX_DISPUTE_MESSAGES = 100;

const messageSchema = new Schema(
  {
    by: { type: String, enum: ['buyer', 'creator', 'admin'], required: true },
    userId: { type: Types.ObjectId, ref: 'User', required: true },
    text: { type: String, required: true, maxlength: 2000 },
    links: { type: [String], default: undefined },
    at: { type: Date, required: true },
  },
  { _id: true },
);

const disputeSchema = new Schema(
  {
    orderId: { type: Types.ObjectId, ref: 'Order', required: true },
    orderNumber: { type: String, required: true },
    buyerId: { type: Types.ObjectId, ref: 'User', required: true },
    creatorId: { type: Types.ObjectId, ref: 'User', required: true },
    openedBy: { type: String, enum: ['buyer', 'creator'], required: true },
    reason: { type: String, enum: DISPUTE_REASONS, required: true },
    /** The order's status when the dispute was opened */
    orderStatus: { type: String, required: true },
    status: { type: String, enum: DISPUTE_STATUSES, required: true, default: 'open' },
    /** The opening statement is the first message */
    messages: { type: [messageSchema], default: [] },
    resolution: {
      outcome: { type: String, enum: DISPUTE_OUTCOMES },
      refundPaise: { type: Number },
      note: { type: String, maxlength: 2000 },
      by: { type: Types.ObjectId, ref: 'User' },
      at: { type: Date },
    },
  },
  { timestamps: true },
);
// One open dispute per order
disputeSchema.index({ orderId: 1 }, { unique: true, partialFilterExpression: { status: 'open' } });
disputeSchema.index({ orderId: 1, createdAt: -1 });
disputeSchema.index({ status: 1, createdAt: -1 });

export type DisputeDocument = HydratedDocumentFromSchema<typeof disputeSchema>;
export const DisputeModel = model('Dispute', disputeSchema, 'disputes');
