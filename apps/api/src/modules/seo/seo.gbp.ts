import { z } from 'zod';
import { GbpReviewReplySchema } from '@intellivia/shared';
import { AiCopyProviderSchema, type UnifiedAIService } from '../ai-studio/unified-ai.service.js';
import type { BrandKitService } from '../catalog/brand-kit.service.js';
import type { SubjectService } from '../catalog/subject.service.js';
import type { IntegrationsService } from '../integrations/integrations.service.js';
import { fetchBoundedJson } from './seo.publishers.js';
import { SeoError, type SeoStore, type StoredGbpReview } from './seo.types.js';

const GbpAiDraftRequestSchema = z.object({
  subjectId: z.string().trim().min(1).optional(),
  toneHint: z.string().trim().max(200).optional(),
  instructions: z.string().trim().max(1000).optional(),
  locale: z.string().trim().min(2).max(24).optional(),
  preferredProvider: AiCopyProviderSchema.optional(),
});

const STAR_MAP: Record<string, number> = {
  ONE: 1,
  TWO: 2,
  THREE: 3,
  FOUR: 4,
  FIVE: 5,
};

function sanitizePathSegments(rawPath: string): string[] {
  const segments = rawPath.split('/').filter(Boolean);
  if (segments.length === 0 || segments.some((seg) => seg === '.' || seg === '..')) {
    throw new SeoError(400, 'Invalid GBP resource path', 'INVALID_GBP_PATH');
  }
  return segments;
}

export interface GbpHandlersDeps {
  store: SeoStore;
  integrationsService: Pick<IntegrationsService, 'resolveProviderCredentials'>;
  unifiedAIService: Pick<UnifiedAIService, 'generatePostVariations'>;
  brandKitService: Pick<BrandKitService, 'getBrandKit'>;
  subjectService: Pick<SubjectService, 'getSubject'>;
  fetchImpl?: typeof fetch;
  now: () => Date;
}

export async function syncWorkspaceGbpReviews(
  deps: GbpHandlersDeps,
  params: { workspaceId: string; organizationId: string }
): Promise<{ syncedCount: number; reviews: StoredGbpReview[] }> {
  const creds = await deps.integrationsService
    .resolveProviderCredentials(params.workspaceId, 'google_business')
    .catch(() => null);
  const token = creds?.secrets.accessToken?.trim();
  const locationName = creds?.secrets.locationName?.trim();
  if (!token || !locationName) {
    throw new SeoError(
      503,
      'No active google_business credentials (accessToken, locationName) configured',
      'PROVIDER_UNCONFIGURED'
    );
  }

  const segments = sanitizePathSegments(locationName);
  const url = `https://mybusiness.googleapis.com/v4/${segments.map(encodeURIComponent).join('/')}/reviews`;
  const data = await fetchBoundedJson<{
    reviews?: Array<{
      reviewId?: string;
      name?: string;
      reviewer?: { displayName?: string };
      starRating?: string | number;
      comment?: string;
      createTime?: string;
      updateTime?: string;
    }>;
  }>({
    provider: 'google_business',
    url,
    method: 'GET',
    headers: { authorization: `Bearer ${token}` },
    fetchImpl: deps.fetchImpl,
  });

  const synced: StoredGbpReview[] = [];
  for (const raw of data.reviews ?? []) {
    const externalReviewId = (raw.reviewId ?? raw.name ?? '').trim();
    if (!externalReviewId) continue;
    const numericRating =
      typeof raw.starRating === 'number'
        ? raw.starRating
        : STAR_MAP[String(raw.starRating ?? '').toUpperCase()] ?? 5;
    const starRating = Math.min(5, Math.max(1, Math.round(numericRating)));
    const review = await deps.store.upsertGbpReview({
      workspaceId: params.workspaceId,
      organizationId: params.organizationId,
      externalReviewId,
      locationName,
      reviewerName: raw.reviewer?.displayName?.trim() || 'Google Reviewer',
      starRating,
      comment: raw.comment?.trim(),
      reviewCreatedAt: raw.createTime ? new Date(raw.createTime) : undefined,
      reviewUpdatedAt: raw.updateTime ? new Date(raw.updateTime) : undefined,
    });
    synced.push(review);
  }

  return { syncedCount: synced.length, reviews: synced };
}

