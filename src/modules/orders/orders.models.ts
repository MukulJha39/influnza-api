import { Schema, Types, model, type HydratedDocumentFromSchema, type InferSchemaType } from 'mongoose';

/*
 * Milestone 6A: cart → one booking payment for the whole cart → one order per
 * service → the creator accepts → the brand pays the balance of that order.
 * All amounts are integer paise. The platform fee is added on top of the
 * creator's price; the creator earns the full service price. The booking
 * amount (a platform setting) counts toward the order total.
 */

const toJSON = {
  versionKey: false as const,
  transform(_doc: unknown, ret: Record<string, unknown>) {
    ret.id = String(ret._id);
    delete ret._id;
    return ret;
  },
};

// ---------------------------------------------------------------------------
// Cart
// ---------------------------------------------------------------------------

export const MAX_CART_ITEMS = 10;

const cartSchema = new Schema(
  {
    buyerId: { type: Types.ObjectId, ref: 'User', required: true },
    items: {
      type: [{ _id: false, serviceId: { type: Types.ObjectId, ref: 'CreatorService', required: true }, addedAt: { type: Date, required: true } }],
      default: [],
    },
  },
  { timestamps: true, toJSON },
);
cartSchema.index({ buyerId: 1 }, { unique: true });

export const CartModel = model('Cart', cartSchema, 'carts');

// ---------------------------------------------------------------------------
// Payment: a booking (one checkout, many orders) or a balance (one order)
// ---------------------------------------------------------------------------

export const PAYMENT_STATUSES = ['created', 'paid', 'failed'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];
export const PAYMENT_KINDS = ['booking', 'balance'] as const;
export type PaymentKind = (typeof PAYMENT_KINDS)[number];

/**
 * What was bought, copied at checkout so later edits change nothing: from a
 * listed service (cart), or from a creator's application to a campaign post.
 */
const lineSchema = new Schema(
  {
    /** Cart purchases */
    serviceId: { type: Types.ObjectId, ref: 'CreatorService' },
    /** Hires from a campaign post: the creator already agreed, so the order starts accepted */
    campaignId: { type: Types.ObjectId, ref: 'Campaign' },
    applicationId: { type: Types.ObjectId, ref: 'CampaignApplication' },
    creatorId: { type: Types.ObjectId, ref: 'User', required: true },
    categoryId: { type: Types.ObjectId, ref: 'ServiceCategory', required: true },
    categoryName: { type: String, required: true },
    categorySlug: { type: String, required: true },
    requiresPosting: { type: Boolean, required: true },
    title: { type: String, required: true },
    description: { type: String },
    pricePaise: { type: Number, required: true },
    feePaise: { type: Number, required: true },
    /** Paid at checkout; the rest is paid after the creator accepts */
    bookingPaise: { type: Number, required: true },
    deliveryDays: { type: Number, required: true },
    revisionsIncluded: { type: Number, required: true },
  },
  { _id: false },
);

const briefSchema = new Schema(
  {
    /** What the brand wants: product, key message, do's and don'ts */
    requirements: { type: String, required: true, maxlength: 3000 },
    /** Product page, brand guidelines, reference posts */
    links: { type: [String], default: [] },
  },
  { _id: false },
);

const paymentSchema = new Schema(
  {
    buyerId: { type: Types.ObjectId, ref: 'User', required: true },
    kind: { type: String, enum: PAYMENT_KINDS, required: true, default: 'booking' },
    /** Balance payments: the order being paid */
    orderId: { type: Types.ObjectId, ref: 'Order' },
    status: { type: String, enum: PAYMENT_STATUSES, required: true, default: 'created' },
    provider: { type: String, enum: ['razorpay', 'mock'], required: true },
    gatewayOrderId: { type: String, required: true },
    gatewayPaymentId: { type: String },
    method: { type: String },
    currency: { type: String, default: 'INR' },
    feeBps: { type: Number, required: true },
    /** Booking: the creators' prices and fees of every order in the checkout (what the orders are worth) */
    subtotalPaise: { type: Number, required: true },
    feePaise: { type: Number, required: true },
    /** Charged by this payment */
    amountPaise: { type: Number, required: true },
    /** Booking payments only */
    lines: { type: [lineSchema], default: undefined },
    brief: { type: briefSchema },
    paidAt: { type: Date },
    failedAt: { type: Date },
    failureReason: { type: String },
    /** A balance paid after its order was cancelled (or paid twice) is refunded in full */
    orphanRefund: {
      gatewayRefundId: { type: String },
      at: { type: Date },
      lastError: { type: String },
    },
  },
  { timestamps: true, toJSON },
);
paymentSchema.index({ gatewayOrderId: 1 }, { unique: true });
paymentSchema.index({ buyerId: 1, createdAt: -1 });
paymentSchema.index({ status: 1, createdAt: -1 });
paymentSchema.index({ orderId: 1, status: 1 }, { sparse: true });
paymentSchema.index({ 'lines.applicationId': 1, status: 1 }, { sparse: true });

