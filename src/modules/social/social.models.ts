import { Schema, Types, model, type HydratedDocumentFromSchema } from 'mongoose';

/*
 * Follows, likes, saves and comments between brands and creators.
 * Counts are always read from these collections (every count is an index
 * scan), so they can never drift from the rows behind them.
 */

/** Only brand → creator and creator → brand follows exist (checked in follows.service.ts). */
const followSchema = new Schema(
  {
    followerId: { type: Types.ObjectId, ref: 'User', required: true },
    followeeId: { type: Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);
followSchema.index({ followerId: 1, followeeId: 1 }, { unique: true });
followSchema.index({ followerId: 1, _id: -1 });
followSchema.index({ followeeId: 1, _id: -1 });
export const FollowModel = model('Follow', followSchema, 'follows');

/** What can be liked, saved and commented on: a creator's feed card (by user id) or a brand's campaign post. */
export const TARGET_TYPES = ['creator', 'campaign'] as const;
export type TargetType = (typeof TARGET_TYPES)[number];

export const REACTION_KINDS = ['like', 'save'] as const;
export type ReactionKind = (typeof REACTION_KINDS)[number];

const reactionSchema = new Schema(
  {
    userId: { type: Types.ObjectId, ref: 'User', required: true },
    kind: { type: String, enum: REACTION_KINDS, required: true },
    targetType: { type: String, enum: TARGET_TYPES, required: true },
    targetId: { type: Types.ObjectId, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);
reactionSchema.index({ userId: 1, kind: 1, targetType: 1, targetId: 1 }, { unique: true });
reactionSchema.index({ targetType: 1, targetId: 1, kind: 1 });
reactionSchema.index({ userId: 1, kind: 1, _id: -1 });
export const ReactionModel = model('Reaction', reactionSchema, 'reactions');

export const COMMENT_MAX_LENGTH = 500;

const commentSchema = new Schema(
  {
    targetType: { type: String, enum: TARGET_TYPES, required: true },
    targetId: { type: Types.ObjectId, required: true },
    authorId: { type: Types.ObjectId, ref: 'User', required: true },
    body: { type: String, required: true, maxlength: COMMENT_MAX_LENGTH },
    /** Hidden by an admin: only admins still see it */
    hidden: { type: Boolean, required: true, default: false },
    moderation: {
      reason: { type: String, maxlength: 500 },
      by: { type: Types.ObjectId, ref: 'User' },
      at: { type: Date },
    },
    /** Reports not yet handled by an admin */
    openReports: { type: Number, required: true, default: 0 },
  },
  { timestamps: true },
);
commentSchema.index({ targetType: 1, targetId: 1, hidden: 1, _id: -1 });
commentSchema.index({ openReports: -1, _id: -1 });
commentSchema.index({ authorId: 1, createdAt: -1 });
export type CommentDocument = HydratedDocumentFromSchema<typeof commentSchema>;
export const CommentModel = model('Comment', commentSchema, 'comments');

export const REPORT_REASONS = ['spam', 'abuse', 'contact_details', 'other'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

const commentReportSchema = new Schema(
  {
    commentId: { type: Types.ObjectId, ref: 'Comment', required: true },
    reporterId: { type: Types.ObjectId, ref: 'User', required: true },
    reason: { type: String, enum: REPORT_REASONS, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);
commentReportSchema.index({ commentId: 1, reporterId: 1 }, { unique: true });
export const CommentReportModel = model('CommentReport', commentReportSchema, 'commentReports');
