import crypto from 'node:crypto';
import type { CookieOptions, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { Types } from 'mongoose';
import env from '../../config/env';
import { AppError } from '../../utils/AppError';
import { hmac, randomToken } from '../../utils/crypto';
import { audit } from '../audit/audit.service';
import { UserModel, type Role, type UserDocument } from '../users/user.model';
import { RefreshTokenModel, type TokenAudience } from './refreshToken.model';

const ISSUER = 'influenzaa-api';
/** A rotated token presented again within this window is a benign race (e.g. two tabs). */
const ROTATION_GRACE_MS = 15_000;

export interface AccessTokenClaims {
  sub: string;
  role: Role;
  aud: TokenAudience;
}

export const REFRESH_COOKIE: Record<TokenAudience, { name: string; path: string }> = {
  web: { name: 'inf_rt', path: '/api/v1/auth' },
  admin: { name: 'inf_admin_rt', path: '/api/v1/admin/auth' },
};

function refreshTtlMs(audience: TokenAudience): number {
  return audience === 'admin'
    ? env.adminRefreshTokenTtlHours * 60 * 60 * 1000
    : env.refreshTokenTtlDays * 24 * 60 * 60 * 1000;
}

function cookieOptions(audience: TokenAudience): CookieOptions {
  return {
    httpOnly: true,
    secure: env.cookieSecure,
    sameSite: 'strict',
    path: REFRESH_COOKIE[audience].path,
    domain: env.cookieDomain,
  };
}

export function signAccessToken(userId: string, role: Role, audience: TokenAudience): string {
  return jwt.sign({ role }, env.jwtAccessSecret, {
    algorithm: 'HS256',
    subject: userId,
    audience,
    issuer: ISSUER,
    expiresIn: env.accessTokenTtlSeconds,
  });
}

export function verifyAccessToken(token: string): AccessTokenClaims {
  const payload = jwt.verify(token, env.jwtAccessSecret, {
    algorithms: ['HS256'],
    issuer: ISSUER,
  }) as jwt.JwtPayload;
  if (typeof payload.sub !== 'string' || typeof payload.role !== 'string' || typeof payload.aud !== 'string') {
    throw new Error('Malformed access token');
  }
  return { sub: payload.sub, role: payload.role as Role, aud: payload.aud as TokenAudience };
}

const hashRefresh = (raw: string) => hmac(env.jwtRefreshSecret, raw);

async function createRefreshToken(
  userId: Types.ObjectId,
  audience: TokenAudience,
  familyId: string,
  req: Request,
): Promise<{ raw: string; id: Types.ObjectId }> {
  const raw = randomToken();
  const doc = await RefreshTokenModel.create({
    userId,
    audience,
    familyId,
    tokenHash: hashRefresh(raw),
    expiresAt: new Date(Date.now() + refreshTtlMs(audience)),
    createdByIp: req.ip,
    userAgent: req.get('user-agent')?.slice(0, 300),
  });
  return { raw, id: doc._id };
}

export interface SessionResponse {
  accessToken: string;
  accessTokenExpiresIn: number;
}

/** Starts a new session: issues an access token and sets the refresh cookie. */
export async function startSession(
  user: UserDocument,
  audience: TokenAudience,
  req: Request,
  res: Response,
): Promise<SessionResponse> {
  const { raw } = await createRefreshToken(user._id, audience, crypto.randomUUID(), req);
  res.cookie(REFRESH_COOKIE[audience].name, raw, { ...cookieOptions(audience), maxAge: refreshTtlMs(audience) });
  return {
    accessToken: signAccessToken(String(user._id), user.role, audience),
    accessTokenExpiresIn: env.accessTokenTtlSeconds,
  };
}

export function clearRefreshCookie(audience: TokenAudience, res: Response): void {
  res.clearCookie(REFRESH_COOKIE[audience].name, cookieOptions(audience));
}

async function revokeFamily(familyId: string, reason: string): Promise<void> {
  await RefreshTokenModel.updateMany(
    { familyId, revokedAt: null },
    { $set: { revokedAt: new Date(), revokedReason: reason } },
  );
}

function roleAllowed(role: Role, audience: TokenAudience): boolean {
  return audience === 'admin' ? role === 'admin' : role === 'creator' || role === 'buyer';
}

/**
 * Exchanges a refresh token for a new access token, rotating the refresh
 * token. Presenting an already-rotated token outside the grace window is
 * treated as theft and revokes the whole session family.
 */
export async function rotateSession(
  audience: TokenAudience,
  req: Request,
  res: Response,
): Promise<SessionResponse & { user: UserDocument }> {
  const raw: unknown = req.cookies?.[REFRESH_COOKIE[audience].name];
  const fail = (code: string, message: string) => {
    clearRefreshCookie(audience, res);
    return new AppError(401, code, message);
  };
  if (typeof raw !== 'string' || raw.length < 20) throw fail('REFRESH_MISSING', 'Please sign in again');

  const token = await RefreshTokenModel.findOne({ tokenHash: hashRefresh(raw), audience });
  if (!token) throw fail('REFRESH_INVALID', 'Please sign in again');
  if (token.revokedAt) throw fail('REFRESH_REVOKED', 'Your session has ended. Please sign in again.');
  if (token.expiresAt.getTime() <= Date.now()) throw fail('REFRESH_EXPIRED', 'Your session has expired. Please sign in again.');

  const user = await UserModel.findById(token.userId);
  if (!user || user.status !== 'active' || !roleAllowed(user.role, audience)) {
    await revokeFamily(token.familyId, 'user_inactive');
    throw fail('ACCOUNT_INACTIVE', 'This account cannot sign in');
  }

  const issueAccess = (): SessionResponse => ({
    accessToken: signAccessToken(String(user._id), user.role, audience),
    accessTokenExpiresIn: env.accessTokenTtlSeconds,
  });

  if (token.replacedAt) {
    if (Date.now() - token.replacedAt.getTime() <= ROTATION_GRACE_MS) {
      // Concurrent refresh: the browser already holds the successor cookie.
      return { ...issueAccess(), user };
    }
    await revokeFamily(token.familyId, 'reuse_detected');
    await audit(
      { action: 'auth.refresh_reuse_detected', actorId: String(user._id), actorRole: user.role, outcome: 'failure', metadata: { audience } },
      req,
    );
    throw fail('REFRESH_REUSED', 'Your session has ended for security reasons. Please sign in again.');
  }

  const next = await createRefreshToken(user._id, audience, token.familyId, req);
  const claimed = await RefreshTokenModel.findOneAndUpdate(
    { _id: token._id, replacedAt: null, revokedAt: null },
    { $set: { replacedAt: new Date(), replacedBy: next.id } },
  );
  if (!claimed) {
    // Lost a race with another refresh of the same token; drop our successor.
    await RefreshTokenModel.deleteOne({ _id: next.id });
    return { ...issueAccess(), user };
  }

  res.cookie(REFRESH_COOKIE[audience].name, next.raw, { ...cookieOptions(audience), maxAge: refreshTtlMs(audience) });
  return { ...issueAccess(), user };
}

/** Revokes the session behind the presented refresh cookie, if any. */
export async function endSession(audience: TokenAudience, req: Request, res: Response): Promise<void> {
  const raw: unknown = req.cookies?.[REFRESH_COOKIE[audience].name];
  if (typeof raw === 'string' && raw.length >= 20) {
    const token = await RefreshTokenModel.findOne({ tokenHash: hashRefresh(raw), audience }).lean();
    if (token) await revokeFamily(token.familyId, 'logout');
  }
  clearRefreshCookie(audience, res);
}

/** Revokes every session a user has (used when an account is suspended). */
export async function revokeAllSessions(userId: Types.ObjectId | string, reason: string): Promise<void> {
  await RefreshTokenModel.updateMany({ userId, revokedAt: null }, { $set: { revokedAt: new Date(), revokedReason: reason } });
}
