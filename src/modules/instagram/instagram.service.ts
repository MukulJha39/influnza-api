import crypto from 'node:crypto';
import type { CookieOptions, Request, Response } from 'express';
import { Types } from 'mongoose';
import env from '../../config/env';
import {
  INSTAGRAM_SCOPES,
  InstagramApiError,
  PROFESSIONAL_ACCOUNT_TYPES,
  getInstagramClient,
  type InstagramMedia,
} from '../../integrations/instagram';
import { AppError } from '../../utils/AppError';
import { hmac, randomToken, safeEqualHex } from '../../utils/crypto';
import { decrypt, encrypt } from '../../utils/encryption';
import { audit } from '../audit/audit.service';
import { getOrCreateCreatorProfile } from '../creators/creatorProfile.model';
import { UserModel } from '../users/user.model';
import {
  InstagramConnectionModel,
  type InstagramConnectionDocument,
} from './instagramConnection.model';
import {
  DataDeletionRequestModel,
  InstagramInsightModel,
  InstagramMediaSnapshotModel,
} from './instagramSnapshots.model';
import { OAuthStateModel } from './oauthState.model';

const STATE_TTL_MS = 10 * 60 * 1000;
const NONCE_COOKIE = 'inf_ig_nonce';
const CALLBACK_COOKIE_PATH = '/api/v1/instagram/callback';
const MEDIA_LIMIT = 25;
const ENGAGEMENT_SAMPLE = 12;
const INSIGHTS_DAYS = 28;
const MANUAL_SYNC_COOLDOWN_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const stateHash = (raw: string) => hmac(env.jwtRefreshSecret, `ig-state:${raw}`);
const nonceHash = (raw: string) => hmac(env.jwtRefreshSecret, `ig-nonce:${raw}`);

function nonceCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    secure: env.cookieSecure,
    // Lax: the cookie must be sent on the top-level redirect back from instagram.com
    sameSite: 'lax',
    path: CALLBACK_COOKIE_PATH,
    domain: env.cookieDomain,
  };
}

// ---------------------------------------------------------------------------
// Connect + callback
// ---------------------------------------------------------------------------

/** Step 1: create a single-use state and return Instagram's authorize URL. */
export async function startConnect(userId: string, res: Response): Promise<{ authorizeUrl: string }> {
  const state = randomToken(32);
  const nonce = randomToken(32);
  await OAuthStateModel.create({
    stateHash: stateHash(state),
    nonceHash: nonceHash(nonce),
    userId,
    expiresAt: new Date(Date.now() + STATE_TTL_MS),
  });
  res.cookie(NONCE_COOKIE, nonce, { ...nonceCookieOptions(), maxAge: STATE_TTL_MS });
  return { authorizeUrl: getInstagramClient().buildAuthorizeUrl(state, userId) };
}

export type CallbackFailure =
  | 'invalid_state'
  | 'expired_state'
  | 'access_denied'
  | 'not_creator'
  | 'not_professional'
  | 'account_in_use'
  | 'code_exchange_failed'
  | 'instagram_unavailable';

function websiteRedirect(result: { ok: true } | { ok: false; reason: CallbackFailure }): string {
  const params = result.ok ? 'result=connected' : `result=error&reason=${result.reason}`;
  return `${env.websiteUrl}/dashboard/instagram?${params}`;
}

/**
 * Step 2: Instagram redirects the browser here. Always resolves to a website
 * URL to redirect to; never throws to the browser.
 */
