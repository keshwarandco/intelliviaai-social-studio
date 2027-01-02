import type { SocialProvider } from '@intellivia/shared';
import type { MobileSessionController } from '../lib/mobile-state.js';

export interface MobilePostTarget {
  provider: SocialProvider;
  integrationId: string;
}

export interface MobileStudioCaptureInput {
  filename: string;
  contentType: string;
  contentLengthBytes: number;
  subjectId?: string;
  channel: SocialProvider;
  prompt: string;
  locale?: string;
  scheduledAt?: string;
  targets: MobilePostTarget[];
}

export interface MobileQuickStudioResult {
  upload: { uploadUrl: string; publicUrl: string };
  aiCopy: {
    isAiGenerated: boolean;
    variations: Array<{ caption: string; hashtags: string[] }>;
  };
  draft: {
    id: string;
    caption: string;
    mediaUrls: string[];
    isAiGenerated: boolean;
    state: string;
  };
}

/**
 * Screen 3: Mobile Quick Studio controller for camera/gallery media presign,
 * BrandKit-grounded AI caption generation, and draft/submission creation.
 */
export class QuickStudioScreen {
  constructor(private readonly session: MobileSessionController) {}

  async presignMedia(input: {
    filename: string;
    contentType: string;
    contentLengthBytes: number;
  }): Promise<{ uploadUrl: string; publicUrl: string }> {
    this.session.requirePermission('ai:generate', 'requesting mobile media upload URL');
    return this.session.client.request<{ uploadUrl: string; publicUrl: string }>(
      '/api/v1/media/presign',
      { method: 'POST', body: input }
    );
  }

  async generateCopy(input: {
    subjectId?: string;
    channel: SocialProvider;
    prompt: string;
    locale?: string;
  }): Promise<{
    isAiGenerated: boolean;
    variations: Array<{ caption: string; hashtags: string[] }>;
  }> {
    this.session.requirePermission('ai:generate', 'generating localized AI social copy');
    return this.session.client.request('/api/v1/ai/copy', {
      method: 'POST',
      body: {
        subjectId: input.subjectId,
        channel: input.channel,
        prompt: input.prompt,
        locale: input.locale ?? this.session.getRegulationProfile().defaultLocale,
      },
    });
  }

  async createDraft(input: {
    subjectId?: string;
    caption: string;
    hashtags?: string[];
    mediaUrls?: string[];
    isAiGenerated?: boolean;
    scheduledAt?: string;
    targets: MobilePostTarget[];
  }): Promise<{
    id: string;
    caption: string;
    mediaUrls: string[];
    isAiGenerated: boolean;
    state: string;
  }> {
    this.session.requirePermission('social:draft', 'creating social post draft');
    const res = await this.session.client.request<{
      post: {
        id: string;
        caption: string;
        mediaUrls: string[];
        isAiGenerated: boolean;
        state: string;
      };
    }>('/api/v1/social/posts', {
      method: 'POST',
      body: {
        subjectId: input.subjectId,
        caption: input.caption,
        hashtags: input.hashtags ?? [],
        mediaUrls: input.mediaUrls ?? [],
        aspectRatio: '4:5',
        isAiGenerated: input.isAiGenerated ?? false,
        scheduledAt: input.scheduledAt,
        targets: input.targets,
      },
    });
    return res.post;
  }

  async prepareAndDraftFromCapture(input: MobileStudioCaptureInput): Promise<MobileQuickStudioResult> {
    const upload = await this.presignMedia({
      filename: input.filename,
      contentType: input.contentType,
      contentLengthBytes: input.contentLengthBytes,
    });
    const aiCopy = await this.generateCopy({
      subjectId: input.subjectId,
      channel: input.channel,
      prompt: input.prompt,
      locale: input.locale,
    });
    const primary = aiCopy.variations[0] ?? { caption: input.prompt, hashtags: [] };
    const draft = await this.createDraft({
      subjectId: input.subjectId,
      caption: primary.caption,
      hashtags: primary.hashtags,
      mediaUrls: [upload.publicUrl],
      isAiGenerated: aiCopy.isAiGenerated,
      scheduledAt: input.scheduledAt,
      targets: input.targets,
    });
    return { upload, aiCopy, draft };
  }
}
