import { Schema, Types, model, type HydratedDocumentFromSchema } from 'mongoose';

/** Brands can rate a completed order for this long. */
export const REVIEW_WINDOW_DAYS = 30;

/** One review per completed order, written by the brand about the creator. */
const reviewSchema = new Schema(
  {
    orderId: { type: Types.ObjectId, ref: 'Order', required: true },
    orderNumber: { type: String, required: true },
    creatorId: { type: Types.ObjectId, ref: 'User', required: true },
    buyerId: { type: Types.ObjectId, ref: 'User', required: true },
    serviceTitle: { type: String, required: true },
    rating: { type: Number, required: true, min: 1, max: 5 },
    comment: { type: String, maxlength: 1000 },
    /** Hidden by an admin (abuse, personal details, off-topic): not public and not counted */
    hidden: { type: Boolean, default: false },
    hiddenReason: { type: String, maxlength: 500 },
    hiddenBy: { type: Types.ObjectId, ref: 'User' },
    hiddenAt: { type: Date },
  },
  { timestamps: true },
);
reviewSchema.index({ orderId: 1 }, { unique: true });
reviewSchema.index({ creatorId: 1, hidden: 1, createdAt: -1 });
reviewSchema.index({ hidden: 1, createdAt: -1 });

export type ReviewDocument = HydratedDocumentFromSchema<typeof reviewSchema>;
export const ReviewModel = model('Review', reviewSchema, 'reviews');