export async function handleCallback(req: Request, res: Response): Promise<string> {
  const query = req.query as Record<string, unknown>;
  const rawState = typeof query.state === 'string' ? query.state : '';
  const rawNonce: unknown = req.cookies?.[NONCE_COOKIE];
  res.clearCookie(NONCE_COOKIE, nonceCookieOptions());

  const fail = async (reason: CallbackFailure, userId?: Types.ObjectId, detail?: string) => {
    await audit(
      {
        action: 'instagram.connect',
        outcome: 'failure',
        actorId: userId ? String(userId) : undefined,
        actorRole: userId ? 'creator' : undefined,
        metadata: { reason, ...(detail ? { detail: detail.slice(0, 300) } : {}) },
      },
      req,
    );
    return websiteRedirect({ ok: false, reason });
  };

  if (!rawState || rawState.length > 200) return fail('invalid_state');

  // Single use: claim the state atomically
  const now = new Date();
  const state = await OAuthStateModel.findOneAndUpdate(
    { stateHash: stateHash(rawState), usedAt: null },
    { $set: { usedAt: now } },
  ).lean();
  if (!state) return fail('invalid_state');
  if (state.expiresAt.getTime() <= now.getTime()) return fail('expired_state', state.userId);
  if (typeof rawNonce !== 'string' || !safeEqualHex(state.nonceHash, nonceHash(rawNonce))) {
    return fail('invalid_state', state.userId, 'browser nonce mismatch');
  }

  if (typeof query.error === 'string') {
    return fail('access_denied', state.userId, String(query.error_reason ?? query.error));
  }
  const code = typeof query.code === 'string' ? query.code.replace(/#_$/, '') : '';
  if (!code) return fail('invalid_state', state.userId, 'missing code');

  const user = await UserModel.findById(state.userId);
  if (!user || user.role !== 'creator' || user.status !== 'active') return fail('not_creator', state.userId);

  const client = getInstagramClient();
  try {
    const short = await client.exchangeCode(code);
    const long = await client.exchangeForLongLived(short.accessToken);
    const profile = await client.getProfile(long.accessToken);
    const igUserId = profile.igUserId || short.igUserId;

    if (profile.accountType && !PROFESSIONAL_ACCOUNT_TYPES.includes(profile.accountType)) {
      return fail('not_professional', user._id, profile.accountType);
    }

    const holder = await InstagramConnectionModel.findOne({ igUserId, userId: { $ne: user._id } }).lean();
    if (holder) return fail('account_in_use', user._id);

    let connection: InstagramConnectionDocument;
    try {
      connection = (await InstagramConnectionModel.findOneAndUpdate(
        { userId: user._id },
        {
          $set: {
            provider: client.provider,
            status: 'active',
            igUserId,
            username: profile.username,
            name: profile.name,
            accountType: profile.accountType,
            profilePictureUrl: profile.profilePictureUrl,
            biography: profile.biography?.slice(0, 500),
            website: profile.website,
            followersCount: profile.followersCount,
            followsCount: profile.followsCount,
            mediaCount: profile.mediaCount,
            accessTokenEnc: encrypt(long.accessToken),
            tokenExpiresAt: new Date(Date.now() + long.expiresInSeconds * 1000),
            tokenRefreshedAt: new Date(),
            permissions: short.permissions.length ? short.permissions : [...INSTAGRAM_SCOPES],
            connectedAt: new Date(),
            insightsUnavailable: false,
          },
          $unset: { revokedAt: 1, revokedReason: 1, disconnectedAt: 1, lastSyncError: 1 },
        },
        { upsert: true, returnDocument: 'after' },
      )) as InstagramConnectionDocument;
    } catch (error) {
      if ((error as { code?: number }).code === 11000) return fail('account_in_use', user._id);
      throw error;
    }

    await markVerificationPending(user._id, igUserId, 'instagram_oauth');

    // First sync inline so the creator sees their stats straight away.
    // Profile data is already saved, so a failure here is not fatal.
    try {
      await syncConnection(connection._id, { tokenOverride: long.accessToken });
    } catch (error) {
      console.warn('[instagram] initial sync failed', (error as Error).message);
    }

    await audit(
      {
        action: 'instagram.connect',
        actorId: String(user._id),
        actorRole: 'creator',
        targetType: 'instagramConnection',
        targetId: String(connection._id),
        metadata: { igUserId, username: profile.username, provider: client.provider },
      },
      req,
    );
    return websiteRedirect({ ok: true });
  } catch (error) {
    if (error instanceof InstagramApiError) {
      return fail(
        error.kind === 'invalid_request' || error.kind === 'auth' ? 'code_exchange_failed' : 'instagram_unavailable',
        user._id,
        error.message,
      );
    }
    console.error('[instagram] callback failed', error);
    return fail('instagram_unavailable', user._id);
  }
}

/**
 * A new or different Instagram account needs review. Reconnecting the same
 * account keeps an existing approval.
 */
async function markVerificationPending(
  userId: Types.ObjectId,
  igUserId: string | undefined,
  method: 'instagram_oauth' | 'manual',
): Promise<void> {
  const profile = await getOrCreateCreatorProfile(userId);
  const v = profile.verification!;
  if (v.status === 'approved' && method === 'instagram_oauth' && v.igUserId === igUserId) return;
  const previous = v.status;
  profile.set('verification', {
    status: 'pending',
    method,
    submittedAt: new Date(),
    igUserId,
  });
  await profile.save();
  if (previous === 'approved') {
    await audit({
      action: 'creator.verification.reset',
      targetType: 'creator',
      targetId: String(userId),
      metadata: { reason: 'instagram_account_changed', previousIgUserId: v.igUserId, igUserId },
    });
  }
}

// ---------------------------------------------------------------------------
// Sync + token lifecycle
// ---------------------------------------------------------------------------

function engagementStats(media: InstagramMedia[], followers?: number) {
  const sample = media.filter((m) => typeof m.likeCount === 'number').slice(0, ENGAGEMENT_SAMPLE);
  if (!sample.length) return {};
  const avgLikes = Math.round(sample.reduce((sum, m) => sum + (m.likeCount ?? 0), 0) / sample.length);
  const avgComments = Math.round(sample.reduce((sum, m) => sum + (m.commentsCount ?? 0), 0) / sample.length);
  const engagementRateBp = followers ? Math.round(((avgLikes + avgComments) / followers) * 10_000) : undefined;
  return { avgLikes, avgComments, engagementRateBp };
}

async function markRevoked(connection: InstagramConnectionDocument, reason: string): Promise<void> {
  connection.set({
    status: 'revoked',
    revokedAt: new Date(),
    revokedReason: reason,
    accessTokenEnc: undefined,
    lastSyncError: undefined,
  });
  await connection.save();
  await audit({
    action: 'instagram.revoked',
    targetType: 'instagramConnection',
    targetId: String(connection._id),
    metadata: { reason, userId: String(connection.userId), igUserId: connection.igUserId },
  });
}

/** Refreshes the long-lived token when it is close to expiry (and at least a day old). */
async function refreshTokenIfDue(connection: InstagramConnectionDocument, token: string): Promise<string> {
  const expiresAt = connection.tokenExpiresAt?.getTime() ?? 0;
  const refreshedAt = connection.tokenRefreshedAt?.getTime() ?? 0;
  const dueSoon = expiresAt - Date.now() < env.instagramRefreshWindowDays * DAY_MS;
  if (!dueSoon || Date.now() - refreshedAt < DAY_MS) return token;

  const next = await getInstagramClient().refreshLongLived(token);
  connection.set({
    accessTokenEnc: encrypt(next.accessToken),
    tokenExpiresAt: new Date(Date.now() + next.expiresInSeconds * 1000),
    tokenRefreshedAt: new Date(),
  });
  await connection.save();
  return next.accessToken;
}

export interface SyncResult {
  status: 'synced' | 'skipped' | 'revoked' | 'expired';
}

/**
 * Pulls the permitted profile, recent media and (if granted) account insights.
 * Throws on temporary failures so BullMQ can retry; flags the connection on
 * revoked or expired tokens.
 */
export async function syncConnection(
  connectionId: Types.ObjectId | string,
  options: { tokenOverride?: string } = {},
): Promise<SyncResult> {
  const connection = await InstagramConnectionModel.findById(connectionId).select('+accessTokenEnc');
  if (!connection || connection.status !== 'active' || !connection.igUserId) return { status: 'skipped' };

  if (connection.tokenExpiresAt && connection.tokenExpiresAt.getTime() <= Date.now()) {
    connection.set({ status: 'expired', accessTokenEnc: undefined });
    await connection.save();
    await audit({
      action: 'instagram.expired',
      targetType: 'instagramConnection',
      targetId: String(connection._id),
      metadata: { userId: String(connection.userId) },
    });
    return { status: 'expired' };
  }

  if (!connection.accessTokenEnc && !options.tokenOverride) {
    await markRevoked(connection, 'token_missing');
    return { status: 'revoked' };
  }

  const client = getInstagramClient();
  try {
    let token = options.tokenOverride ?? decrypt(connection.accessTokenEnc!);
    token = await refreshTokenIfDue(connection, token);

    const profile = await client.getProfile(token);
    if (profile.igUserId && profile.igUserId !== connection.igUserId) {
      // Should never happen; refuse to mix data from two accounts
      await markRevoked(connection, 'account_mismatch');
      return { status: 'revoked' };
    }
    const media = await client.getRecentMedia(token, MEDIA_LIMIT);
    const stats = engagementStats(media, profile.followersCount);

    let insights: Record<string, number> | undefined;
    let insightsUnavailable = false;
    if (connection.permissions.includes('instagram_business_manage_insights')) {
      try {
        insights = await client.getAccountInsights(token, connection.igUserId, INSIGHTS_DAYS);
      } catch (error) {
        if (error instanceof InstagramApiError && error.kind === 'permission') insightsUnavailable = true;
        else if (error instanceof InstagramApiError && error.kind === 'auth') throw error;
        else console.warn('[instagram] insights unavailable', (error as Error).message);
      }
    } else {
      insightsUnavailable = true;
    }

    const now = new Date();
    connection.set({
      username: profile.username || connection.username,
      name: profile.name,
      accountType: profile.accountType,
      profilePictureUrl: profile.profilePictureUrl,
      biography: profile.biography?.slice(0, 500),
      website: profile.website,
      followersCount: profile.followersCount,
      followsCount: profile.followsCount,
      mediaCount: profile.mediaCount,
      ...stats,
      insightsUnavailable,
      lastSyncedAt: now,
      lastSyncError: undefined,
    });
    await connection.save();

    const base = { userId: connection.userId, connectionId: connection._id, igUserId: connection.igUserId };
    if (media.length) {
      await InstagramMediaSnapshotModel.bulkWrite(
        media.map((m) => ({
          updateOne: {
            filter: { igUserId: connection.igUserId!, igMediaId: m.id },
            update: {
              $set: {
                ...base,
                caption: m.caption?.slice(0, 2200),
                mediaType: m.mediaType,
                mediaProductType: m.mediaProductType,
                permalink: m.permalink,
                thumbnailUrl: m.thumbnailUrl,
                mediaUrl: m.mediaUrl,
                postedAt: m.timestamp ? new Date(m.timestamp) : undefined,
                likeCount: m.likeCount,
                commentsCount: m.commentsCount,
                fetchedAt: now,
              },
            },
            upsert: true,
          },
        })),
      );
    }
    // Keep only the most recent posts we just fetched
    await InstagramMediaSnapshotModel.deleteMany({
      igUserId: connection.igUserId,
      igMediaId: { $nin: media.map((m) => m.id) },
    });

    await InstagramInsightModel.create({
      ...base,
      capturedAt: now,
      followersCount: profile.followersCount,
      followsCount: profile.followsCount,
      mediaCount: profile.mediaCount,
      ...stats,
      insights,
      insightsPeriodDays: insights ? INSIGHTS_DAYS : undefined,
    });
    return { status: 'synced' };
  } catch (error) {
    if (error instanceof InstagramApiError && error.kind === 'auth') {
      await markRevoked(connection, 'token_rejected');
      return { status: 'revoked' };
    }
    connection.set({ lastSyncError: (error as Error).message.slice(0, 300) });
    await connection.save();
    throw error;
  }
}

/** Marks lapsed tokens expired and returns ids of active connections that need a sync. */
export async function findConnectionsDueForSync(limit = 500): Promise<string[]> {
  const now = Date.now();
  const expired = await InstagramConnectionModel.find({ status: 'active', tokenExpiresAt: { $lte: new Date(now) } })
    .select('_id')
    .lean();
  for (const c of expired) await syncConnection(c._id); // marks it expired

  const due = await InstagramConnectionModel.find({
    status: 'active',
    $or: [
      { lastSyncedAt: null },
      { lastSyncedAt: { $lte: new Date(now - env.instagramSyncIntervalHours * 60 * 60 * 1000) } },
      { tokenExpiresAt: { $lte: new Date(now + env.instagramRefreshWindowDays * DAY_MS) } },
    ],
  })
    .select('_id')
    .limit(limit)
    .lean();
  return due.map((c) => String(c._id));
}

// ---------------------------------------------------------------------------
// Creator-facing status, manual sync, disconnect
// ---------------------------------------------------------------------------

export async function getStatus(userId: string) {
  const [connection, profile] = await Promise.all([
    InstagramConnectionModel.findOne({ userId }),
    getOrCreateCreatorProfile(userId),
  ]);
  const media =
    connection?.status === 'active' && connection.igUserId
      ? await InstagramMediaSnapshotModel.find({ igUserId: connection.igUserId })
          .sort({ postedAt: -1 })
          .limit(12)
          .select('-_id igMediaId caption mediaType mediaProductType permalink thumbnailUrl mediaUrl postedAt likeCount commentsCount')
          .lean()
      : [];
  const latestInsight =
    connection?.status === 'active'
      ? await InstagramInsightModel.findOne({ userId }).sort({ capturedAt: -1 }).select('-_id insights insightsPeriodDays capturedAt').lean()
      : null;

  return {
    provider: getInstagramClient().provider,
    connection: connection?.status === 'disconnected' ? null : (connection?.toJSON() ?? null),
    verification: profile.verification,
    manualVerification: profile.manualVerification,
    recentMedia: media,
    // lean() returns the insights Map as a plain object
    insights: latestInsight,
  };
}

export type SyncDispatcher = (connectionId: string) => Promise<boolean>;

/** Default: run inline. The API replaces this with the BullMQ dispatcher at startup. */
let dispatchSync: SyncDispatcher = async () => false;
export function setSyncDispatcher(dispatcher: SyncDispatcher): void {
  dispatchSync = dispatcher;
}

/** Creator-triggered refresh, throttled to once every 5 minutes. */
export async function requestSync(userId: string): Promise<{ queued: boolean }> {
  const connection = await InstagramConnectionModel.findOne({ userId });
  if (!connection || connection.status !== 'active') {
    throw new AppError(409, 'INSTAGRAM_NOT_CONNECTED', 'Connect your Instagram account first');
  }
  const last = connection.lastSyncRequestedAt?.getTime() ?? 0;
  if (Date.now() - last < MANUAL_SYNC_COOLDOWN_MS) {
    const retryAfterSeconds = Math.ceil((MANUAL_SYNC_COOLDOWN_MS - (Date.now() - last)) / 1000);
    throw new AppError(429, 'SYNC_TOO_SOON', `You can refresh again in ${Math.ceil(retryAfterSeconds / 60)} min`, {
      retryAfterSeconds,
    });
  }
  connection.lastSyncRequestedAt = new Date();
  await connection.save();

  if (await dispatchSync(String(connection._id)).catch(() => false)) return { queued: true };
  // No queue available: sync now
  try {
    await syncConnection(connection._id);
  } catch (error) {
    throw new AppError(502, 'INSTAGRAM_UNAVAILABLE', 'Instagram is not responding. Please try again later.', {
      detail: (error as Error).message,
    });
  }
  return { queued: false };
}

/** Removes the token and unlinks the account. Recent media copies are deleted. */
export async function disconnect(userId: string, req: Request): Promise<void> {
  const connection = await InstagramConnectionModel.findOne({ userId });
  if (!connection || connection.status === 'disconnected') {
    throw new AppError(409, 'INSTAGRAM_NOT_CONNECTED', 'No Instagram account is connected');
  }
  const igUserId = connection.igUserId;
  connection.set({
    status: 'disconnected',
    disconnectedAt: new Date(),
    previousIgUserId: igUserId,
    igUserId: undefined,
    accessTokenEnc: undefined,
    tokenExpiresAt: undefined,
    lastSyncError: undefined,
  });
  await connection.save();
  if (igUserId) await InstagramMediaSnapshotModel.deleteMany({ igUserId });

  await audit(
    {
      action: 'instagram.disconnect',
      actorId: userId,
      actorRole: 'creator',
      targetType: 'instagramConnection',
      targetId: String(connection._id),
      metadata: { igUserId },
    },
    req,
  );
}

// ---------------------------------------------------------------------------
// Meta callbacks (deauthorize, data deletion)
// ---------------------------------------------------------------------------

/** The creator removed Influenzaa from their Instagram settings. */
export async function handleDeauthorize(igUserId: string): Promise<void> {
  const connection = await InstagramConnectionModel.findOne({ igUserId });
  if (connection && connection.status === 'active') await markRevoked(connection, 'deauthorized');
}

/** Meta data-deletion request: remove everything fetched from Instagram for this account. */
export async function handleDataDeletion(igUserId: string): Promise<{ url: string; confirmation_code: string }> {
  const connections = await InstagramConnectionModel.find({ $or: [{ igUserId }, { previousIgUserId: igUserId }] });
  const [media, insights] = await Promise.all([
    InstagramMediaSnapshotModel.deleteMany({ igUserId }),
    InstagramInsightModel.deleteMany({ igUserId }),
  ]);
  for (const connection of connections) {
    connection.set({
      status: connection.status === 'disconnected' ? 'disconnected' : 'revoked',
      revokedAt: connection.revokedAt ?? new Date(),
      revokedReason: connection.status === 'disconnected' ? connection.revokedReason : 'data_deletion_request',
      accessTokenEnc: undefined,
      igUserId: undefined,
      previousIgUserId: igUserId,
      username: undefined,
      name: undefined,
      profilePictureUrl: undefined,
      biography: undefined,
      website: undefined,
    });
    await connection.save();
  }

  const confirmationCode = crypto.randomBytes(8).toString('hex');
  const hadData = connections.length > 0 || media.deletedCount > 0 || insights.deletedCount > 0;
  await DataDeletionRequestModel.create({
    confirmationCode,
    igUserId,
    status: hadData ? 'completed' : 'no_data',
    completedAt: new Date(),
  });
  await audit({ action: 'instagram.data_deletion', targetType: 'instagramAccount', targetId: igUserId, metadata: { confirmationCode } });
  return { url: `${env.apiBaseUrl}/instagram/data-deletion/${confirmationCode}`, confirmation_code: confirmationCode };
}

export async function getDataDeletionStatus(code: string) {
  const record = await DataDeletionRequestModel.findOne({ confirmationCode: code }).select('-_id confirmationCode status completedAt').lean();
  if (!record) throw new AppError(404, 'NOT_FOUND', 'Unknown confirmation code');
  return record;
}

export const NONCE_COOKIE_NAME = NONCE_COOKIE;
