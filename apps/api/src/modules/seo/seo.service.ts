import { z } from 'zod';
import { SeoArticleCreateSchema, httpsPublicUrlSchema } from '@intellivia/shared';
import { GBP_REVIEW_STATUSES } from '../../models/gbp-review.model.js';
import { SEO_ARTICLE_STATUSES } from '../../models/seo-article.model.js';
import { isValidObjectIdValue } from '../../plugins/tenant-plugin.js';
import { AiCopyProviderSchema, type UnifiedAIService } from '../ai-studio/unified-ai.service.js';
import type { BrandKitService } from '../catalog/brand-kit.service.js';
import type { SubjectService } from '../catalog/subject.service.js';
import type { IntegrationsService } from '../integrations/integrations.service.js';
import type { DnsLookupFn } from '../journeys/journeys.ssrf.js';
import {
  approveWorkspaceGbpReviewReply,
  draftWorkspaceGbpReviewReply,
  syncWorkspaceGbpReviews,
  type GbpHandlersDeps,
} from './seo.gbp.js';
import {
  SeoPublisherError,
  assertSafeExternalUrl,
  buildSeoJsonLd,
  publishArticleToTargetsWithPartialResults,
} from './seo.publishers.js';
import { MongoSeoStore } from './seo.store.js';
import {
  SeoError,
  type SeoStore,
  type StoredGbpReview,
  type StoredSeoArticle,
  type StoredWebPushSubscription,
} from './seo.types.js';
import {
  createContactLinkToken,
  subscribeWorkspaceWebPush,
  verifyContactLinkToken,
} from './seo.webpush.js';

export { InMemorySeoStore } from './seo.memory-store.js';
export { MongoSeoStore } from './seo.store.js';
export {
  SeoError,
  SeoPublisherError,
  createContactLinkToken,
  verifyContactLinkToken,
};

const CreateArticleRequestSchema = SeoArticleCreateSchema.extend({
  webhookUrl: httpsPublicUrlSchema.optional(),
  generateAiBrief: z.boolean().default(false),
  preferredProvider: AiCopyProviderSchema.optional(),
});

