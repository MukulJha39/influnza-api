import {
  InstagramApiError,
  type InstagramClient,
  type InstagramMedia,
  type InstagramProfile,
  type LongLivedToken,
  type ShortLivedToken,
} from '../integrations/instagram';

interface FakeAccount {
  igUserId: string;
  username: string;
  accountType: string;
  followersCount: number;
  permissions: string[];
}

/**
 * Controllable stand-in for Meta. The authorization code selects the account:
 * code "acct-<igUserId>" gives a professional account, "personal-<id>" a
 * personal one. Set `failWith` to make the next profile/media calls fail.
 */
export class FakeInstagramClient implements InstagramClient {
  readonly provider = 'mock' as const;
  failWith: InstagramApiError | null = null;
  insightsError: InstagramApiError | null = null;
  refreshCalls = 0;
  exchangeError: InstagramApiError | null = null;
  permissions = ['instagram_business_basic', 'instagram_business_manage_insights'];

  private accountFor(token: string): FakeAccount {
    const [, kind, id] = token.split('.');
    return {
      igUserId: id,
      username: `creator_${id}`,
      accountType: kind === 'personal' ? 'PERSONAL' : 'MEDIA_CREATOR',
      followersCount: 10_000,
      permissions: this.permissions,
    };
  }

  buildAuthorizeUrl(state: string): string {
    return `https://www.instagram.com/oauth/authorize?client_id=test&state=${encodeURIComponent(state)}`;
  }

  async exchangeCode(code: string): Promise<ShortLivedToken> {
    if (this.exchangeError) throw this.exchangeError;
    const [kind, id] = code.split('-');
    return { accessToken: `short.${kind}.${id}`, igUserId: id, permissions: this.permissions };
  }

  async exchangeForLongLived(token: string): Promise<LongLivedToken> {
    return { accessToken: token.replace('short.', 'long.'), expiresInSeconds: 60 * 24 * 60 * 60 };
  }

  async refreshLongLived(token: string): Promise<LongLivedToken> {
    this.refreshCalls++;
    return { accessToken: `${token}.r${this.refreshCalls}`, expiresInSeconds: 60 * 24 * 60 * 60 };
  }

  async getProfile(token: string): Promise<InstagramProfile> {
    if (this.failWith) throw this.failWith;
    const a = this.accountFor(token);
    return {
      igUserId: a.igUserId,
      username: a.username,
      name: 'Test Creator',
      accountType: a.accountType,
      followersCount: a.followersCount,
      followsCount: 200,
      mediaCount: 50,
    };
  }

  async getRecentMedia(_token: string, limit: number): Promise<InstagramMedia[]> {
    if (this.failWith) throw this.failWith;
    // 4 posts: likes 100..400, comments 10 each → avg 250 + 10 = 260 / 10,000 = 2.6% = 260bp
    return Array.from({ length: Math.min(4, limit) }, (_, i) => ({
      id: `m${i}`,
      caption: `post ${i}`,
      mediaType: 'IMAGE',
      permalink: `https://www.instagram.com/p/m${i}/`,
      timestamp: new Date(Date.now() - i * 86_400_000).toISOString(),
      likeCount: (i + 1) * 100,
      commentsCount: 10,
    }));
  }

  async getAccountInsights(): Promise<Record<string, number>> {
    if (this.insightsError) throw this.insightsError;
    return { reach: 5000, views: 12000 };
  }
}

export { InstagramApiError };
