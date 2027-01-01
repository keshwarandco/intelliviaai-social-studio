import { executeProviderRequest, type FetchLike } from './http-client.js';

const ALLOWED_PAID_TIERS = new Set(['basic', 'pro', 'enterprise']);

export class XAnalyticsGateError extends Error {
  public readonly code = 'X_BASIC_TIER_REQUIRED';
  public readonly statusCode = 403;

  constructor(message = 'X post analytics requires X Basic+ API tier or BYO X credentials') {
    super(message);
    this.name = 'XAnalyticsGateError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface XAnalyticsRequest {
  tweetId: string;
  authMode: 'platform_managed' | 'oauth_managed' | 'byo_app_credentials' | 'system_user_token';
  metadata?: Record<string, string>;
  credentials: { accessToken: string };
}

export interface XAnalyticsMetrics {
  tweetId: string;
  impressions: number;
  likes: number;
  retweets: number;
  replies: number;
}

/**
 * Gated X/Twitter analytics reader: fails closed with X_BASIC_TIER_REQUIRED
 * unless `authMode === 'byo_app_credentials'` or `metadata.xApiTier` is Basic+.
 */
export class XAnalyticsAdapter {
  private readonly fetchImpl?: FetchLike;
  private readonly baseUrl: string;

  constructor(options: { fetchImpl?: FetchLike; baseUrl?: string } = {}) {
    this.fetchImpl = options.fetchImpl;
    this.baseUrl = (options.baseUrl ?? 'https://api.x.com/2').replace(/\/+$/, '');
  }

  async fetchTweetMetrics(input: XAnalyticsRequest): Promise<XAnalyticsMetrics> {
    const tier = input.metadata?.xApiTier?.trim().toLowerCase() ?? 'free';
    const isByok = input.authMode === 'byo_app_credentials';
    if (!isByok && !ALLOWED_PAID_TIERS.has(tier)) {
      throw new XAnalyticsGateError();
    }
    const token = input.credentials.accessToken?.trim();
    const tweetId = input.tweetId.trim();
    if (!token || !tweetId) {
      throw new Error('X analytics requires accessToken and tweetId');
    }

    const res = await executeProviderRequest<{
      data?: {
        id?: string;
        public_metrics?: {
          impression_count?: number;
          like_count?: number;
          retweet_count?: number;
          reply_count?: number;
        };
      };
    }>({
      provider: 'x_analytics',
      method: 'GET',
      url: `${this.baseUrl}/tweets/${encodeURIComponent(tweetId)}?tweet.fields=public_metrics`,
      headers: { Authorization: `Bearer ${token}` },
      fetchImpl: this.fetchImpl,
    });

    const m = res.data.data?.public_metrics;
    return {
      tweetId: res.data.data?.id ?? tweetId,
      impressions: Number(m?.impression_count ?? 0),
      likes: Number(m?.like_count ?? 0),
      retweets: Number(m?.retweet_count ?? 0),
      replies: Number(m?.reply_count ?? 0),
    };
  }
}
