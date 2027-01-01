import {
  executeProviderRequest,
  requireNonEmptyExternalId,
  type FetchLike,
} from './http-client.js';

export type MetaSocialProvider = 'meta_fb' | 'meta_ig' | 'meta_threads';

export interface MetaPublishInput {
  provider: MetaSocialProvider;
  caption: string;
  mediaUrls?: string[];
  credentials: {
    accessToken: string;
    pageId?: string;
    igUserId?: string;
    threadsUserId?: string;
  };
}

export class MetaAdapter {
  private readonly baseUrl: string;
  private readonly fetchImpl?: FetchLike;

  constructor(options: { baseUrl?: string; fetchImpl?: FetchLike } = {}) {
    this.baseUrl = options.baseUrl ?? 'https://graph.facebook.com/v21.0';
    this.fetchImpl = options.fetchImpl;
  }

  /**
   * Publishes a post to Facebook Page, Instagram Business (container + publish), or Threads.
   */
  async publish(input: MetaPublishInput): Promise<{ externalPostId: string }> {
    const token = input.credentials.accessToken?.trim();
    if (!token) {
      throw new Error(`${input.provider} accessToken is required`);
    }

    if (input.provider === 'meta_fb') {
      const pageId = input.credentials.pageId?.trim();
      if (!pageId) throw new Error('meta_fb pageId is required');
      const mediaUrl = input.mediaUrls?.[0];
      const endpoint = mediaUrl ? `${this.baseUrl}/${pageId}/photos` : `${this.baseUrl}/${pageId}/feed`;
      const res = await executeProviderRequest<{ id?: string; post_id?: string }>({
        provider: 'meta_fb',
        url: endpoint,
        headers: { authorization: `Bearer ${token}` },
        body: mediaUrl
          ? { url: mediaUrl, caption: input.caption }
          : { message: input.caption },
        fetchImpl: this.fetchImpl,
      });
      return {
        externalPostId: requireNonEmptyExternalId('meta_fb', res.data.post_id ?? res.data.id),
      };
    }

    if (input.provider === 'meta_ig') {
      const igUserId = input.credentials.igUserId?.trim();
      if (!igUserId) throw new Error('meta_ig igUserId is required');
      const container = await executeProviderRequest<{ id?: string }>({
        provider: 'meta_ig',
        url: `${this.baseUrl}/${igUserId}/media`,
        headers: { authorization: `Bearer ${token}` },
        body: {
          caption: input.caption,
          ...(input.mediaUrls?.[0] ? { image_url: input.mediaUrls[0] } : {}),
        },
        fetchImpl: this.fetchImpl,
      });
      const creationId = requireNonEmptyExternalId('meta_ig', container.data.id);
      const published = await executeProviderRequest<{ id?: string }>({
        provider: 'meta_ig',
        url: `${this.baseUrl}/${igUserId}/media_publish`,
        headers: { authorization: `Bearer ${token}` },
        body: { creation_id: creationId },
        fetchImpl: this.fetchImpl,
      });
      return {
        externalPostId: requireNonEmptyExternalId('meta_ig', published.data.id),
      };
    }

    const threadsUserId = input.credentials.threadsUserId?.trim();
    if (!threadsUserId) throw new Error('meta_threads threadsUserId is required');
    const container = await executeProviderRequest<{ id?: string }>({
      provider: 'meta_threads',
      url: `https://graph.threads.net/v1.0/${threadsUserId}/threads`,
      headers: { authorization: `Bearer ${token}` },
      body: {
        media_type: input.mediaUrls?.[0] ? 'IMAGE' : 'TEXT',
        text: input.caption,
        ...(input.mediaUrls?.[0] ? { image_url: input.mediaUrls[0] } : {}),
      },
      fetchImpl: this.fetchImpl,
    });
    const creationId = requireNonEmptyExternalId('meta_threads', container.data.id);
    const published = await executeProviderRequest<{ id?: string }>({
      provider: 'meta_threads',
      url: `https://graph.threads.net/v1.0/${threadsUserId}/threads_publish`,
      headers: { authorization: `Bearer ${token}` },
      body: { creation_id: creationId },
      fetchImpl: this.fetchImpl,
    });
    return {
      externalPostId: requireNonEmptyExternalId('meta_threads', published.data.id),
    };
  }
}
