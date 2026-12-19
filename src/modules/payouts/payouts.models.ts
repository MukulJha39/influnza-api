import { Schema, Types, model, type HydratedDocumentFromSchema } from 'mongoose';

/*
 * Creator payouts (manual). Creators save where they want to be paid; once an
 * order is completed its price is owed to the creator. An admin pays by bank
 * transfer or UPI outside Influenzaa and records it here with the reference
 * (UTR), which marks those orders as paid out.
 */

const toJSON = {
  versionKey: false as const,
  transform(_doc: unknown, ret: Record<string, unknown>) {
    ret.id = String(ret._id);
    delete ret._id;
    return ret;
  },
};

export const PAYOUT_METHODS = ['bank', 'upi'] as const;
export type PayoutMethod = (typeof PAYOUT_METHODS)[number];

const payoutAccountSchema = new Schema(
  {
    userId: { type: Types.ObjectId, ref: 'User', required: true },
    method: { type: String, enum: PAYOUT_METHODS, required: true },
    accountHolderName: { type: String, required: true, maxlength: 100 },
    bank: {
      /** AES-256-GCM (utils/encryption); never returned except to admins paying the creator */
      accountNumberEncrypted: { type: String },
      accountLast4: { type: String },
      ifsc: { type: String },
    },
    upiId: { type: String },
  },
  { timestamps: true, toJSON },
);
payoutAccountSchema.index({ userId: 1 }, { unique: true });

export type PayoutAccountDocument = HydratedDocumentFromSchema<typeof payoutAccountSchema>;
export const PayoutAccountModel = model('PayoutAccount', payoutAccountSchema, 'payoutAccounts');

const payoutSchema = new Schema(
  {
    creatorId: { type: Types.ObjectId, ref: 'User', required: true },
    orderIds: { type: [Types.ObjectId], ref: 'Order', required: true },
    amountPaise: { type: Number, required: true },
    method: { type: String, enum: PAYOUT_METHODS, required: true },
    /** Where it was sent, masked: "HDFC0001234 ••••1234" or the UPI id */
    destination: { type: String, required: true },
    /** Bank UTR or UPI transaction reference */
    reference: { type: String, required: true, maxlength: 100 },
    note: { type: String, maxlength: 500 },
    paidAt: { type: Date, required: true },
    paidBy: { type: Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true, toJSON },
);
payoutSchema.index({ creatorId: 1, paidAt: -1 });
payoutSchema.index({ paidAt: -1 });

export type PayoutDocument = HydratedDocumentFromSchema<typeof payoutSchema>;
export const PayoutModel = model('Payout', payoutSchema, 'payouts');
