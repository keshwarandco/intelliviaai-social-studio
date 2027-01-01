import {
  executeProviderRequest,
  requireNonEmptyExternalId,
  type FetchLike,
} from './http-client.js';

export interface PinterestPublishInput {
  title?: string;
  caption: string;
  mediaUrls?: string[];
  credentials: {
    accessToken: string;
    boardId?: string;
  };
}

export class PinterestAdapter {
  private readonly baseUrl: string;
  private readonly fetchImpl?: FetchLike;

  constructor(options: { baseUrl?: string; fetchImpl?: FetchLike } = {}) {
    this.baseUrl = options.baseUrl ?? 'https://api.pinterest.com/v5/pins';
    this.fetchImpl = options.fetchImpl;
  }

  /**
   * Publishes a Pin resource to Pinterest API v5.
   */
  async publish(input: PinterestPublishInput): Promise<{ externalPostId: string }> {
    const token = input.credentials.accessToken?.trim();
    if (!token) {
      throw new Error('pinterest accessToken is required');
    }

    const mediaUrl = input.mediaUrls?.[0]?.trim();
    if (!mediaUrl) {
      throw new Error('pinterest mediaUrl is required');
    }

    const boardId = input.credentials.boardId?.trim();
    const res = await executeProviderRequest<{ id?: string }>({
      provider: 'pinterest',
      url: this.baseUrl,
      headers: { authorization: `Bearer ${token}` },
      body: {
        ...(boardId ? { board_id: boardId } : {}),
        title: (input.title || input.caption).slice(0, 100),
        description: input.caption.slice(0, 800),
        media_source: {
          source_type: 'image_url',
          url: mediaUrl,
        },
      },
      fetchImpl: this.fetchImpl,
    });

    return {
      externalPostId: requireNonEmptyExternalId('pinterest', res.data.id),
    };
  }
}
