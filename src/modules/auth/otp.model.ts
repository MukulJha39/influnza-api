import { Schema, Types, model, type InferSchemaType } from 'mongoose';

export const OTP_PURPOSES = ['register', 'login'] as const;
export type OtpPurpose = (typeof OTP_PURPOSES)[number];
export type OtpChannel = 'sms' | 'email';

const otpSchema = new Schema(
  {
    /** Absent for a login code sent to details with no account yet (sign-up through login) */
    userId: { type: Types.ObjectId, ref: 'User' },
    /** Normalized phone (E.164) or lower-cased email */
    identifier: { type: String, required: true },
    channel: { type: String, enum: ['sms', 'email'], required: true },
    purpose: { type: String, enum: OTP_PURPOSES, required: true },
    /** HMAC of identifier + code; the code itself is never stored */
    codeHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    attempts: { type: Number, required: true, default: 0 },
    consumedAt: { type: Date },
    supersededAt: { type: Date },
    /** Kept for a day after creation so hourly send limits can be enforced */
    purgeAt: { type: Date, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

otpSchema.index({ identifier: 1, purpose: 1, createdAt: -1 });
otpSchema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });

export type OtpVerification = InferSchemaType<typeof otpSchema>;
export const OtpModel = model('OtpVerification', otpSchema, 'otpVerifications');
