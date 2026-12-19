import { Schema, Types, model, type InferSchemaType } from 'mongoose';

/** Point-in-time profile + insight snapshot, one per successful sync. */
const insightSchema = new Schema(
  {
    userId: { type: Types.ObjectId, ref: 'User', required: true },
    connectionId: { type: Types.ObjectId, ref: 'InstagramConnection', required: true },
    igUserId: { type: String, required: true },
    capturedAt: { type: Date, required: true },
    followersCount: { type: Number },
    followsCount: { type: Number },
    mediaCount: { type: Number },
    engagementRateBp: { type: Number },
    avgLikes: { type: Number },
    avgComments: { type: Number },
    /** Account insights over the last 28 days, as returned by Meta (metric -> value) */
    insights: { type: Map, of: Number },
    insightsPeriodDays: { type: Number },
  },
  { timestamps: false, versionKey: false },
);
insightSchema.index({ userId: 1, capturedAt: -1 });
insightSchema.index({ igUserId: 1, capturedAt: -1 });

/** Recent media metadata (no files are copied). */
const mediaSchema = new Schema(
  {
    userId: { type: Types.ObjectId, ref: 'User', required: true },
    connectionId: { type: Types.ObjectId, ref: 'InstagramConnection', required: true },
    igUserId: { type: String, required: true },
    igMediaId: { type: String, required: true },
    caption: { type: String, maxlength: 2200 },
    mediaType: { type: String },
    mediaProductType: { type: String },
    permalink: { type: String },
    /** Instagram CDN URLs expire; refreshed on every sync */
    thumbnailUrl: { type: String },
    mediaUrl: { type: String },
    postedAt: { type: Date },
    likeCount: { type: Number },
    commentsCount: { type: Number },
    fetchedAt: { type: Date, required: true },
  },
  { timestamps: false, versionKey: false },
);
mediaSchema.index({ igUserId: 1, igMediaId: 1 }, { unique: true });
mediaSchema.index({ userId: 1, postedAt: -1 });

export type InstagramInsight = InferSchemaType<typeof insightSchema>;
export type InstagramMediaSnapshot = InferSchemaType<typeof mediaSchema>;

export const InstagramInsightModel = model('InstagramInsight', insightSchema, 'instagramInsights');
export const InstagramMediaSnapshotModel = model('InstagramMediaSnapshot', mediaSchema, 'instagramMediaSnapshots');

/** Meta data-deletion requests, so the status URL can report progress. */
const deletionSchema = new Schema(
  {
    confirmationCode: { type: String, required: true },
    igUserId: { type: String, required: true },
    status: { type: String, enum: ['completed', 'no_data'], required: true },
    completedAt: { type: Date },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);
deletionSchema.index({ confirmationCode: 1 }, { unique: true });

export const DataDeletionRequestModel = model('DataDeletionRequest', deletionSchema, 'dataDeletionRequests');