export type PaymentDocument = HydratedDocumentFromSchema<typeof paymentSchema>;
export const PaymentModel = model('Payment', paymentSchema, 'payments');

// ---------------------------------------------------------------------------
// Order (one booked service)
// ---------------------------------------------------------------------------

/**
 * awaiting_acceptance → awaiting_payment (balance) → in_progress → draft_submitted
 *   → (revision_requested → draft_submitted)*
 *   → approved → completed (live post link)      [services posted on Instagram]
 *   → completed                                  [services without posting, e.g. UGC]
 * Orders whose booking already covers the total skip awaiting_payment.
 * Any open status → cancelled (with the refund the rules give).
 */
export const ORDER_STATUSES = [
  'awaiting_acceptance',
  'awaiting_payment',
  'in_progress',
  'draft_submitted',
  'revision_requested',
  'approved',
  'completed',
  'cancelled',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const CANCEL_REASONS = [
  /** Creator declined the order */
  'creator_declined',
  /** Creator did not accept in time */
  'accept_timeout',
  /** Brand cancelled before the creator accepted, or withdrew before paying the balance */
  'buyer_cancelled',
  /** Brand did not pay the balance in time */
  'payment_timeout',
  /** Brand cancelled because the creator missed the delivery or posting date */
  'late_delivery',
  /** Admin cancelled (support) */
  'admin',
  /** An admin resolved a dispute with a refund */
  'dispute',
] as const;
export type CancelReason = (typeof CANCEL_REASONS)[number];

export const REFUND_STATUSES = ['pending', 'processed', 'failed'] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];

/** A file the creator uploaded for a draft (stored in S3, or on disk in development). */
const draftFileSchema = new Schema(
  {
    uploadId: { type: Types.ObjectId, ref: 'Upload', required: true },
    key: { type: String, required: true },
    name: { type: String, required: true },
    contentType: { type: String, required: true },
    sizeBytes: { type: Number, required: true },
  },
  { _id: false },
);

const draftSchema = new Schema(
  {
    /** A link (Drive, Dropbox...), uploaded files, or both */
    url: { type: String },
    files: { type: [draftFileSchema], default: undefined },
    note: { type: String, maxlength: 1000 },
    submittedAt: { type: Date, required: true },
    decision: { type: String, enum: ['approved', 'auto_approved', 'revision_requested'] },
    feedback: { type: String, maxlength: 2000 },
    reviewedAt: { type: Date },
  },
  { _id: true },
);

/** One gateway refund: an order paid in two payments may need one from each. */
const refundPartSchema = new Schema(
  {
    paymentId: { type: Types.ObjectId, ref: 'Payment', required: true },
    kind: { type: String, enum: PAYMENT_KINDS, required: true },
    amountPaise: { type: Number, required: true },
    status: { type: String, enum: REFUND_STATUSES, required: true },
    gatewayRefundId: { type: String },
    processedAt: { type: Date },
  },
  { _id: false },
);

const eventSchema = new Schema(
  {
    type: { type: String, required: true },
    actor: { type: String, enum: ['buyer', 'creator', 'admin', 'system'], required: true },
    at: { type: Date, required: true },
    note: { type: String, maxlength: 2000 },
  },
  { _id: false },
);

