import crypto from 'node:crypto';
import env from '../../config/env';
import {
  INSTAGRAM_SCOPES,
  type InstagramClient,
  type InstagramMedia,
  type InstagramProfile,
  type LongLivedToken,
  type ShortLivedToken,
} from './types';

/**
 * Development stand-in for Meta, used when no Meta app is configured
 * (INSTAGRAM_PROVIDER=mock). The "authorize" URL goes straight back to our
 * callback with a fake code, so the whole connect flow can be exercised
 * locally. env.ts refuses this provider in production.
 *
 * The fake account is derived from the creator's user id, so each creator
 * gets a stable, distinct account.
 */
export class MockInstagramClient implements InstagramClient {
  readonly provider = 'mock' as const;

  buildAuthorizeUrl(state: string, accountHint?: string): string {
    // Same hint (the creator's user id) → same fake Instagram account on every reconnect
    const seed = accountHint ?? crypto.randomBytes(8).toString('hex');
    const params = new URLSearchParams({ code: `mock-${seed}`, state });
    return `${env.metaRedirectUri}?${params}`;
  }

  async exchangeCode(code: string): Promise<ShortLivedToken> {
    const seed = crypto.createHash('sha256').update(code).digest('hex');
    const igUserId = `1784${BigInt(`0x${seed.slice(0, 12)}`).toString().slice(0, 13)}`;
    return { accessToken: `mock-short.${igUserId}`, igUserId, permissions: [...INSTAGRAM_SCOPES] };
  }

  async exchangeForLongLived(shortLivedToken: string): Promise<LongLivedToken> {
    return { accessToken: shortLivedToken.replace('mock-short', 'mock-long'), expiresInSeconds: 60 * 24 * 60 * 60 };
  }

  async refreshLongLived(token: string): Promise<LongLivedToken> {
    return { accessToken: token, expiresInSeconds: 60 * 24 * 60 * 60 };
  }

  async getProfile(token: string): Promise<InstagramProfile> {
    const igUserId = token.split('.')[1] ?? '0';
    const n = Number(igUserId.slice(-4));
    return {
      igUserId,
      username: `demo.creator${igUserId.slice(-4)}`,
      name: 'Demo Creator',
      accountType: 'MEDIA_CREATOR',
      biography: 'Mock Instagram account for local development',
      followersCount: 8_000 + (n % 40) * 1_000,
      followsCount: 300 + (n % 200),
      mediaCount: 120 + (n % 80),
    };
  }

  async getRecentMedia(_token: string, limit: number): Promise<InstagramMedia[]> {
    const now = Date.now();
    return Array.from({ length: Math.min(limit, 12) }, (_, i) => ({
      id: `mock-media-${i}`,
      caption: `Sample post ${i + 1}`,
      mediaType: i % 3 === 0 ? 'VIDEO' : 'IMAGE',
      mediaProductType: i % 3 === 0 ? 'REELS' : 'FEED',
      permalink: `https://www.instagram.com/p/mock${i}/`,
      timestamp: new Date(now - i * 3 * 24 * 60 * 60 * 1000).toISOString(),
      likeCount: 400 + ((i * 137) % 600),
      commentsCount: 10 + ((i * 31) % 60),
    }));
  }

  async getAccountInsights(): Promise<Record<string, number>> {
    return { reach: 52_000, views: 140_000, accounts_engaged: 4_100, total_interactions: 9_800 };
  }
}
