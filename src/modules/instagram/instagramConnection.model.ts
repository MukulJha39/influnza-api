import { Schema, Types, model, type HydratedDocument, type InferSchemaType } from 'mongoose';

export const CONNECTION_STATUSES = [
  /** Token valid, syncing normally */
  'active',
  /** Creator removed the app on Instagram, or Meta rejected the token */
  'revoked',
  /** Long-lived token expired without being refreshed */
  'expired',
  /** Creator disconnected in Influenzaa */
  'disconnected',
] as const;
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

const connectionSchema = new Schema(
  {
    /** One connection record per creator */
    userId: { type: Types.ObjectId, ref: 'User', required: true },
    provider: { type: String, enum: ['meta', 'mock'], required: true },
    status: { type: String, enum: CONNECTION_STATUSES, required: true },

    /** Instagram app-scoped user id. Unset on disconnect so the account can be linked elsewhere. */
    igUserId: { type: String },
    /** Last linked account, kept for history after disconnect */
    previousIgUserId: { type: String },
    username: { type: String },
    name: { type: String },
    accountType: { type: String },
    profilePictureUrl: { type: String },
    biography: { type: String, maxlength: 500 },
    website: { type: String },
    followersCount: { type: Number },
    followsCount: { type: Number },
    mediaCount: { type: Number },
    /** Average (likes + comments) / followers over recent posts, in basis points (1% = 100) */
    engagementRateBp: { type: Number },
    avgLikes: { type: Number },
    avgComments: { type: Number },

    /** AES-256-GCM encrypted long-lived token. Never selected by default. */
    accessTokenEnc: { type: String, select: false },
    tokenExpiresAt: { type: Date },
    tokenRefreshedAt: { type: Date },
    permissions: { type: [String], default: [] },

    connectedAt: { type: Date },
    lastSyncedAt: { type: Date },
    lastSyncRequestedAt: { type: Date },
    lastSyncError: { type: String },
    /** Insights were not granted or not available; profile data still syncs */
    insightsUnavailable: { type: Boolean, default: false },
    revokedAt: { type: Date },
    revokedReason: { type: String },
    disconnectedAt: { type: Date },
  },
  {
    timestamps: true,
    toJSON: {
      versionKey: false,
      transform(_doc, ret: Record<string, unknown>) {
        ret.id = String(ret._id);
        delete ret._id;
        delete ret.accessTokenEnc;
        return ret;
      },
    },
  },
);

connectionSchema.index({ userId: 1 }, { unique: true });
// One Instagram account can only be linked to one creator at a time
connectionSchema.index({ igUserId: 1 }, { unique: true, partialFilterExpression: { igUserId: { $type: 'string' } } });
connectionSchema.index({ status: 1, lastSyncedAt: 1 });
connectionSchema.index({ status: 1, tokenExpiresAt: 1 });

export type InstagramConnection = InferSchemaType<typeof connectionSchema>;
export type InstagramConnectionDocument = HydratedDocument<InstagramConnection>;
export const InstagramConnectionModel = model('InstagramConnection', connectionSchema, 'instagramConnections');
