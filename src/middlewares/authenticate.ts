import type { NextFunction, Request, Response } from 'express';
import { isValidObjectId } from 'mongoose';
import { forbidden, unauthorized } from '../utils/AppError';
import { verifyAccessToken } from '../modules/auth/token.service';
import type { TokenAudience } from '../modules/auth/refreshToken.model';
import { UserModel, type Role } from '../modules/users/user.model';

/**
 * Requires a valid Bearer access token and an active account. The account is
 * re-checked on every request so suspensions take effect immediately.
 */
export async function authenticate(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const header = req.get('authorization') ?? '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) throw unauthorized();

  let claims;
  try {
    claims = verifyAccessToken(token);
  } catch {
    throw unauthorized('Your session has expired', 'TOKEN_INVALID');
  }
  if (!isValidObjectId(claims.sub)) throw unauthorized('Your session has expired', 'TOKEN_INVALID');

  const user = await UserModel.findById(claims.sub).select('role status').lean();
  if (!user || user.status !== 'active') throw unauthorized('This account cannot sign in', 'ACCOUNT_INACTIVE');
  // A role change invalidates outstanding tokens
  if (user.role !== claims.role) throw unauthorized('Your session has expired', 'TOKEN_INVALID');

  req.auth = { userId: claims.sub, role: claims.role, audience: claims.aud };
  next();
}

/** Allows only the given roles. Use after authenticate. */
export function requireRole(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth) throw unauthorized();
    if (!roles.includes(req.auth.role)) throw forbidden();
    next();
  };
}

/** Allows only tokens issued to the given client (website vs admin portal). */
export function requireAudience(audience: TokenAudience) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth) throw unauthorized();
    if (req.auth.audience !== audience) throw forbidden();
    next();
  };
}

/** Admin endpoints: admin role and a token issued by the admin login. */
export const adminOnly = [authenticate, requireRole('admin'), requireAudience('admin')];
