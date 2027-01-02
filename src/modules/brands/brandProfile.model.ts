import { Schema, Types, model, type HydratedDocumentFromSchema } from 'mongoose';
import { storedImageSchema } from '../uploads/storedImage.schema';

/** A brand's public profile. Its niches decide which creators the brand's feed shows. */
export const MAX_BRAND_NICHES = 5;
export const BRAND_ABOUT_MAX_LENGTH = 600;

const brandProfileSchema = new Schema(
  {
    userId: { type: Types.ObjectId, ref: 'User', required: true },
    about: { type: String, trim: true, maxlength: BRAND_ABOUT_MAX_LENGTH },
    website: { type: String, trim: true, maxlength: 300 },
    city: { type: String, trim: true, maxlength: 60 },
    nicheIds: { type: [{ type: Types.ObjectId, ref: 'Niche' }], default: [] },
    logo: { type: storedImageSchema },
  },
  { timestamps: true },
);
brandProfileSchema.index({ userId: 1 }, { unique: true });

export type BrandProfileDocument = HydratedDocumentFromSchema<typeof brandProfileSchema>;
export const BrandProfileModel = model('BrandProfile', brandProfileSchema, 'brandProfiles');
