import env from '../../config/env';
import {
  INSTAGRAM_SCOPES,
  InstagramApiError,
  type InstagramAccountInsights,
  type InstagramClient,
  type InstagramErrorKind,
  type InstagramMedia,
  type InstagramProfile,
  type LongLivedToken,
  type ShortLivedToken,
} from './types';

/**
 * Instagram API with Instagram Login (Business Login for Instagram).
 * https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login
 *
 * Tokens are only ever sent to Meta over HTTPS and never logged.
 */

const AUTHORIZE_URL = 'https://www.instagram.com/oauth/authorize';
const TOKEN_URL = 'https://api.instagram.com/oauth/access_token';
const GRAPH = 'https://graph.instagram.com';
const TIMEOUT_MS = 15_000;

interface MetaErrorBody {
  error?: { message?: string; type?: string; code?: number; error_subcode?: number };
  error_type?: string;
  error_message?: string;
  code?: number;
}

function classify(status: number, body: MetaErrorBody | null): InstagramApiError {
  const code = body?.error?.code ?? body?.code;
  const message = body?.error?.message ?? body?.error_message ?? `Instagram request failed (${status})`;
  let kind: InstagramErrorKind;
  if (code === 190 || status === 401) kind = 'auth';
  else if (code === 10 || (code !== undefined && code >= 200 && code < 300)) kind = 'permission';
  else if (code === 4 || code === 17 || code === 32 || code === 613 || status === 429) kind = 'rate_limit';
  else if (status === 400) kind = 'invalid_request';
  else kind = 'unavailable';
  return new InstagramApiError(kind, message, code);
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    throw new InstagramApiError('unavailable', `Could not reach Instagram: ${(error as Error).message}`);
  }
  const body = (await response.json().catch(() => null)) as (T & MetaErrorBody) | null;
  if (!response.ok || !body || (body as MetaErrorBody).error) throw classify(response.status, body);
  return body as T;
}

const n = (value: unknown) => (typeof value === 'number' ? value : undefined);
const s = (value: unknown) => (typeof value === 'string' && value ? value : undefined);

export class MetaInstagramClient implements InstagramClient {
  readonly provider = 'meta' as const;

  private graph(path: string, params: Record<string, string>): string {
    return `${GRAPH}/${env.metaGraphVersion}${path}?${new URLSearchParams(params)}`;
  }

  buildAuthorizeUrl(state: string): string {
    const params = new URLSearchParams({
      client_id: env.metaAppId,
      redirect_uri: env.metaRedirectUri,
      response_type: 'code',
      scope: INSTAGRAM_SCOPES.join(','),
      state,
    });
    return `${AUTHORIZE_URL}?${params}`;
  }

  async exchangeCode(code: string): Promise<ShortLivedToken> {
    const form = new URLSearchParams({
      client_id: env.metaAppId,
      client_secret: env.metaAppSecret,
      grant_type: 'authorization_code',
      redirect_uri: env.metaRedirectUri,
      code,
    });
    const body = await request<Record<string, unknown>>(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
    });
    // Meta has returned both a flat object and { data: [ ... ] } for this endpoint
    const item = (Array.isArray(body.data) ? body.data[0] : body) as Record<string, unknown>;
    const permissions = item.permissions;
    const accessToken = s(item.access_token);
    const igUserId = item.user_id !== undefined ? String(item.user_id) : undefined;
    if (!accessToken || !igUserId) throw new InstagramApiError('unavailable', 'Unexpected token response from Instagram');
    return {
      accessToken,
      igUserId,
      permissions: Array.isArray(permissions)
        ? permissions.map(String)
        : typeof permissions === 'string'
          ? permissions.split(',').map((p) => p.trim()).filter(Boolean)
          : [],
    };
  }

  async exchangeForLongLived(shortLivedToken: string): Promise<LongLivedToken> {
    const body = await request<{ access_token: string; expires_in: number }>(
      `${GRAPH}/access_token?${new URLSearchParams({
        grant_type: 'ig_exchange_token',
        client_secret: env.metaAppSecret,
        access_token: shortLivedToken,
      })}`,
    );
    return { accessToken: body.access_token, expiresInSeconds: body.expires_in };
  }

  async refreshLongLived(token: string): Promise<LongLivedToken> {
    const body = await request<{ access_token: string; expires_in: number }>(
      `${GRAPH}/refresh_access_token?${new URLSearchParams({ grant_type: 'ig_refresh_token', access_token: token })}`,
    );
    return { accessToken: body.access_token, expiresInSeconds: body.expires_in };
  }

  async getProfile(token: string): Promise<InstagramProfile> {
    const body = await request<Record<string, unknown>>(
      this.graph('/me', {
        fields:
          'user_id,username,name,account_type,profile_picture_url,biography,website,followers_count,follows_count,media_count',
        access_token: token,
      }),
    );
    return {
      igUserId: String(body.user_id ?? body.id),
      username: String(body.username ?? ''),
      name: s(body.name),
      accountType: s(body.account_type),
      profilePictureUrl: s(body.profile_picture_url),
      biography: s(body.biography),
      website: s(body.website),
      followersCount: n(body.followers_count),
      followsCount: n(body.follows_count),
      mediaCount: n(body.media_count),
    };
  }

  async getRecentMedia(token: string, limit: number): Promise<InstagramMedia[]> {
    const body = await request<{ data?: Array<Record<string, unknown>> }>(
      this.graph('/me/media', {
        fields:
          'id,caption,media_type,media_product_type,permalink,thumbnail_url,media_url,timestamp,like_count,comments_count',
        limit: String(limit),
        access_token: token,
      }),
    );
    return (body.data ?? []).map((m) => ({
      id: String(m.id),
      caption: s(m.caption),
      mediaType: s(m.media_type),
      mediaProductType: s(m.media_product_type),
      permalink: s(m.permalink),
      thumbnailUrl: s(m.thumbnail_url),
      mediaUrl: s(m.media_url),
      timestamp: s(m.timestamp),
      likeCount: n(m.like_count),
      commentsCount: n(m.comments_count),
    }));
  }

  async getAccountInsights(token: string, igUserId: string, days: number): Promise<InstagramAccountInsights> {
    const until = Math.floor(Date.now() / 1000);
    const since = until - days * 24 * 60 * 60;
    const body = await request<{ data?: Array<{ name: string; total_value?: { value?: number } }> }>(
      this.graph(`/${igUserId}/insights`, {
        metric: 'reach,views,accounts_engaged,total_interactions',
        period: 'day',
        metric_type: 'total_value',
        since: String(since),
        until: String(until),
        access_token: token,
      }),
    );
    // Missing metrics come back absent (not 0), so only record what Meta returned
    const result: InstagramAccountInsights = {};
    for (const metric of body.data ?? []) {
      const value = metric.total_value?.value;
      if (typeof value === 'number') result[metric.name] = value;
    }
    return result;
  }
}
