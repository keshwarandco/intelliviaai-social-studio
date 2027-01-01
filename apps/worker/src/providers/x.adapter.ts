import {
  executeProviderRequest,
  requireNonEmptyExternalId,
  type FetchLike,
} from './http-client.js';

export interface XPublishInput {
  caption: string;
  credentials: {
    accessToken: string;
  };
}

export class XAdapter {
  private readonly baseUrl: string;
  private readonly fetchImpl?: FetchLike;

  constructor(options: { baseUrl?: string; fetchImpl?: FetchLike } = {}) {
    this.baseUrl = options.baseUrl ?? 'https://api.twitter.com/2/tweets';
    this.fetchImpl = options.fetchImpl;
  }

  /**
   * Publishes a post via X API v2 `/2/tweets`.
   */
  async publish(input: XPublishInput): Promise<{ externalPostId: string }> {
    const token = input.credentials.accessToken?.trim();
    if (!token) {
      throw new Error('x_twitter accessToken is required');
    }

    const res = await executeProviderRequest<{ data?: { id?: string } }>({
      provider: 'x_twitter',
      url: this.baseUrl,
      headers: { authorization: `Bearer ${token}` },
      body: { text: input.caption },
      fetchImpl: this.fetchImpl,
    });

    return {
      externalPostId: requireNonEmptyExternalId('x_twitter', res.data.data?.id),
    };
  }
}
