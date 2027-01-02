import type { GbpReviewDoc } from '../../models/gbp-review.model.js';
import type { SeoArticleDoc } from '../../models/seo-article.model.js';
import type { WebPushSubscriptionDoc } from '../../models/web-push-subscription.model.js';
import type {
  StoredGbpReview,
  StoredSeoArticle,
  StoredWebPushSubscription,
} from './seo.types.js';

export type WithObjectId<T> = T & { _id: { toHexString(): string } };

export function isMongoDuplicateKey(err: unknown): boolean {
  return Boolean(
    err && typeof err === 'object' && 'code' in err && (err as { code?: unknown }).code === 11000
  );
}

export function mapSeoArticle(doc: WithObjectId<SeoArticleDoc>): StoredSeoArticle {
  return {
    id: doc._id.toHexString(),
    workspaceId: doc.workspaceId.toHexString(),
    organizationId: doc.organizationId.toHexString(),
    title: doc.title,
    slug: doc.slug,
    targetKeyword: doc.targetKeyword,
    secondaryKeywords: [...(doc.secondaryKeywords ?? [])],
    metaDescription: doc.metaDescription,
    contentMarkdown: doc.contentMarkdown,
    subjectId: doc.subjectId?.toHexString(),
    publishTargets: [...(doc.publishTargets ?? [])],
    schemaType: doc.schemaType,
    jsonLd: (doc.jsonLd ?? {}) as Record<string, unknown>,
    aiBrief: doc.aiBrief,
    isAiGenerated: doc.isAiGenerated,
    status: doc.status,
    publishedAt: doc.publishedAt,
    targetResults: [...(doc.targetResults ?? [])],
    createdByUserId: doc.createdByUserId,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function mapGbpReview(doc: WithObjectId<GbpReviewDoc>): StoredGbpReview {
  return {
    id: doc._id.toHexString(),
    workspaceId: doc.workspaceId.toHexString(),
    organizationId: doc.organizationId.toHexString(),
    externalReviewId: doc.externalReviewId,
    locationName: doc.locationName,
    reviewerName: doc.reviewerName,
    starRating: doc.starRating,
    comment: doc.comment,
    reviewCreatedAt: doc.reviewCreatedAt,
    reviewUpdatedAt: doc.reviewUpdatedAt,
    status: doc.status,
    aiDraftText: doc.aiDraftText,
    aiDraftIsAiGenerated: doc.aiDraftIsAiGenerated,
    aiDraftProvider: doc.aiDraftProvider,
    aiDraftModel: doc.aiDraftModel,
    aiDraftedAt: doc.aiDraftedAt,
    replyText: doc.replyText,
    replyApproved: doc.replyApproved,
    replyApprovedByUserId: doc.replyApprovedByUserId,
    replyIsAiGenerated: doc.replyIsAiGenerated,
    repliedAt: doc.repliedAt,
    lastError: doc.lastError,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function mapWebPushSub(
  doc: WithObjectId<WebPushSubscriptionDoc>
): StoredWebPushSubscription {
  return {
    id: doc._id.toHexString(),
    workspaceId: doc.workspaceId.toHexString(),
    organizationId: doc.organizationId.toHexString(),
    endpoint: doc.endpoint,
    keys: { p256dh: doc.keys.p256dh, auth: doc.keys.auth },
    expirationTime: doc.expirationTime ?? null,
    funnelId: doc.funnelId?.toHexString(),
    contactId: doc.contactId?.toHexString(),
    consentGranted: doc.consentGranted,
    status: doc.status,
    userAgent: doc.userAgent,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}
