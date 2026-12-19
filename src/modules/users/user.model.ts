import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';

export const ROLES = ['creator', 'buyer', 'admin'] as const;
export type Role = (typeof ROLES)[number];

/** Roles that sign in on the public website with OTP. */
export const MARKETPLACE_ROLES = ['creator', 'buyer'] as const;
export type MarketplaceRole = (typeof MARKETPLACE_ROLES)[number];

export const USER_STATUSES = ['pending', 'active', 'suspended'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

const userSchema = new Schema(
  {
    role: { type: String, enum: ROLES, required: true },
    status: { type: String, enum: USER_STATUSES, required: true, default: 'pending' },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    /** E.164, e.g. +919876543210 */
    phone: { type: String, trim: true },
    /** Lower-cased */
    email: { type: String, trim: true, lowercase: true },
    /** Admin accounts only. Never selected by default. */
    passwordHash: { type: String, select: false },
    phoneVerifiedAt: { type: Date },
    emailVerifiedAt: { type: Date },
    lastLoginAt: { type: Date },
  },
  {
    timestamps: true,
    toJSON: {
      versionKey: false,
      transform(_doc, ret: Record<string, unknown>) {
        ret.id = String(ret._id);
        delete ret._id;
        delete ret.passwordHash;
        return ret;
      },
    },
  },
);

// One account per normalized phone / email. Partial indexes allow either to be absent.
userSchema.index({ phone: 1 }, { unique: true, partialFilterExpression: { phone: { $type: 'string' } } });
userSchema.index({ email: 1 }, { unique: true, partialFilterExpression: { email: { $type: 'string' } } });
userSchema.index({ role: 1, status: 1, createdAt: -1 });
userSchema.index({ createdAt: -1 });

export type User = InferSchemaType<typeof userSchema>;
export type UserDocument = HydratedDocument<User>;

export const UserModel = model('User', userSchema, 'users');
