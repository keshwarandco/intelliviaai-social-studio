import mongoose from 'mongoose';
import type { GbpReviewStatus } from '../../models/gbp-review.model.js';
import type {
  SeoArticleStatus,
  SeoTargetPublishResultDoc,
} from '../../models/seo-article.model.js';
import {
  SeoError,
  type CreateSeoArticleStoreInput,
  type SeoStore,
  type SeoWorkspaceInfo,
  type StoredGbpReview,
  type StoredSeoArticle,
  type StoredWebPushSubscription,
  type UpsertGbpReviewInput,
  type UpsertWebPushSubscriptionInput,
} from './seo.types.js';

export class InMemorySeoStore implements SeoStore {
  private readonly workspaces = new Map<string, SeoWorkspaceInfo>();
  private readonly funnels = new Map<
    string,
    { funnelId: string; slug: string; workspaceId: string; organizationId: string }
  >();
  private readonly contacts = new Set<string>();
  public readonly articles: StoredSeoArticle[] = [];
  public readonly reviews: StoredGbpReview[] = [];
  public readonly subscriptions: StoredWebPushSubscription[] = [];

  seedWorkspace(ws: SeoWorkspaceInfo): void {
    this.workspaces.set(ws.id, { ...ws });
  }

  seedPublishedFunnel(funnel: {
    funnelId: string;
    slug: string;
    workspaceId: string;
    organizationId: string;
  }): void {
    this.funnels.set(funnel.funnelId, { ...funnel });
  }

  seedContact(workspaceId: string, contactId: string): void {
    this.contacts.add(`${workspaceId}:${contactId}`);
  }

  async findActiveWorkspaceById(workspaceId: string): Promise<SeoWorkspaceInfo | null> {
    const ws = this.workspaces.get(workspaceId);
    return ws && ws.status === 'active' ? { ...ws } : null;
  }

  async findActiveWorkspaceBySlugPublic(slug: string): Promise<SeoWorkspaceInfo | null> {
    const norm = slug.trim().toLowerCase();
    for (const ws of this.workspaces.values()) {
      if (ws.status === 'active' && ws.slug === norm) return { ...ws };
    }
    return null;
  }

  async findPublishedFunnelTargetPublic(input: {
    funnelId?: string;
    funnelSlug?: string;
  }): Promise<{ funnelId: string; workspaceId: string; organizationId: string } | null> {
    if (input.funnelSlug?.trim()) {
      const norm = input.funnelSlug.trim().toLowerCase();
      for (const f of this.funnels.values()) {
        if (f.slug === norm) {
          return { funnelId: f.funnelId, workspaceId: f.workspaceId, organizationId: f.organizationId };
        }
      }
      return null;
    }
    if (input.funnelId) {
      const f = this.funnels.get(input.funnelId);
      return f
        ? { funnelId: f.funnelId, workspaceId: f.workspaceId, organizationId: f.organizationId }
        : null;
    }
    return null;
  }

  async verifyFunnelInWorkspace(workspaceId: string, funnelId: string): Promise<boolean> {
    const f = this.funnels.get(funnelId);
    return Boolean(f && f.workspaceId === workspaceId);
  }

  async verifyAndOptInWebPushContact(input: {
    workspaceId: string;
    contactId: string;
  }): Promise<boolean> {
    return this.contacts.has(`${input.workspaceId}:${input.contactId}`);
  }

  async createArticle(input: CreateSeoArticleStoreInput): Promise<StoredSeoArticle> {
    const conflict = this.articles.some(
      (a) => a.workspaceId === input.workspaceId && a.slug === input.slug
    );
    if (conflict) {
      throw new SeoError(409, `Article slug "${input.slug}" already exists`, 'ARTICLE_SLUG_CONFLICT');
    }
    const now = new Date();
    const record: StoredSeoArticle = {
      ...input,
      id: new mongoose.Types.ObjectId().toHexString(),
      createdAt: now,
      updatedAt: now,
    };
    this.articles.push(record);
    return { ...record };
  }

  async existsArticleBySlug(workspaceId: string, slug: string): Promise<boolean> {
    const norm = slug.trim().toLowerCase();
    return this.articles.some((a) => a.workspaceId === workspaceId && a.slug === norm);
  }

  async updateArticlePublishResults(
    workspaceId: string,
    articleId: string,
    update: {
      targetResults: SeoTargetPublishResultDoc[];
      status?: SeoArticleStatus;
      publishedAt?: Date;
    }
  ): Promise<StoredSeoArticle | null> {
    const idx = this.articles.findIndex(
      (a) => a.workspaceId === workspaceId && a.id === articleId
    );
    if (idx < 0) return null;
    const next: StoredSeoArticle = {
      ...this.articles[idx]!,
      targetResults: [...update.targetResults],
      ...(update.status !== undefined ? { status: update.status } : {}),
      ...(update.publishedAt !== undefined ? { publishedAt: update.publishedAt } : {}),
      updatedAt: new Date(),
    };
    this.articles[idx] = next;
    return { ...next };
  }

