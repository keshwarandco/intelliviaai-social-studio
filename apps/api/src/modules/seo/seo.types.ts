import type {
  SeoPublishTarget,
  SeoSchemaType,
  TargetCountry,
} from '@intellivia/shared';
import type { GbpReviewStatus } from '../../models/gbp-review.model.js';
import type {
  SeoArticleStatus,
  SeoTargetPublishResultDoc,
} from '../../models/seo-article.model.js';
import type { WebPushSubscriptionStatus } from '../../models/web-push-subscription.model.js';

export class SeoError extends Error {
  public readonly statusCode: number;
  public readonly code?: string;

  constructor(statusCode: number, message: string, code?: string) {
    super(message);
    this.name = 'SeoError';
    this.statusCode = statusCode;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface SeoWorkspaceInfo {
  id: string;
  organizationId: string;
  name: string;
  slug: string;
  country: TargetCountry;
  status: 'active' | 'archived';
}

export interface StoredSeoArticle {
  id: string;
  workspaceId: string;
  organizationId: string;
  title: string;
  slug: string;
  targetKeyword: string;
  secondaryKeywords: string[];
  metaDescription?: string;
  contentMarkdown: string;
  subjectId?: string;
  publishTargets: SeoPublishTarget[];
  schemaType: SeoSchemaType;
  jsonLd: Record<string, unknown>;
  aiBrief?: Record<string, unknown>;
  isAiGenerated: boolean;
  status: SeoArticleStatus;
  publishedAt?: Date;
  targetResults: SeoTargetPublishResultDoc[];
  createdByUserId?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateSeoArticleStoreInput {
  workspaceId: string;
  organizationId: string;
  title: string;
  slug: string;
  targetKeyword: string;
  secondaryKeywords: string[];
  metaDescription?: string;
  contentMarkdown: string;
  subjectId?: string;
  publishTargets: SeoPublishTarget[];
  schemaType: SeoSchemaType;
  jsonLd: Record<string, unknown>;
  aiBrief?: Record<string, unknown>;
  isAiGenerated: boolean;
  status: SeoArticleStatus;
  publishedAt?: Date;
  targetResults: SeoTargetPublishResultDoc[];
  createdByUserId?: string;
}

export interface StoredGbpReview {
  id: string;
  workspaceId: string;
  organizationId: string;
  externalReviewId: string;
  locationName: string;
  reviewerName: string;
  starRating: number;
  comment?: string;
  reviewCreatedAt?: Date;
  reviewUpdatedAt?: Date;
  status: GbpReviewStatus;
  aiDraftText?: string;
  aiDraftIsAiGenerated?: boolean;
  aiDraftProvider?: string;
  aiDraftModel?: string;
  aiDraftedAt?: Date;
  replyText?: string;
  replyApproved: boolean;
  replyApprovedByUserId?: string;
  replyIsAiGenerated?: boolean;
  repliedAt?: Date;
  lastError?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface UpsertGbpReviewInput {
  workspaceId: string;
  organizationId: string;
  externalReviewId: string;
  locationName: string;
  reviewerName: string;
  starRating: number;
  comment?: string;
  reviewCreatedAt?: Date;
  reviewUpdatedAt?: Date;
}

export interface StoredWebPushSubscription {
  id: string;
  workspaceId: string;
  organizationId: string;
  endpoint: string;
  keys: { p256dh: string; auth: string };
  expirationTime?: number | null;
  funnelId?: string;
  contactId?: string;
  consentGranted: boolean;
  status: WebPushSubscriptionStatus;
  userAgent?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface UpsertWebPushSubscriptionInput {
  workspaceId: string;
  organizationId: string;
  endpoint: string;
  keys: { p256dh: string; auth: string };
  expirationTime?: number | null;
  funnelId?: string;
  contactId?: string;
  userAgent?: string;
}

export interface SeoStore {
  findActiveWorkspaceById(workspaceId: string): Promise<SeoWorkspaceInfo | null>;
  findActiveWorkspaceBySlugPublic(slug: string): Promise<SeoWorkspaceInfo | null>;
  findPublishedFunnelTargetPublic(input: {
    funnelId?: string;
    funnelSlug?: string;
  }): Promise<{ funnelId: string; workspaceId: string; organizationId: string } | null>;
  verifyFunnelInWorkspace(workspaceId: string, funnelId: string): Promise<boolean>;
  verifyAndOptInWebPushContact(input: {
    workspaceId: string;
    contactId: string;
    purpose: string;
    source: string;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<boolean>;

  createArticle(input: CreateSeoArticleStoreInput): Promise<StoredSeoArticle>;
  existsArticleBySlug(workspaceId: string, slug: string): Promise<boolean>;
  updateArticlePublishResults(
    workspaceId: string,
    articleId: string,
    update: {
      targetResults: SeoTargetPublishResultDoc[];
      status?: SeoArticleStatus;
      publishedAt?: Date;
    }
  ): Promise<StoredSeoArticle | null>;
  listArticles(
    workspaceId: string,
    filter?: { status?: SeoArticleStatus; limit?: number }
  ): Promise<StoredSeoArticle[]>;
  findPublishedArticleBySlug(workspaceId: string, slug: string): Promise<StoredSeoArticle | null>;

  upsertGbpReview(input: UpsertGbpReviewInput): Promise<StoredGbpReview>;
  listGbpReviews(
    workspaceId: string,
    filter?: { status?: GbpReviewStatus; limit?: number }
  ): Promise<StoredGbpReview[]>;
  findGbpReviewById(workspaceId: string, reviewId: string): Promise<StoredGbpReview | null>;
  updateGbpReview(
    workspaceId: string,
    reviewId: string,
    patch: Partial<{
      status: GbpReviewStatus;
      aiDraftText: string;
      aiDraftIsAiGenerated: boolean;
      aiDraftProvider: string;
      aiDraftModel: string;
      aiDraftedAt: Date;
      replyText: string;
      replyApproved: boolean;
      replyApprovedByUserId: string;
      replyIsAiGenerated: boolean;
      repliedAt: Date;
      lastError: string | null;
    }>
  ): Promise<StoredGbpReview | null>;

  upsertWebPushSubscription(
    input: UpsertWebPushSubscriptionInput
  ): Promise<StoredWebPushSubscription>;
}
