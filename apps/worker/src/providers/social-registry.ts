import type { SocialAdapterRegistry } from '../queues/social-publish.worker.js';
import type { FetchLike } from './http-client.js';
import { MetaAdapter } from './meta.adapter.js';
import { LinkedInAdapter } from './linkedin.adapter.js';
import { GbpAdapter } from './gbp.adapter.js';
import { YouTubeAdapter } from './youtube.adapter.js';
import { XAdapter } from './x.adapter.js';
import { TikTokAdapter } from './tiktok.adapter.js';
import { PinterestAdapter } from './pinterest.adapter.js';

/**
 * Builds the default registry of real fetch-based social provider adapters.
 */
export function createDefaultSocialAdapters(
  options: { fetchImpl?: FetchLike } = {}
): SocialAdapterRegistry {
  const meta = new MetaAdapter({ fetchImpl: options.fetchImpl });
  const linkedin = new LinkedInAdapter({ fetchImpl: options.fetchImpl });
  const gbp = new GbpAdapter({ fetchImpl: options.fetchImpl });
  const youtube = new YouTubeAdapter({ fetchImpl: options.fetchImpl });
  const x = new XAdapter({ fetchImpl: options.fetchImpl });
  const tiktok = new TikTokAdapter({ fetchImpl: options.fetchImpl });
  const pinterest = new PinterestAdapter({ fetchImpl: options.fetchImpl });

  return {
    meta_fb: {
      publish: (input) =>
        meta.publish({
          provider: 'meta_fb',
          caption: input.caption,
          mediaUrls: input.mediaUrls,
          credentials: {
            accessToken: input.credentials.accessToken ?? '',
            pageId: input.credentials.pageId,
          },
        }),
    },
    meta_ig: {
      publish: (input) =>
        meta.publish({
          provider: 'meta_ig',
          caption: input.caption,
          mediaUrls: input.mediaUrls,
          credentials: {
            accessToken: input.credentials.accessToken ?? '',
            igUserId: input.credentials.igUserId,
          },
        }),
    },
    meta_threads: {
      publish: (input) =>
        meta.publish({
          provider: 'meta_threads',
          caption: input.caption,
          mediaUrls: input.mediaUrls,
          credentials: {
            accessToken: input.credentials.accessToken ?? '',
            threadsUserId: input.credentials.threadsUserId,
          },
        }),
    },
    linkedin: {
      publish: (input) =>
        linkedin.publish({
          caption: input.caption,
          credentials: {
            accessToken: input.credentials.accessToken ?? '',
            authorUrn: input.credentials.authorUrn ?? '',
          },
        }),
    },
    google_business: {
      publish: (input) =>
        gbp.publish({
          caption: input.caption,
          mediaUrls: input.mediaUrls,
          credentials: {
            accessToken: input.credentials.accessToken ?? '',
            locationName: input.credentials.locationName ?? '',
          },
        }),
    },
    youtube: {
      publish: (input) =>
        youtube.publish({
          title: input.title,
          caption: input.caption,
          mediaUrls: input.mediaUrls,
          credentials: {
            accessToken: input.credentials.accessToken ?? '',
          },
        }),
    },
    x_twitter: {
      publish: (input) =>
        x.publish({
          caption: input.caption,
          credentials: {
            accessToken: input.credentials.accessToken ?? '',
          },
        }),
    },
    tiktok: {
      publish: (input) =>
        tiktok.publish({
          title: input.title,
          caption: input.caption,
          mediaUrls: input.mediaUrls,
          credentials: {
            accessToken: input.credentials.accessToken ?? '',
            privacyLevel: input.credentials.privacyLevel,
          },
        }),
    },
    pinterest: {
      publish: (input) =>
        pinterest.publish({
          title: input.title,
          caption: input.caption,
          mediaUrls: input.mediaUrls,
          credentials: {
            accessToken: input.credentials.accessToken ?? '',
            boardId: input.credentials.boardId,
          },
        }),
    },
  };
}
