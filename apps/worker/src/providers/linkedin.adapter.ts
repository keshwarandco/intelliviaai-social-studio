import {
  executeProviderRequest,
  requireNonEmptyExternalId,
  type FetchLike,
} from './http-client.js';

export interface LinkedInPublishInput {
  caption: string;
  credentials: {
    accessToken: string;
    authorUrn: string;
  };
}

export class LinkedInAdapter {
  private readonly baseUrl: string;
  private readonly apiVersion: string;
  private readonly fetchImpl?: FetchLike;

  constructor(options: { baseUrl?: string; apiVersion?: string; fetchImpl?: FetchLike } = {}) {
    this.baseUrl = options.baseUrl ?? 'https://api.linkedin.com/rest/posts';
    this.apiVersion = options.apiVersion ?? '202501';
    this.fetchImpl = options.fetchImpl;
  }

  /**
   * Publishes a text/commentary post via the LinkedIn REST Posts API.
   */
  async publish(input: LinkedInPublishInput): Promise<{ externalPostId: string }> {
    const token = input.credentials.accessToken?.trim();
    const author = input.credentials.authorUrn?.trim();
    if (!token || !author) {
      throw new Error('linkedin accessToken and authorUrn are required');
    }

    const res = await executeProviderRequest<{ id?: string }>({
      provider: 'linkedin',
      url: this.baseUrl,
      headers: {
        authorization: `Bearer ${token}`,
        'LinkedIn-Version': this.apiVersion,
        'X-Restli-Protocol-Version': '2.0.0',
      },
      body: {
        author,
        commentary: input.caption,
        visibility: 'PUBLIC',
        distribution: {
          feedDistribution: 'MAIN_FEED',
          targetEntities: [],
          thirdPartyDistributionChannels: [],
        },
        lifecycleState: 'PUBLISHED',
      },
      fetchImpl: this.fetchImpl,
    });

    const rawId = res.headers.get('x-restli-id') ?? res.data.id;
    return {
      externalPostId: requireNonEmptyExternalId('linkedin', rawId),
    };
  }
}
