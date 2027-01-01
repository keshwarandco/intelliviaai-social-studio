import {
  executeProviderRequest,
  ProviderHttpError,
  requireNonEmptyExternalId,
  type FetchLike,
} from './http-client.js';

export interface TikTokPublishInput {
  title?: string;
  caption: string;
  mediaUrls?: string[];
  credentials: {
    accessToken: string;
    privacyLevel?: string;
  };
}

interface TikTokInitResponse {
  data?: { publish_id?: string };
  publish_id?: string;
  error?: { code?: string; message?: string };
}

export class TikTokAdapter {
  private readonly baseUrl: string;
  private readonly fetchImpl?: FetchLike;

  constructor(options: { baseUrl?: string; fetchImpl?: FetchLike } = {}) {
    this.baseUrl = options.baseUrl ?? 'https://open.tiktokapis.com/v2/post/publish/video/init/';
    this.fetchImpl = options.fetchImpl;
  }

  /**
   * Initializes a PULL_FROM_URL video post via TikTok Content Posting API v2.
   */
  async publish(input: TikTokPublishInput): Promise<{ externalPostId: string }> {
    const token = input.credentials.accessToken?.trim();
    if (!token) {
      throw new Error('tiktok accessToken is required');
    }

    const videoUrl = input.mediaUrls?.[0]?.trim();
    if (!videoUrl) {
      throw new Error('tiktok video mediaUrl is required');
    }

    const res = await executeProviderRequest<TikTokInitResponse>({
      provider: 'tiktok',
      url: this.baseUrl,
      headers: { authorization: `Bearer ${token}` },
      body: {
        post_info: {
          title: (input.title || input.caption).slice(0, 150),
          privacy_level: input.credentials.privacyLevel?.trim() || 'PUBLIC_TO_EVERYONE',
          disable_duet: false,
          disable_comment: false,
          disable_stitch: false,
        },
        source_info: {
          source: 'PULL_FROM_URL',
          video_url: videoUrl,
        },
      },
      fetchImpl: this.fetchImpl,
    });

    if (res.data.error?.code && res.data.error.code !== 'ok') {
      throw new ProviderHttpError(
        'tiktok',
        res.status,
        `tiktok API error (${res.data.error.code}): ${res.data.error.message ?? 'Unknown error'}`
      );
    }

    const rawPublishId = res.data.data?.publish_id ?? res.data.publish_id;
    return {
      externalPostId: requireNonEmptyExternalId('tiktok', rawPublishId),
    };
  }
}
