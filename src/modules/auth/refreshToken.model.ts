import { Schema, Types, model, type InferSchemaType } from 'mongoose';

export const TOKEN_AUDIENCES = ['web', 'admin'] as const;
export type TokenAudience = (typeof TOKEN_AUDIENCES)[number];

const refreshTokenSchema = new Schema(
  {
    userId: { type: Types.ObjectId, ref: 'User', required: true },
    audience: { type: String, enum: TOKEN_AUDIENCES, required: true },
    /** HMAC of the opaque token; the raw token only ever lives in the cookie */
    tokenHash: { type: String, required: true },
    /** All tokens produced by rotating one login share a family */
    familyId: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    replacedAt: { type: Date },
    replacedBy: { type: Types.ObjectId },
    revokedAt: { type: Date },
    revokedReason: { type: String },
    createdByIp: { type: String },
    userAgent: { type: String, maxlength: 300 },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

refreshTokenSchema.index({ tokenHash: 1 }, { unique: true });
refreshTokenSchema.index({ familyId: 1 });
refreshTokenSchema.index({ userId: 1, createdAt: -1 });
refreshTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export type RefreshToken = InferSchemaType<typeof refreshTokenSchema>;
export const RefreshTokenModel = model('RefreshToken', refreshTokenSchema, 'refreshTokens');