const ListArticlesQuerySchema = z.object({
  status: z.enum(SEO_ARTICLE_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

const ListGbpReviewsQuerySchema = z.object({
  status: z.enum(GBP_REVIEW_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export interface SeoServiceOptions {
  store?: SeoStore;
  integrationsService: Pick<IntegrationsService, 'resolveProviderCredentials'>;
  unifiedAIService: Pick<UnifiedAIService, 'generatePostVariations'>;
  brandKitService: Pick<BrandKitService, 'getBrandKit'>;
  subjectService: Pick<SubjectService, 'getSubject'>;
  fetchImpl?: typeof fetch;
  dnsLookup?: DnsLookupFn;
  webBaseUrl?: string;
  contactLinkSecret?: string;
  onWebPushSubscribed?: (sub: StoredWebPushSubscription) => Promise<void> | void;
  now?: () => Date;
}

export class SeoService {
  private readonly store: SeoStore;
  private readonly integrationsService: Pick<IntegrationsService, 'resolveProviderCredentials'>;
  private readonly unifiedAIService: Pick<UnifiedAIService, 'generatePostVariations'>;
  private readonly brandKitService: Pick<BrandKitService, 'getBrandKit'>;
  private readonly subjectService: Pick<SubjectService, 'getSubject'>;
  private readonly fetchImpl?: typeof fetch;
  private readonly dnsLookup?: DnsLookupFn;
  private readonly webBaseUrl: string;
  private readonly contactLinkSecret?: string;
  private readonly onWebPushSubscribed?: (sub: StoredWebPushSubscription) => Promise<void> | void;
  private readonly now: () => Date;

  constructor(options: SeoServiceOptions) {
    this.store = options.store ?? new MongoSeoStore();
    this.integrationsService = options.integrationsService;
    this.unifiedAIService = options.unifiedAIService;
    this.brandKitService = options.brandKitService;
    this.subjectService = options.subjectService;
    this.fetchImpl = options.fetchImpl;
    this.dnsLookup = options.dnsLookup;
    this.webBaseUrl = options.webBaseUrl ?? 'https://app.intelliviaai.com';
    this.contactLinkSecret = options.contactLinkSecret;
    this.onWebPushSubscribed = options.onWebPushSubscribed;
    this.now = options.now ?? (() => new Date());
  }

  private gbpDeps(): GbpHandlersDeps {
    return {
      store: this.store,
      integrationsService: this.integrationsService,
      unifiedAIService: this.unifiedAIService,
      brandKitService: this.brandKitService,
      subjectService: this.subjectService,
      fetchImpl: this.fetchImpl,
      now: this.now,
    };
  }

  async createArticle(params: {
    workspaceId: string;
    organizationId: string;
    userId?: string;
    rawInput: unknown;
  }): Promise<StoredSeoArticle> {
    const parsed = CreateArticleRequestSchema.parse(params.rawInput);
    if (parsed.subjectId && !isValidObjectIdValue(parsed.subjectId)) {
      throw new SeoError(400, 'Invalid subjectId', 'VALIDATION_ERROR');
    }

    const ws = await this.store.findActiveWorkspaceById(params.workspaceId);
    if (!ws) {
      throw new SeoError(404, 'Active workspace not found', 'WORKSPACE_NOT_FOUND');
    }

    if (await this.store.existsArticleBySlug(params.workspaceId, parsed.slug)) {
      throw new SeoError(
        409,
        `Article slug "${parsed.slug}" already exists`,
        'ARTICLE_SLUG_CONFLICT'
      );
    }

    if (parsed.webhookUrl) {
      await assertSafeExternalUrl(parsed.webhookUrl, this.dnsLookup);
    }

    let aiBrief: Record<string, unknown> | undefined;
    let isAiGenerated = parsed.isAiGenerated;

    if (parsed.generateAiBrief) {
      const [brandKit, subject] = await Promise.all([
        this.brandKitService.getBrandKit(params.workspaceId).catch(() => null),
        parsed.subjectId
          ? this.subjectService.getSubject(params.workspaceId, parsed.subjectId).catch(() => null)
          : Promise.resolve(null),
      ]);
      const aiRes = await this.unifiedAIService.generatePostVariations({
        workspaceId: params.workspaceId,
        organizationId: params.organizationId,
        brandKit: brandKit ?? undefined,
        subject: subject ?? undefined,
        channel: 'seo_article',
        locale: brandKit?.primaryLanguage ?? 'en-GB',
        prompt: `Create an SEO content brief for "${parsed.title}" targeting keyword "${parsed.targetKeyword}".`,
        count: 1,
        preferredProvider: parsed.preferredProvider,
      });
      const first = aiRes.variations[0];
      aiBrief = {
        targetKeyword: parsed.targetKeyword,
        secondaryKeywords: parsed.secondaryKeywords,
        schemaType: parsed.schemaType,
        provider: aiRes.provider,
        model: aiRes.model,
        summary: first?.body ?? '',
        claimAudit: aiRes.claimAudit,
      };
      isAiGenerated = true;
    }

    const now = this.now();
    const publishedAt = parsed.status === 'PUBLISHED' ? now : undefined;
    const jsonLd = buildSeoJsonLd({
      schemaType: parsed.schemaType,
      title: parsed.title,
      slug: parsed.slug,
      targetKeyword: parsed.targetKeyword,
      secondaryKeywords: parsed.secondaryKeywords,
      metaDescription: parsed.metaDescription,
      contentMarkdown: parsed.contentMarkdown,
      workspaceSlug: ws.slug,
      workspaceName: ws.name,
      baseUrl: this.webBaseUrl,
      publishedAt,
      updatedAt: now,
    });

    const created = await this.store.createArticle({
      workspaceId: params.workspaceId,
      organizationId: params.organizationId,
      title: parsed.title,
      slug: parsed.slug,
      targetKeyword: parsed.targetKeyword,
      secondaryKeywords: parsed.secondaryKeywords,
      metaDescription: parsed.metaDescription,
      contentMarkdown: parsed.contentMarkdown,
      subjectId: parsed.subjectId,
      publishTargets: parsed.publishTargets,
      schemaType: parsed.schemaType,
      jsonLd,
      aiBrief,
      isAiGenerated,
      status: parsed.status,
      publishedAt,
      targetResults:
        parsed.status === 'PUBLISHED'
          ? []
          : parsed.publishTargets.map((target) => ({ target, status: 'SKIPPED' })),
      createdByUserId: params.userId,
    });

    if (parsed.status !== 'PUBLISHED') {
      return created;
    }

    const { results, error } = await publishArticleToTargetsWithPartialResults({
      workspaceId: params.workspaceId,
      workspaceSlug: ws.slug,
      title: parsed.title,
      slug: parsed.slug,
      targetKeyword: parsed.targetKeyword,
      secondaryKeywords: parsed.secondaryKeywords,
      metaDescription: parsed.metaDescription,
      contentMarkdown: parsed.contentMarkdown,
      jsonLd,
      publishTargets: parsed.publishTargets,
      status: parsed.status,
      webhookUrl: parsed.webhookUrl,
      baseUrl: this.webBaseUrl,
      integrationsService: this.integrationsService,
      fetchImpl: this.fetchImpl,
      dnsLookup: this.dnsLookup,
      now,
    });

    const anyPublished = results.some((r) => r.status === 'PUBLISHED');
    const finalStatus = error && !anyPublished ? 'FAILED' : 'PUBLISHED';
    const updated = await this.store.updateArticlePublishResults(
      params.workspaceId,
      created.id,
      {
        targetResults: results,
        status: finalStatus,
        ...(finalStatus === 'PUBLISHED' ? { publishedAt: now } : {}),
      }
    );

    if (error) {
      throw error;
    }
    return updated ?? { ...created, targetResults: results };
  }

  async listArticles(workspaceId: string, rawQuery?: unknown): Promise<StoredSeoArticle[]> {
    const query = ListArticlesQuerySchema.parse(rawQuery ?? {});
    return this.store.listArticles(workspaceId, query);
  }

  async getPublicBlogArticle(workspaceSlug: string, articleSlug: string) {
    const ws = await this.store.findActiveWorkspaceBySlugPublic(workspaceSlug);
    if (!ws) {
      throw new SeoError(404, 'Published blog article not found', 'ARTICLE_NOT_FOUND');
    }
    const article = await this.store.findPublishedArticleBySlug(ws.id, articleSlug);
    if (!article) {
      throw new SeoError(404, 'Published blog article not found', 'ARTICLE_NOT_FOUND');
    }
    return {
      workspace: { name: ws.name, slug: ws.slug },
      article: {
        id: article.id,
        title: article.title,
        slug: article.slug,
        targetKeyword: article.targetKeyword,
        secondaryKeywords: article.secondaryKeywords,
        metaDescription: article.metaDescription,
        contentMarkdown: article.contentMarkdown,
        schemaType: article.schemaType,
        jsonLd: article.jsonLd,
        isAiGenerated: article.isAiGenerated,
        publishedAt: article.publishedAt,
      },
    };
  }

  syncGbpReviews(params: { workspaceId: string; organizationId: string }) {
    return syncWorkspaceGbpReviews(this.gbpDeps(), params);
  }

  async listGbpReviews(workspaceId: string, rawQuery?: unknown): Promise<StoredGbpReview[]> {
    const query = ListGbpReviewsQuerySchema.parse(rawQuery ?? {});
    return this.store.listGbpReviews(workspaceId, query);
  }

  generateGbpReviewAiDraft(params: {
    workspaceId: string;
    organizationId: string;
    reviewId: string;
    rawInput: unknown;
  }) {
    return draftWorkspaceGbpReviewReply(this.gbpDeps(), params);
  }

  approveGbpReviewReply(params: {
    workspaceId: string;
    reviewId: string;
    userId: string;
    rawInput: unknown;
  }): Promise<StoredGbpReview> {
    return approveWorkspaceGbpReviewReply(this.gbpDeps(), params);
  }

  subscribePublicWebPush(params: {
    rawInput: unknown;
    headerContactToken?: string;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<StoredWebPushSubscription> {
    return subscribeWorkspaceWebPush(
      {
        store: this.store,
        dnsLookup: this.dnsLookup,
        contactLinkSecret: this.contactLinkSecret,
        onWebPushSubscribed: this.onWebPushSubscribed,
        now: this.now,
      },
      params
    );
  }
}