  async listArticles(
    workspaceId: string,
    filter: { status?: SeoArticleStatus; limit?: number } = {}
  ): Promise<StoredSeoArticle[]> {
    return this.articles
      .filter((a) => a.workspaceId === workspaceId && (!filter.status || a.status === filter.status))
      .slice(-(filter.limit ?? 100))
      .reverse()
      .map((a) => ({ ...a }));
  }

  async findPublishedArticleBySlug(
    workspaceId: string,
    slug: string
  ): Promise<StoredSeoArticle | null> {
    const norm = slug.trim().toLowerCase();
    const found = this.articles.find(
      (a) => a.workspaceId === workspaceId && a.slug === norm && a.status === 'PUBLISHED'
    );
    return found ? { ...found } : null;
  }

  async upsertGbpReview(input: UpsertGbpReviewInput): Promise<StoredGbpReview> {
    const idx = this.reviews.findIndex(
      (r) =>
        r.workspaceId === input.workspaceId && r.externalReviewId === input.externalReviewId
    );
    const now = new Date();
    if (idx >= 0) {
      const updated: StoredGbpReview = {
        ...this.reviews[idx]!,
        locationName: input.locationName,
        reviewerName: input.reviewerName,
        starRating: input.starRating,
        ...(input.comment !== undefined ? { comment: input.comment } : {}),
        ...(input.reviewCreatedAt ? { reviewCreatedAt: input.reviewCreatedAt } : {}),
        ...(input.reviewUpdatedAt ? { reviewUpdatedAt: input.reviewUpdatedAt } : {}),
        updatedAt: now,
      };
      this.reviews[idx] = updated;
      return { ...updated };
    }
    const created: StoredGbpReview = {
      id: new mongoose.Types.ObjectId().toHexString(),
      workspaceId: input.workspaceId,
      organizationId: input.organizationId,
      externalReviewId: input.externalReviewId,
      locationName: input.locationName,
      reviewerName: input.reviewerName,
      starRating: input.starRating,
      comment: input.comment,
      reviewCreatedAt: input.reviewCreatedAt,
      reviewUpdatedAt: input.reviewUpdatedAt,
      status: 'PENDING',
      replyApproved: false,
      createdAt: now,
      updatedAt: now,
    };
    this.reviews.push(created);
    return { ...created };
  }

  async listGbpReviews(
    workspaceId: string,
    filter: { status?: GbpReviewStatus; limit?: number } = {}
  ): Promise<StoredGbpReview[]> {
    return this.reviews
      .filter((r) => r.workspaceId === workspaceId && (!filter.status || r.status === filter.status))
      .slice(-(filter.limit ?? 100))
      .reverse()
      .map((r) => ({ ...r }));
  }

  async findGbpReviewById(workspaceId: string, reviewId: string): Promise<StoredGbpReview | null> {
    const found = this.reviews.find((r) => r.workspaceId === workspaceId && r.id === reviewId);
    return found ? { ...found } : null;
  }

  async updateGbpReview(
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
  ): Promise<StoredGbpReview | null> {
    const idx = this.reviews.findIndex((r) => r.workspaceId === workspaceId && r.id === reviewId);
    if (idx < 0) return null;
    const next: StoredGbpReview = {
      ...this.reviews[idx]!,
      ...patch,
      lastError: patch.lastError === null ? undefined : (patch.lastError ?? this.reviews[idx]!.lastError),
      updatedAt: new Date(),
    };
    this.reviews[idx] = next;
    return { ...next };
  }

  async upsertWebPushSubscription(
    input: UpsertWebPushSubscriptionInput
  ): Promise<StoredWebPushSubscription> {
    const idx = this.subscriptions.findIndex(
      (s) => s.workspaceId === input.workspaceId && s.endpoint === input.endpoint
    );
    const now = new Date();
    if (idx >= 0) {
      const updated: StoredWebPushSubscription = {
        ...this.subscriptions[idx]!,
        keys: { ...input.keys },
        expirationTime: input.expirationTime ?? null,
        funnelId: input.funnelId ?? this.subscriptions[idx]!.funnelId,
        contactId: input.contactId ?? this.subscriptions[idx]!.contactId,
        consentGranted: true,
        status: 'ACTIVE',
        userAgent: input.userAgent ?? this.subscriptions[idx]!.userAgent,
        updatedAt: now,
      };
      this.subscriptions[idx] = updated;
      return { ...updated };
    }
    const created: StoredWebPushSubscription = {
      id: new mongoose.Types.ObjectId().toHexString(),
      workspaceId: input.workspaceId,
      organizationId: input.organizationId,
      endpoint: input.endpoint,
      keys: { ...input.keys },
      expirationTime: input.expirationTime ?? null,
      funnelId: input.funnelId,
      contactId: input.contactId,
      consentGranted: true,
      status: 'ACTIVE',
      userAgent: input.userAgent,
      createdAt: now,
      updatedAt: now,
    };
    this.subscriptions.push(created);
    return { ...created };
  }
}
