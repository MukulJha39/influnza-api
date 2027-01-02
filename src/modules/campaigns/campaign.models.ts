import { Schema, Types, model, type HydratedDocumentFromSchema } from 'mongoose';
import { storedImageSchema } from '../uploads/storedImage.schema';

/*
 * Campaign posts: a brand posts a requirement, an admin approves it, listed
 * creators apply with their own price, and the brand hires one or more of
 * them. Hiring pays the booking amount and creates an order that the creator
 * has already accepted (see fulfilPayment in orders.service.ts).
 *
 * Money: budgets are what the brand sees (platform fee included, never shown
 * on its own). A creator's quote is the creator's own price, which is what
 * they earn; brands see it with the fee built in.
 */

export const CAMPAIGN_STATUSES = ['pending_review', 'open', 'rejected', 'closed'] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

/** brand: the brand closed it; admin: removed by our team; filled: every place was hired */
export const CAMPAIGN_CLOSE_REASONS = ['brand', 'admin', 'filled'] as const;
export type CampaignCloseReason = (typeof CAMPAIGN_CLOSE_REASONS)[number];

export const MAX_CAMPAIGN_LINKS = 5;
export const MAX_CAMPAIGN_NICHES = 3;
export const MAX_CREATORS_PER_CAMPAIGN = 20;
/** Posts waiting for review or open at once, per brand */
export const MAX_ACTIVE_CAMPAIGNS = 20;
/** How far ahead the application deadline may be */
export const MAX_APPLY_WINDOW_DAYS = 60;

const campaignSchema = new Schema(
  {
    buyerId: { type: Types.ObjectId, ref: 'User', required: true },
    title: { type: String, required: true, maxlength: 120 },
    /** The kind of content wanted (a service category) */
    categoryId: { type: Types.ObjectId, ref: 'ServiceCategory', required: true },
    /** Product, key message, do's and don'ts, dates */
    description: { type: String, required: true, maxlength: 3000 },
    links: { type: [String], default: [] },
    /** Shown at the top of the post in the creators' feed; reviewed with the post */
    cover: { type: storedImageSchema },
    nicheIds: { type: [{ type: Types.ObjectId, ref: 'Niche' }], default: [] },
    /** Preferred creator city and languages (shown to creators; not enforced) */
    city: { type: String, maxlength: 80 },
    languages: { type: [String], default: [] },
    /** Per creator, in listed prices (what the brand pays). Both optional. */
    budgetMinPaise: { type: Number, min: 0 },
    budgetMaxPaise: { type: Number, min: 0 },
    /** Creators can apply until this time */
    applyBy: { type: Date, required: true },
    creatorsNeeded: { type: Number, required: true, min: 1, max: MAX_CREATORS_PER_CAMPAIGN, default: 1 },

    status: { type: String, enum: CAMPAIGN_STATUSES, required: true, default: 'pending_review' },
    submittedAt: { type: Date, required: true },
    approvedAt: { type: Date },
    /** The latest admin decision */
    review: {
      decision: { type: String, enum: ['approved', 'rejected'] },
      reason: { type: String, maxlength: 1000 },
      by: { type: Types.ObjectId, ref: 'User' },
      at: { type: Date },
    },
    closed: {
      reason: { type: String, enum: CAMPAIGN_CLOSE_REASONS },
      note: { type: String, maxlength: 1000 },
      at: { type: Date },
    },
    applicationsCount: { type: Number, default: 0 },
    hiredCount: { type: Number, default: 0 },
  },
  { timestamps: true },
);
campaignSchema.index({ buyerId: 1, createdAt: -1 });
campaignSchema.index({ status: 1, applyBy: 1 });
campaignSchema.index({ status: 1, submittedAt: 1 });
campaignSchema.index({ status: 1, categoryId: 1, createdAt: -1 });

export type CampaignDocument = HydratedDocumentFromSchema<typeof campaignSchema>;
export const CampaignModel = model('Campaign', campaignSchema, 'campaigns');

export const APPLICATION_STATUSES = ['applied', 'shortlisted', 'declined', 'withdrawn', 'hired'] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

const applicationSchema = new Schema(
  {
    campaignId: { type: Types.ObjectId, ref: 'Campaign', required: true },
    buyerId: { type: Types.ObjectId, ref: 'User', required: true },
    creatorId: { type: Types.ObjectId, ref: 'User', required: true },
    /** The creator's price: what they earn if hired */
    pricePaise: { type: Number, required: true },
    deliveryDays: { type: Number, required: true },
    revisionsIncluded: { type: Number, required: true },
    pitch: { type: String, required: true, maxlength: 1500 },
    status: { type: String, enum: APPLICATION_STATUSES, required: true, default: 'applied' },
    /** Why the brand passed (shown to the creator) */
    declineNote: { type: String, maxlength: 500 },
    /** Set once the brand's hire payment is confirmed */
    orderId: { type: Types.ObjectId, ref: 'Order' },
    hiredAt: { type: Date },
  },
  { timestamps: true },
);
applicationSchema.index({ campaignId: 1, creatorId: 1 }, { unique: true });
applicationSchema.index({ campaignId: 1, status: 1, createdAt: 1 });
applicationSchema.index({ creatorId: 1, createdAt: -1 });

export type ApplicationDocument = HydratedDocumentFromSchema<typeof applicationSchema>;
export const CampaignApplicationModel = model('CampaignApplication', applicationSchema, 'campaignApplications');
