/**
 * Provider-neutral contract for the Instagram integration. Everything outside
 * src/integrations/instagram talks to this interface only, so the Meta client
 * can be swapped (mock in development, stub in tests) and other providers can
 * be added later without touching the marketplace code.
 */

export const INSTAGRAM_SCOPES = ['instagram_business_basic', 'instagram_business_manage_insights'] as const;

export interface ShortLivedToken {
  accessToken: string;
  /** Instagram app-scoped user id */
  igUserId: string;
  permissions: string[];
}

export interface LongLivedToken {
  accessToken: string;
  expiresInSeconds: number;
}

export interface InstagramProfile {
  igUserId: string;
  username: string;
  name?: string;
  /** BUSINESS or MEDIA_CREATOR for professional accounts */
  accountType?: string;
  profilePictureUrl?: string;
  biography?: string;
  website?: string;
  followersCount?: number;
  followsCount?: number;
  mediaCount?: number;
}

export interface InstagramMedia {
  id: string;
  caption?: string;
  mediaType?: string;
  mediaProductType?: string;
  permalink?: string;
  thumbnailUrl?: string;
  mediaUrl?: string;
  timestamp?: string;
  likeCount?: number;
  commentsCount?: number;
}

/** Metric name -> total value over the requested period. */
export type InstagramAccountInsights = Record<string, number>;

export interface InstagramClient {
  readonly provider: 'meta' | 'mock';
  /** accountHint is only used by the mock provider. */
  buildAuthorizeUrl(state: string, accountHint?: string): string;
  exchangeCode(code: string): Promise<ShortLivedToken>;
  exchangeForLongLived(shortLivedToken: string): Promise<LongLivedToken>;
  refreshLongLived(token: string): Promise<LongLivedToken>;
  getProfile(token: string): Promise<InstagramProfile>;
  getRecentMedia(token: string, limit: number): Promise<InstagramMedia[]>;
  getAccountInsights(token: string, igUserId: string, days: number): Promise<InstagramAccountInsights>;
}

export type InstagramErrorKind =
  /** Token invalid, expired or revoked (Graph error 190) — needs reconnect */
  | 'auth'
  /** A permission was not granted or was removed */
  | 'permission'
  | 'rate_limit'
  /** Bad request we sent, e.g. expired/used authorization code */
  | 'invalid_request'
  | 'unavailable';

export class InstagramApiError extends Error {
  constructor(
    readonly kind: InstagramErrorKind,
    message: string,
    readonly metaCode?: number,
  ) {
    super(message);
    this.name = 'InstagramApiError';
  }
}

export const PROFESSIONAL_ACCOUNT_TYPES = ['BUSINESS', 'MEDIA_CREATOR'];
