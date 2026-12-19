import { Schema, model, type InferSchemaType } from 'mongoose';

const toJSON = {
  versionKey: false as const,
  transform(_doc: unknown, ret: Record<string, unknown>) {
    ret.id = String(ret._id);
    delete ret._id;
    return ret;
  },
};

/** Content niches a creator can pick (1 to 3). Managed by admins. */
const nicheSchema = new Schema(
  {
    slug: { type: String, required: true, trim: true, lowercase: true },
    name: { type: String, required: true, trim: true, maxlength: 60 },
    active: { type: Boolean, default: true },
    sortOrder: { type: Number, default: 100 },
  },
  { timestamps: true, toJSON },
);
nicheSchema.index({ slug: 1 }, { unique: true });
nicheSchema.index({ active: 1, sortOrder: 1 });

/**
 * Kinds of deliverable a creator can sell (reel, story, ...). Price limits
 * are stored in integer paise and apply to every creator service in the category.
 */
const serviceCategorySchema = new Schema(
  {
    slug: { type: String, required: true, trim: true, lowercase: true },
    name: { type: String, required: true, trim: true, maxlength: 60 },
    description: { type: String, trim: true, maxlength: 300 },
    minPricePaise: { type: Number, required: true, min: 0 },
    maxPricePaise: { type: Number, required: true, min: 0 },
    /** The creator publishes it on Instagram, so orders end with a live post link. False for UGC. */
    requiresPosting: { type: Boolean, default: true },
    active: { type: Boolean, default: true },
    sortOrder: { type: Number, default: 100 },
  },
  { timestamps: true, toJSON },
);
serviceCategorySchema.index({ slug: 1 }, { unique: true });
serviceCategorySchema.index({ active: 1, sortOrder: 1 });

export type Niche = InferSchemaType<typeof nicheSchema>;
export type ServiceCategory = InferSchemaType<typeof serviceCategorySchema>;
export const NicheModel = model('Niche', nicheSchema, 'niches');
export const ServiceCategoryModel = model('ServiceCategory', serviceCategorySchema, 'serviceCategories');
