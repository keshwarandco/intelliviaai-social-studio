import {
  executeProviderRequest,
  requireNonEmptyExternalId,
  type FetchLike,
} from './http-client.js';

export interface GbpPublishInput {
  caption: string;
  mediaUrls?: string[];
  credentials: {
    accessToken: string;
    locationName: string;
  };
}

export class GbpAdapter {
  private readonly baseUrl: string;
  private readonly fetchImpl?: FetchLike;

  constructor(options: { baseUrl?: string; fetchImpl?: FetchLike } = {}) {
    this.baseUrl = options.baseUrl ?? 'https://mybusiness.googleapis.com/v4';
    this.fetchImpl = options.fetchImpl;
  }

  /**
   * Publishes a Google Business Profile local post for the configured location.
   */
  async publish(input: GbpPublishInput): Promise<{ externalPostId: string }> {
    const token = input.credentials.accessToken?.trim();
    const locationName = input.credentials.locationName?.trim();
    if (!token || !locationName) {
      throw new Error('google_business accessToken and locationName are required');
    }

    const res = await executeProviderRequest<{ name?: string; id?: string }>({
      provider: 'google_business',
      url: `${this.baseUrl}/${locationName}/localPosts`,
      headers: { authorization: `Bearer ${token}` },
      body: {
        languageCode: 'en',
        summary: input.caption,
        topicType: 'STANDARD',
        ...(input.mediaUrls?.[0]
          ? { media: [{ mediaFormat: 'PHOTO', sourceUrl: input.mediaUrls[0] }] }
          : {}),
      },
      fetchImpl: this.fetchImpl,
    });

    return {
      externalPostId: requireNonEmptyExternalId('google_business', res.data.name ?? res.data.id),
    };
  }
}
