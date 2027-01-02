import { Schema, Types, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { storedImageSchema } from '../uploads/storedImage.schema';

/**
 * Creator profile: the public profile fields, Instagram verification
 * (Milestone 3) and profile moderation (Milestone 4).
 */
export const VERIFICATION_STATUSES = ['unverified', 'pending', 'approved', 'rejected'] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export const VERIFICATION_METHODS = ['instagram_oauth', 'manual'] as const;
export type VerificationMethod = (typeof VERIFICATION_METHODS)[number];

/**
 * Profile moderation:
 * draft → submitted → approved | changes_requested | rejected;
 * changes_requested / rejected → submitted (creator resubmits);
 * approved → suspended → approved (admin reinstates).
 */
export const REVIEW_STATUSES = ['draft', 'submitted', 'approved', 'changes_requested', 'rejected', 'suspended'] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

export const BIO_MIN_LENGTH = 50;
export const BIO_MAX_LENGTH = 1000;
export const MAX_NICHES = 3;
export const MAX_LANGUAGES = 5;
export const GENDERS = ['female', 'male', 'other', 'prefer_not_to_say'] as const;
export const ADDRESS_MAX_LENGTH = 300;

const creatorProfileSchema = new Schema(
  {
    userId: { type: Types.ObjectId, ref: 'User', required: true },
    bio: { type: String, trim: true, maxlength: BIO_MAX_LENGTH },
    nicheIds: { type: [{ type: Types.ObjectId, ref: 'Niche' }], default: [] },
    city: { type: String, trim: true, maxlength: 60 },
    state: { type: String, trim: true },
    languages: { type: [String], default: [] },
    /** Registration details. Private: only the creator and admins see them. */
    gender: { type: String, enum: GENDERS },
    address: { type: String, trim: true, maxlength: ADDRESS_MAX_LENGTH },
    district: { type: String, trim: true, maxlength: 60 },
    /**
     * Email given by a creator who signs in with a phone number. It is not
     * verified, so it is kept apart from User.email, which can sign in.
     */
    contactEmail: { type: String, trim: true, lowercase: true, maxlength: 254 },
    /** Uploaded profile photo (public), shown instead of the Instagram picture */
    photo: { type: storedImageSchema },
    review: {
      status: { type: String, enum: REVIEW_STATUSES, required: true, default: 'draft' },
      submittedAt: { type: Date },
      reviewedAt: { type: Date },
      reviewedBy: { type: Types.ObjectId, ref: 'User' },
      /** Shown to the creator for changes_requested, rejected and suspended */
      reason: { type: String, maxlength: 500 },
      /** Set when an approved creator edits their profile, so admins can re-check it */
      changedSinceApproval: { type: Boolean, default: false },
      lastEditedAt: { type: Date },
    },
    verification: {
      status: { type: String, enum: VERIFICATION_STATUSES, required: true, default: 'unverified' },
      method: { type: String, enum: VERIFICATION_METHODS },
      submittedAt: { type: Date },
      reviewedAt: { type: Date },
      reviewedBy: { type: Types.ObjectId, ref: 'User' },
      /** Shown to the creator when rejected */
      reason: { type: String, maxlength: 500 },
      /** Instagram account the decision applies to; a different account resets to pending */
      igUserId: { type: String },
    },
    /** Fallback when Instagram OAuth is not possible (e.g. before Meta app review) */
    manualVerification: {
      instagramHandle: { type: String, trim: true, lowercase: true },
      profileUrl: { type: String, trim: true },
      followersClaimed: { type: Number },
      note: { type: String, maxlength: 500 },
      submittedAt: { type: Date },
    },
    /** From brands' reviews of completed orders (hidden reviews excluded); kept up to date by the reviews module */
    rating: {
      /** One decimal, e.g. 4.6 */
      average: { type: Number },
      count: { type: Number, default: 0 },
    },
  },
  {
    timestamps: true,
    toJSON: {
      versionKey: false,
      transform(_doc, ret: Record<string, unknown>) {
        ret.id = String(ret._id);
        delete ret._id;
        // The storage key is private; views add a signed photoUrl
        delete ret.photo;
        return ret;
      },
    },
  },
);

creatorProfileSchema.index({ userId: 1 }, { unique: true });
creatorProfileSchema.index({ 'verification.status': 1, 'verification.submittedAt': 1 });
creatorProfileSchema.index({ 'review.status': 1, 'review.submittedAt': 1 });
// Discovery filters (Milestone 5)
creatorProfileSchema.index({ city: 1, 'review.status': 1 });
creatorProfileSchema.index({ nicheIds: 1, 'review.status': 1 });
creatorProfileSchema.index({ createdAt: -1 });

export type CreatorProfile = InferSchemaType<typeof creatorProfileSchema>;
export type CreatorProfileDocument = HydratedDocument<CreatorProfile>;
export const CreatorProfileModel = model('CreatorProfile', creatorProfileSchema, 'creatorProfiles');

/** Returns the creator's profile, creating an empty one on first use. */
export async function getOrCreateCreatorProfile(userId: Types.ObjectId | string): Promise<CreatorProfileDocument> {
  return CreatorProfileModel.findOneAndUpdate(
    { userId },
    { $setOnInsert: { userId, verification: { status: 'unverified' }, review: { status: 'draft' } } },
    { upsert: true, returnDocument: 'after' },
  ) as Promise<CreatorProfileDocument>;
}
