import mongoose from 'mongoose';
import { getRegulationProfile } from '@intellivia/shared';
import { ConsentRecordModel } from '../../models/consent-record.model.js';
import { ContactModel } from '../../models/contact.model.js';
import { FunnelPageModel } from '../../models/funnel-page.model.js';
import { GbpReviewModel, type GbpReviewDoc, type GbpReviewStatus } from '../../models/gbp-review.model.js';
import {
  SeoArticleModel,
  type SeoArticleDoc,
  type SeoArticleStatus,
  type SeoTargetPublishResultDoc,
} from '../../models/seo-article.model.js';
import {
  WebPushSubscriptionModel,
  type WebPushSubscriptionDoc,
} from '../../models/web-push-subscription.model.js';
import { WorkspaceModel } from '../../models/workspace.model.js';
import {
  isValidObjectIdValue,
  runWithSystemTenantBypass,
} from '../../plugins/tenant-plugin.js';
import {
  isMongoDuplicateKey,
  mapGbpReview,
  mapSeoArticle,
  mapWebPushSub,
  type WithObjectId,
} from './seo.mappers.js';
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

export { InMemorySeoStore } from './seo.memory-store.js';

export class MongoSeoStore implements SeoStore {
  async findActiveWorkspaceById(workspaceId: string): Promise<SeoWorkspaceInfo | null> {
    if (!isValidObjectIdValue(workspaceId)) return null;
    const ws = await WorkspaceModel.findOne({ _id: workspaceId, status: 'active' }).lean();
    if (!ws) return null;
    return {
      id: ws._id.toHexString(),
      organizationId: ws.organizationId.toHexString(),
      name: ws.name,
      slug: ws.slug,
      country: ws.country,
      status: ws.status,
    };
  }

  async findActiveWorkspaceBySlugPublic(slug: string): Promise<SeoWorkspaceInfo | null> {
    const normalized = slug.trim().toLowerCase();
    if (!normalized) return null;
    const ws = await WorkspaceModel.findOne({ slug: normalized, status: 'active' }).lean();
    if (!ws) return null;
    return {
      id: ws._id.toHexString(),
      organizationId: ws.organizationId.toHexString(),
      name: ws.name,
      slug: ws.slug,
      country: ws.country,
      status: ws.status,
    };
  }

  async findPublishedFunnelTargetPublic(input: {
    funnelId?: string;
    funnelSlug?: string;
  }): Promise<{ funnelId: string; workspaceId: string; organizationId: string } | null> {
    return runWithSystemTenantBypass('public web_push funnel resolution', async () => {
      const filter = input.funnelSlug?.trim()
        ? { slug: input.funnelSlug.trim().toLowerCase(), status: 'PUBLISHED' }
        : input.funnelId && isValidObjectIdValue(input.funnelId)
          ? { _id: input.funnelId, status: 'PUBLISHED' }
          : null;
      if (!filter) return null;
      const doc = await FunnelPageModel.findOne(filter)
        .select({ _id: 1, workspaceId: 1, organizationId: 1 })
        .lean();
      if (!doc) return null;
      return {
        funnelId: doc._id.toHexString(),
        workspaceId: doc.workspaceId.toHexString(),
        organizationId: doc.organizationId.toHexString(),
      };
    });
  }

