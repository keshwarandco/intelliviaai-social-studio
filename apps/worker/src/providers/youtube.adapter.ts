import {
  executeProviderRequest,
  requireNonEmptyExternalId,
  type FetchLike,
} from './http-client.js';

export interface YouTubePublishInput {
  title?: string;
  caption: string;
  mediaUrls?: string[];
  credentials: {
    accessToken: string;
  };
}

export class YouTubeAdapter {
  private readonly baseUrl: string;
  private readonly fetchImpl?: FetchLike;

  constructor(options: { baseUrl?: string; fetchImpl?: FetchLike } = {}) {
    this.baseUrl =
      options.baseUrl ?? 'https://www.googleapis.com/youtube/v3/videos?part=snippet,status';
    this.fetchImpl = options.fetchImpl;
  }

  /**
   * Publishes a video resource metadata/upload call to YouTube Data API v3.
   */
  async publish(input: YouTubePublishInput): Promise<{ externalPostId: string }> {
    const token = input.credentials.accessToken?.trim();
    if (!token) {
      throw new Error('youtube accessToken is required');
    }

    const res = await executeProviderRequest<{ id?: string }>({
      provider: 'youtube',
      url: this.baseUrl,
      headers: { authorization: `Bearer ${token}` },
      body: {
        snippet: {
          title: (input.title || input.caption).slice(0, 100),
          description: input.caption,
        },
        status: {
          privacyStatus: 'public',
        },
      },
      fetchImpl: this.fetchImpl,
    });

    return {
      externalPostId: requireNonEmptyExternalId('youtube', res.data.id),
    };
  }
}