export async function draftWorkspaceGbpReviewReply(
  deps: GbpHandlersDeps,
  params: {
    workspaceId: string;
    organizationId: string;
    reviewId: string;
    rawInput: unknown;
  }
) {
  const parsed = GbpAiDraftRequestSchema.parse(params.rawInput ?? {});
  const review = await deps.store.findGbpReviewById(params.workspaceId, params.reviewId);
  if (!review) {
    throw new SeoError(404, 'GBP review not found', 'GBP_REVIEW_NOT_FOUND');
  }

  const [brandKit, subject] = await Promise.all([
    deps.brandKitService.getBrandKit(params.workspaceId).catch(() => null),
    parsed.subjectId
      ? deps.subjectService.getSubject(params.workspaceId, parsed.subjectId).catch(() => null)
      : Promise.resolve(null),
  ]);

  const promptParts = [
    `Draft a polite Google Business Profile review response for ${review.reviewerName} (${review.starRating}/5 stars).`,
    ...(review.comment ? [`Customer review: "${review.comment}"`] : []),
    ...(parsed.toneHint ? [`Tone: ${parsed.toneHint}.`] : []),
    ...(parsed.instructions ? [`Instructions: ${parsed.instructions}`] : []),
  ];

  const aiRes = await deps.unifiedAIService.generatePostVariations({
    workspaceId: params.workspaceId,
    organizationId: params.organizationId,
    brandKit: brandKit ?? undefined,
    subject: subject ?? undefined,
    channel: 'gbp_review',
    locale: parsed.locale ?? brandKit?.primaryLanguage ?? 'en-GB',
    prompt: promptParts.join('\n\n'),
    count: 1,
    preferredProvider: parsed.preferredProvider,
  });

  const first = aiRes.variations[0];
  const draft = first?.body ?? '';
  const updated = await deps.store.updateGbpReview(params.workspaceId, review.id, {
    status: review.status === 'REPLIED' ? 'REPLIED' : 'DRAFTED',
    aiDraftText: draft,
    aiDraftIsAiGenerated: true,
    aiDraftProvider: aiRes.provider,
    aiDraftModel: aiRes.model,
    aiDraftedAt: deps.now(),
  });

  return {
    review: updated ?? review,
    draft,
    outputWithDisclaimer: first?.outputWithDisclaimer ?? draft,
    isAiGenerated: true as const,
    provider: aiRes.provider,
    model: aiRes.model,
    claimAudit: aiRes.claimAudit,
  };
}

export async function approveWorkspaceGbpReviewReply(
  deps: GbpHandlersDeps,
  params: {
    workspaceId: string;
    reviewId: string;
    userId: string;
    rawInput: unknown;
  }
): Promise<StoredGbpReview> {
  const parsed = GbpReviewReplySchema.parse(params.rawInput);
  const review = await deps.store.findGbpReviewById(params.workspaceId, params.reviewId);
  if (!review) {
    throw new SeoError(404, 'GBP review not found', 'GBP_REVIEW_NOT_FOUND');
  }

  const creds = await deps.integrationsService
    .resolveProviderCredentials(params.workspaceId, 'google_business')
    .catch(() => null);
  const token = creds?.secrets.accessToken?.trim();
  if (!token) {
    throw new SeoError(
      503,
      'No active google_business credentials configured for review reply',
      'PROVIDER_UNCONFIGURED'
    );
  }

  const locSegments = sanitizePathSegments(review.locationName);
  const reviewSegments = review.externalReviewId.startsWith('accounts/')
    ? sanitizePathSegments(review.externalReviewId)
    : [...locSegments, 'reviews', review.externalReviewId];
  const endpoint = `https://mybusiness.googleapis.com/v4/${reviewSegments.map(encodeURIComponent).join('/')}/reply`;

  try {
    await fetchBoundedJson({
      provider: 'google_business',
      url: endpoint,
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: { comment: parsed.replyText },
      fetchImpl: deps.fetchImpl,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await deps.store.updateGbpReview(params.workspaceId, review.id, {
      status: 'FAILED',
      lastError: msg.slice(0, 1000),
    });
    throw err;
  }

  const updated = await deps.store.updateGbpReview(params.workspaceId, review.id, {
    status: 'REPLIED',
    replyText: parsed.replyText,
    replyApproved: true,
    replyApprovedByUserId: params.userId,
    replyIsAiGenerated: parsed.isAiGenerated,
    repliedAt: deps.now(),
    lastError: null,
  });
  return updated ?? review;
}