  async verifyFunnelInWorkspace(workspaceId: string, funnelId: string): Promise<boolean> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(funnelId)) return false;
    const doc = await FunnelPageModel.findOne({
      _id: funnelId,
      workspaceId,
      status: 'PUBLISHED',
    })
      .select({ _id: 1 })
      .lean();
    return doc !== null;
  }

  async verifyAndOptInWebPushContact(input: {
    workspaceId: string;
    contactId: string;
    purpose: string;
    source: string;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<boolean> {
    if (!isValidObjectIdValue(input.workspaceId) || !isValidObjectIdValue(input.contactId)) {
      return false;
    }
    const contact = await ContactModel.findOneAndUpdate(
      { _id: input.contactId, workspaceId: input.workspaceId, isErased: { $ne: true } },
      { $set: { webPushOptIn: true } },
      { new: true }
    ).lean();
    if (!contact) return false;

    const profile = getRegulationProfile(contact.country);
    await ConsentRecordModel.create({
      workspaceId: new mongoose.Types.ObjectId(input.workspaceId),
      contactId: contact._id,
      ...(contact.email ? { subjectEmail: contact.email } : {}),
      ...(contact.phone ? { subjectPhone: contact.phone } : {}),
      channel: 'web_push',
      consentType: 'express',
      consentModel: profile.consentModel,
      purpose: input.purpose,
      source: input.source,
      granted: true,
      grantedAt: new Date(),
      evidence: {
        ...(input.ipAddress ? { ipAddress: input.ipAddress } : {}),
        ...(input.userAgent ? { userAgent: input.userAgent } : {}),
      },
    });
    return true;
  }

  async createArticle(input: CreateSeoArticleStoreInput): Promise<StoredSeoArticle> {
    if (!isValidObjectIdValue(input.workspaceId) || !isValidObjectIdValue(input.organizationId)) {
      throw new SeoError(400, 'Invalid workspaceId or organizationId', 'VALIDATION_ERROR');
    }
    try {
      const doc = await SeoArticleModel.create({
        workspaceId: new mongoose.Types.ObjectId(input.workspaceId),
        organizationId: new mongoose.Types.ObjectId(input.organizationId),
        title: input.title,
        slug: input.slug,
        targetKeyword: input.targetKeyword,
        secondaryKeywords: input.secondaryKeywords,
        metaDescription: input.metaDescription,
        contentMarkdown: input.contentMarkdown,
        ...(input.subjectId ? { subjectId: new mongoose.Types.ObjectId(input.subjectId) } : {}),
        publishTargets: input.publishTargets,
        schemaType: input.schemaType,
        jsonLd: input.jsonLd,
        aiBrief: input.aiBrief,
        isAiGenerated: input.isAiGenerated,
        status: input.status,
        publishedAt: input.publishedAt,
        targetResults: input.targetResults,
        createdByUserId: input.createdByUserId,
      });
      return mapSeoArticle(doc.toObject() as WithObjectId<SeoArticleDoc>);
    } catch (err) {
      if (isMongoDuplicateKey(err)) {
        throw new SeoError(409, `Article slug "${input.slug}" already exists`, 'ARTICLE_SLUG_CONFLICT');
      }
      throw err;
    }
  }

  async existsArticleBySlug(workspaceId: string, slug: string): Promise<boolean> {
    if (!isValidObjectIdValue(workspaceId)) return false;
    const found = await SeoArticleModel.findOne({
      workspaceId,
      slug: slug.trim().toLowerCase(),
    })
      .select({ _id: 1 })
      .lean();
    return found !== null;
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
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(articleId)) return null;
    const set: Record<string, unknown> = { targetResults: update.targetResults };
    if (update.status !== undefined) set.status = update.status;
    if (update.publishedAt !== undefined) set.publishedAt = update.publishedAt;
    const doc = await SeoArticleModel.findOneAndUpdate(
      { _id: articleId, workspaceId },
      { $set: set },
      { new: true }
    ).lean();
    return doc ? mapSeoArticle(doc as WithObjectId<SeoArticleDoc>) : null;
  }

  async listArticles(
    workspaceId: string,
    filter: { status?: SeoArticleStatus; limit?: number } = {}
  ): Promise<StoredSeoArticle[]> {
    if (!isValidObjectIdValue(workspaceId)) return [];
    const query: Record<string, unknown> = { workspaceId };
    if (filter.status) query.status = filter.status;
    const docs = await SeoArticleModel.find(query)
      .sort({ createdAt: -1 })
      .limit(filter.limit ?? 100)
      .lean();
    return docs.map((d) => mapSeoArticle(d as WithObjectId<SeoArticleDoc>));
  }

  async findPublishedArticleBySlug(
    workspaceId: string,
    slug: string
  ): Promise<StoredSeoArticle | null> {
    if (!isValidObjectIdValue(workspaceId)) return null;
    const doc = await SeoArticleModel.findOne({
      workspaceId,
      slug: slug.trim().toLowerCase(),
      status: 'PUBLISHED',
    }).lean();
    return doc ? mapSeoArticle(doc as WithObjectId<SeoArticleDoc>) : null;
  }

  async upsertGbpReview(input: UpsertGbpReviewInput): Promise<StoredGbpReview> {
    if (!isValidObjectIdValue(input.workspaceId) || !isValidObjectIdValue(input.organizationId)) {
      throw new SeoError(400, 'Invalid workspaceId or organizationId', 'VALIDATION_ERROR');
    }
    const doc = await GbpReviewModel.findOneAndUpdate(
      { workspaceId: input.workspaceId, externalReviewId: input.externalReviewId },
      {
        $setOnInsert: {
          workspaceId: new mongoose.Types.ObjectId(input.workspaceId),
          organizationId: new mongoose.Types.ObjectId(input.organizationId),
          externalReviewId: input.externalReviewId,
          status: 'PENDING',
          replyApproved: false,
        },
        $set: {
          locationName: input.locationName,
          reviewerName: input.reviewerName,
          starRating: input.starRating,
          ...(input.comment !== undefined ? { comment: input.comment } : {}),
          ...(input.reviewCreatedAt ? { reviewCreatedAt: input.reviewCreatedAt } : {}),
          ...(input.reviewUpdatedAt ? { reviewUpdatedAt: input.reviewUpdatedAt } : {}),
        },
      },
      { upsert: true, new: true }
    ).lean();
    return mapGbpReview(doc as WithObjectId<GbpReviewDoc>);
  }

  async listGbpReviews(
    workspaceId: string,
    filter: { status?: GbpReviewStatus; limit?: number } = {}
  ): Promise<StoredGbpReview[]> {
    if (!isValidObjectIdValue(workspaceId)) return [];
    const query: Record<string, unknown> = { workspaceId };
    if (filter.status) query.status = filter.status;
    const docs = await GbpReviewModel.find(query)
      .sort({ createdAt: -1 })
      .limit(filter.limit ?? 100)
      .lean();
    return docs.map((d) => mapGbpReview(d as WithObjectId<GbpReviewDoc>));
  }

  async findGbpReviewById(workspaceId: string, reviewId: string): Promise<StoredGbpReview | null> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(reviewId)) return null;
    const doc = await GbpReviewModel.findOne({ _id: reviewId, workspaceId }).lean();
    return doc ? mapGbpReview(doc as WithObjectId<GbpReviewDoc>) : null;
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
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(reviewId)) return null;
    const set: Record<string, unknown> = {};
    const unset: Record<string, 1> = {};
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'lastError' && v === null) unset.lastError = 1;
      else if (v !== undefined) set[k] = v;
    }
    const doc = await GbpReviewModel.findOneAndUpdate(
      { _id: reviewId, workspaceId },
      { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}) },
      { new: true }
    ).lean();
    return doc ? mapGbpReview(doc as WithObjectId<GbpReviewDoc>) : null;
  }

  async upsertWebPushSubscription(
    input: UpsertWebPushSubscriptionInput
  ): Promise<StoredWebPushSubscription> {
    if (!isValidObjectIdValue(input.workspaceId) || !isValidObjectIdValue(input.organizationId)) {
      throw new SeoError(400, 'Invalid workspaceId or organizationId', 'VALIDATION_ERROR');
    }
    const doc = await WebPushSubscriptionModel.findOneAndUpdate(
      { workspaceId: input.workspaceId, endpoint: input.endpoint },
      {
        $setOnInsert: {
          workspaceId: new mongoose.Types.ObjectId(input.workspaceId),
          organizationId: new mongoose.Types.ObjectId(input.organizationId),
          endpoint: input.endpoint,
        },
        $set: {
          keys: input.keys,
          expirationTime: input.expirationTime ?? null,
          ...(input.funnelId ? { funnelId: new mongoose.Types.ObjectId(input.funnelId) } : {}),
          ...(input.contactId ? { contactId: new mongoose.Types.ObjectId(input.contactId) } : {}),
          consentGranted: true,
          status: 'ACTIVE',
          ...(input.userAgent ? { userAgent: input.userAgent } : {}),
        },
      },
      { upsert: true, new: true }
    ).lean();
    return mapWebPushSub(doc as WithObjectId<WebPushSubscriptionDoc>);
  }
}
