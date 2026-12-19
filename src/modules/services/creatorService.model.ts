import { Schema, Types, model, type HydratedDocument, type InferSchemaType } from 'mongoose';

/**
 * A priced deliverable on a creator's service menu. Prices are integer paise.
 * Orders (Milestone 6) copy the title, price and delivery time at booking, so
 * later edits never change an existing order.
 */
export const SERVICE_STATUSES = ['active', 'paused', 'archived'] as const;
export type ServiceStatus = (typeof SERVICE_STATUSES)[number];

export const MAX_SERVICES_PER_CREATOR = 20;
export const MIN_DELIVERY_DAYS = 1;
export const MAX_DELIVERY_DAYS = 60;
export const MAX_REVISIONS = 5;

const creatorServiceSchema = new Schema(
  {
    /** The creator's user id */
    creatorId: { type: Types.ObjectId, ref: 'User', required: true },
    categoryId: { type: Types.ObjectId, ref: 'ServiceCategory', required: true },
    title: { type: String, required: true, trim: true, minlength: 3, maxlength: 80 },
    description: { type: String, trim: true, maxlength: 1000 },
    pricePaise: {
      type: Number,
      required: true,
      min: 0,
      validate: { validator: Number.isInteger, message: 'Price must be whole paise' },
    },
    deliveryDays: { type: Number, required: true, min: MIN_DELIVERY_DAYS, max: MAX_DELIVERY_DAYS },
    revisionsIncluded: { type: Number, default: 1, min: 0, max: MAX_REVISIONS },
    status: { type: String, enum: SERVICE_STATUSES, required: true, default: 'active' },
    archivedAt: { type: Date },
  },
  {
    timestamps: true,
    toJSON: {
      versionKey: false,
      transform(_doc, ret: Record<string, unknown>) {
        ret.id = String(ret._id);
        delete ret._id;
        return ret;
      },
    },
  },
);

creatorServiceSchema.index({ creatorId: 1, status: 1, createdAt: -1 });
creatorServiceSchema.index({ categoryId: 1, status: 1, pricePaise: 1 });

export type CreatorService = InferSchemaType<typeof creatorServiceSchema>;
export type CreatorServiceDocument = HydratedDocument<CreatorService>;
export const CreatorServiceModel = model('CreatorService', creatorServiceSchema, 'creatorServices');
