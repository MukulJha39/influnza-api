import { Schema, Types, model, type HydratedDocumentFromSchema } from 'mongoose';

/** Draft file types creators may upload, with the largest size for each kind. */
export const UPLOAD_TYPES: Record<string, { kind: 'video' | 'image'; ext: string }> = {
  'video/mp4': { kind: 'video', ext: 'mp4' },
  'video/quicktime': { kind: 'video', ext: 'mov' },
  'video/webm': { kind: 'video', ext: 'webm' },
  'image/jpeg': { kind: 'image', ext: 'jpg' },
  'image/png': { kind: 'image', ext: 'png' },
  'image/webp': { kind: 'image', ext: 'webp' },
};
export const MAX_VIDEO_BYTES = 500 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
export const MAX_FILES_PER_DRAFT = 5;
/** An upload slot must be used in a draft within this time, or the file is deleted. */
export const UPLOAD_TTL_HOURS = 24;
/** How long the signed upload URL works. */
export const UPLOAD_URL_SECONDS = 60 * 60;

/**
 * pending: slot created, browser is uploading; attached: part of a draft;
 * deleted: never attached, removed by the cleanup sweep.
 */
export const UPLOAD_STATUSES = ['pending', 'attached', 'deleted'] as const;

/** draft: a file for an order; the others are single images shown on the website */
export const IMAGE_PURPOSES = ['brand_logo', 'campaign_cover', 'creator_photo'] as const;
export type ImagePurpose = (typeof IMAGE_PURPOSES)[number];
export const MAX_WEBSITE_IMAGE_BYTES = 8 * 1024 * 1024;

function isDraft(this: unknown): boolean {
  return ((this as { purpose?: string }).purpose ?? 'draft') === 'draft';
}

const uploadSchema = new Schema(
  {
    purpose: { type: String, enum: ['draft', ...IMAGE_PURPOSES], required: true, default: 'draft' },
    /** Draft uploads only */
    orderId: { type: Types.ObjectId, ref: 'Order', required: isDraft },
    creatorId: { type: Types.ObjectId, ref: 'User', required: isDraft },
    /** Website images only: who uploaded it */
    ownerId: { type: Types.ObjectId, ref: 'User' },
    key: { type: String, required: true },
    fileName: { type: String, required: true, maxlength: 200 },
    contentType: { type: String, required: true },
    sizeBytes: { type: Number, required: true },
    status: { type: String, enum: UPLOAD_STATUSES, required: true, default: 'pending' },
    expiresAt: { type: Date, required: true },
    attachedAt: { type: Date },
  },
  { timestamps: true },
);
uploadSchema.index({ key: 1 }, { unique: true });
uploadSchema.index({ orderId: 1, status: 1 });
uploadSchema.index({ ownerId: 1, status: 1 });
uploadSchema.index({ status: 1, expiresAt: 1 });

export type UploadDocument = HydratedDocumentFromSchema<typeof uploadSchema>;
export const UploadModel = model('Upload', uploadSchema, 'uploads');