const orderSchema = new Schema(
  {
    /** Human-readable reference, e.g. INF-7KQ2M9XA */
    number: { type: String, required: true },
    buyerId: { type: Types.ObjectId, ref: 'User', required: true },
    creatorId: { type: Types.ObjectId, ref: 'User', required: true },
    paymentId: { type: Types.ObjectId, ref: 'Payment', required: true },
    /** Position in the payment's lines; with paymentId makes order creation idempotent */
    line: { type: Number, required: true },
    status: { type: String, enum: ORDER_STATUSES, required: true },

    service: { type: lineSchema, required: true },
    brief: { type: briefSchema, required: true },
    /** Creator's price; also what the creator earns */
    pricePaise: { type: Number, required: true },
    feeBps: { type: Number, required: true },
    feePaise: { type: Number, required: true },
    totalPaise: { type: Number, required: true },
    /** Paid at checkout with the booking payment */
    bookingPaise: { type: Number, required: true },
    /** Paid after the creator accepts (0 when the booking covered everything) */
    balancePaise: { type: Number, required: true },
    balancePaymentId: { type: Types.ObjectId, ref: 'Payment' },
    balancePaidAt: { type: Date },

    acceptBy: { type: Date },
    /** Brand must pay the balance by this time, or the order is cancelled */
    payBy: { type: Date },
    deliverBy: { type: Date },
    reviewBy: { type: Date },
    postBy: { type: Date },
    acceptedAt: { type: Date },
    approvedAt: { type: Date },
    completedAt: { type: Date },

    revisionsUsed: { type: Number, default: 0 },
    drafts: { type: [draftSchema], default: [] },
    livePostUrl: { type: String },

    cancellation: {
      reason: { type: String, enum: CANCEL_REASONS },
      by: { type: String, enum: ['buyer', 'creator', 'admin', 'system'] },
      note: { type: String, maxlength: 1000 },
      at: { type: Date },
    },
    refund: {
      status: { type: String, enum: REFUND_STATUSES },
      amountPaise: { type: Number },
      /** Platform fee kept under the refund policy */
      retainedPaise: { type: Number },
      parts: { type: [refundPartSchema], default: undefined },
      requestedAt: { type: Date },
      processedAt: { type: Date },
      lastError: { type: String },
      attempts: { type: Number, default: 0 },
      /** Stops two workers starting the same refund at once */
      lockedUntil: { type: Date },
    },

    /** Set when an admin records paying the creator for this completed order */
    payout: {
      payoutId: { type: Types.ObjectId, ref: 'Payout' },
      paidAt: { type: Date },
    },

    /** The latest dispute. While it is open the order is paused: no actions, timers or payout. */
    dispute: {
      disputeId: { type: Types.ObjectId, ref: 'Dispute' },
      status: { type: String, enum: ['open', 'resolved'] },
      openedAt: { type: Date },
    },

    /** Set when the brand rates the creator */
    review: {
      reviewId: { type: Types.ObjectId, ref: 'Review' },
      rating: { type: Number },
      at: { type: Date },
    },

    /** Reminders already sent, e.g. "accept", "pay", "review:2", "deliver:<date>" */
    reminders: { type: [String], default: undefined },

    events: { type: [eventSchema], default: [] },
  },
  { timestamps: true, toJSON },
);
orderSchema.index({ number: 1 }, { unique: true });
orderSchema.index({ paymentId: 1, line: 1 }, { unique: true });
orderSchema.index({ buyerId: 1, createdAt: -1 });
orderSchema.index({ creatorId: 1, createdAt: -1 });
orderSchema.index({ status: 1, createdAt: -1 });
// Deadline sweeps
orderSchema.index({ status: 1, acceptBy: 1 });
orderSchema.index({ status: 1, reviewBy: 1 });
orderSchema.index({ status: 1, payBy: 1 });
orderSchema.index({ 'refund.status': 1 });
orderSchema.index({ 'refund.parts.gatewayRefundId': 1 }, { sparse: true });
// Creator earnings waiting for a payout
orderSchema.index({ status: 1, creatorId: 1, 'payout.payoutId': 1 });
orderSchema.index({ status: 1, deliverBy: 1 });
orderSchema.index({ 'dispute.status': 1 }, { sparse: true });
// Reports
orderSchema.index({ completedAt: 1 }, { sparse: true });
orderSchema.index({ 'cancellation.at': 1 }, { sparse: true });
orderSchema.index({ 'refund.processedAt': 1 }, { sparse: true });

export type Order = InferSchemaType<typeof orderSchema>;
export type OrderDocument = HydratedDocumentFromSchema<typeof orderSchema>;
export const OrderModel = model('Order', orderSchema, 'orders');
