import { Schema, Types, model } from 'mongoose';

/**
 * One row per "Connect Instagram" click. The raw state travels through
 * Instagram; only its hash is stored. A second value (the browser nonce) is
 * kept in an httpOnly cookie so the callback must come from the same browser
 * that started the flow.
 */
const oauthStateSchema = new Schema(
  {
    stateHash: { type: String, required: true },
    nonceHash: { type: String, required: true },
    userId: { type: Types.ObjectId, ref: 'User', required: true },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

oauthStateSchema.index({ stateHash: 1 }, { unique: true });
// Kept an hour past expiry for debugging, then removed
oauthStateSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 3600 });

export const OAuthStateModel = model('OAuthState', oauthStateSchema, 'oauthStates');
