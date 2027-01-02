import { z } from 'zod';
import {
  SeoArticleCreateSchema,
  WebPushSubscribeSchema,
  httpsPublicUrlSchema,
} from '@intellivia/shared';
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
  publishArticleToTargets,
} from './seo.publishers.js';
import { MongoSeoStore } from './seo.store.js';
import {
  SeoError,
  type SeoStore,
  type StoredGbpReview,
  type StoredSeoArticle,
  type StoredWebPushSubscription,
} from './seo.types.js';

export { InMemorySeoStore } from './seo.memory-store.js';
export { MongoSeoStore } from './seo.store.js';
export { SeoError, SeoPublisherError };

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

const PublicWebPushContextSchema = z.object({
  workspaceSlug: z.string().trim().toLowerCase().min(1).max(100).optional(),
  funnelSlug: z.string().trim().toLowerCase().min(1).max(120).optional(),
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

    const targetResults = await publishArticleToTargets({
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

    return this.store.createArticle({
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
      targetResults,
      createdByUserId: params.userId,
    });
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

  async subscribePublicWebPush(params: {
    rawInput: unknown;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<StoredWebPushSubscription> {
    if (
      params.rawInput &&
      typeof params.rawInput === 'object' &&
      !Array.isArray(params.rawInput) &&
      Object.prototype.hasOwnProperty.call(params.rawInput, 'workspaceId')
    ) {
      throw new SeoError(
        400,
        'Unauthenticated workspaceId is not accepted; provide workspaceSlug or funnelSlug',
        'UNTRUSTED_WORKSPACE_ID'
      );
    }

    const subInput = WebPushSubscribeSchema.parse(params.rawInput);
    const ctxInput = PublicWebPushContextSchema.parse(params.rawInput);
    await assertSafeExternalUrl(subInput.endpoint, this.dnsLookup);

    let workspaceId: string | undefined;
    let organizationId: string | undefined;
    let funnelId = subInput.funnelId;

    if (ctxInput.funnelSlug) {
      const funnel = await this.store.findPublishedFunnelTargetPublic({
        funnelSlug: ctxInput.funnelSlug,
      });
      if (!funnel) {
        throw new SeoError(404, 'Published funnel not found', 'FUNNEL_NOT_FOUND');
      }
      workspaceId = funnel.workspaceId;
      organizationId = funnel.organizationId;
      funnelId = funnel.funnelId;
    } else if (ctxInput.workspaceSlug) {
      const ws = await this.store.findActiveWorkspaceBySlugPublic(ctxInput.workspaceSlug);
      if (!ws) {
        throw new SeoError(404, 'Active workspace not found', 'WORKSPACE_NOT_FOUND');
      }
      workspaceId = ws.id;
      organizationId = ws.organizationId;
      if (funnelId) {
        const ok = await this.store.verifyFunnelInWorkspace(workspaceId, funnelId);
        if (!ok) {
          throw new SeoError(404, 'Published funnel not found in workspace', 'FUNNEL_NOT_FOUND');
        }
      }
    } else if (funnelId) {
      const funnel = await this.store.findPublishedFunnelTargetPublic({ funnelId });
      if (!funnel) {
        throw new SeoError(404, 'Published funnel not found', 'FUNNEL_NOT_FOUND');
      }
      workspaceId = funnel.workspaceId;
      organizationId = funnel.organizationId;
    } else {
      throw new SeoError(
        400,
        'Public web-push subscription requires workspaceSlug, funnelSlug, or published funnelId',
        'WORKSPACE_RESOLUTION_REQUIRED'
      );
    }

    if (subInput.contactId) {
      const linked = await this.store.verifyAndOptInWebPushContact({
        workspaceId,
        contactId: subInput.contactId,
        purpose: 'Customer web push notifications',
        source: ctxInput.funnelSlug
          ? `funnel:${ctxInput.funnelSlug}`
          : `workspace:${ctxInput.workspaceSlug ?? workspaceId}`,
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      });
      if (!linked) {
        throw new SeoError(404, 'Contact not found in workspace', 'CONTACT_NOT_FOUND');
      }
    }

    const sub = await this.store.upsertWebPushSubscription({
      workspaceId,
      organizationId,
      endpoint: subInput.endpoint,
      keys: subInput.keys,
      expirationTime: subInput.expirationTime ?? null,
      funnelId,
      contactId: subInput.contactId,
      userAgent: params.userAgent,
    });
    await this.onWebPushSubscribed?.(sub);
    return sub;
  }
}
