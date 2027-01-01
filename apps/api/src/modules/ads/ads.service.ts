import {
  AdCampaignCreateSchema,
  AdCampaignStatusPatchSchema,
  BoostPostSchema,
  type AdCampaignCreateInput,
  type BoostPostInput,
} from '@intellivia/shared';
import { EMPTY_AD_CAMPAIGN_METRICS } from '../../models/ad-campaign.model.js';
import {
  enqueueOutboxEvent,
  type EnqueueOutboxEventInput,
} from '../../models/outbox-event.model.js';
import { isValidObjectIdValue } from '../../plugins/tenant-plugin.js';
import { MongoSocialPostStore, type SocialPostStore } from '../social/social-post.store.js';
import {
  assertAdPlatformIntegrationConfigured,
  buildBoostCreative,
  buildCampaignLaunchOutboxEvent,
  buildCampaignStatusUpdateOutboxEvent,
  type AdsIntegrationsPort,
} from './ads.helpers.js';
import { InMemoryAdsStore, MongoAdsStore, type AdCampaignStore } from './ads.store.js';
import {
  AdCampaignMetricsSchema,
  AdsError,
  assertCampaignCrossFieldRules,
  PLATFORM_TO_SOCIAL_PROVIDERS,
  VALID_TOGGLE_TRANSITIONS,
  toPublicAdCampaign,
  toPublicDailyMetric,
  type AdCampaignMetrics,
  type PublicAdCampaign,
  type PublicAdMetricsDaily,
  type StoredAdCampaign,
} from './ads.types.js';

export { AdsError, InMemoryAdsStore, MongoAdsStore };
export type {
  AdCampaignMetrics,
  AdCampaignStore,
  AdsIntegrationsPort,
  PublicAdCampaign,
  PublicAdMetricsDaily,
  StoredAdCampaign,
};

export interface AdsActorContext {
  workspaceId: string;
  organizationId: string;
  userId?: string;
}

export interface AdsServiceOptions {
  store?: AdCampaignStore;
  socialPostStore?: Pick<SocialPostStore, 'findById'>;
  integrationsService: AdsIntegrationsPort;
  enqueueOutbox?: (input: EnqueueOutboxEventInput) => Promise<unknown>;
  now?: () => Date;
}

/**
 * Unified Paid Ads Engine managing campaign launches, organic post boosting,
 * status toggling, and automated CPA guardrail enforcement.
 * Paid ad spend bills directly to the client's ad account; CreditLedger is never touched.
 */
export class AdsService {
  private readonly store: AdCampaignStore;
  private readonly socialPostStore: Pick<SocialPostStore, 'findById'>;
  private readonly integrationsService: AdsIntegrationsPort;
  private readonly enqueueOutbox: (input: EnqueueOutboxEventInput) => Promise<unknown>;
  private readonly now: () => Date;

  constructor(options: AdsServiceOptions) {
    this.store = options.store ?? new MongoAdsStore();
    this.socialPostStore = options.socialPostStore ?? new MongoSocialPostStore();
    this.integrationsService = options.integrationsService;
    this.enqueueOutbox = options.enqueueOutbox ?? ((input) => enqueueOutboxEvent(input));
    this.now = options.now ?? (() => new Date());
  }

  private async enqueueLaunchWithFallback(
    campaign: StoredAdCampaign,
    extraPayload?: Record<string, unknown>
  ): Promise<void> {
    try {
      await this.enqueueOutbox(buildCampaignLaunchOutboxEvent(campaign, extraPayload));
    } catch (err) {
      await this.store
        .updateById(campaign.workspaceId, campaign.id, {
          status: 'FAILED',
          lastSyncError: err instanceof Error ? err.message : 'Failed to enqueue campaign launch',
        })
        .catch(() => undefined);
      throw err;
    }
  }

  async listCampaigns(workspaceId: string): Promise<PublicAdCampaign[]> {
    const rows = await this.store.listByWorkspace(workspaceId);
    return rows.map(toPublicAdCampaign);
  }

  async getCampaign(workspaceId: string, campaignId: string): Promise<PublicAdCampaign> {
    const campaign = await this.store.findById(workspaceId, campaignId);
    if (!campaign) {
      throw new AdsError(404, 'Ad campaign not found', 'CAMPAIGN_NOT_FOUND');
    }
    return toPublicAdCampaign(campaign);
  }

  async getCampaignMetrics(
    workspaceId: string,
    campaignId: string
  ): Promise<{
    campaignId: string;
    latestMetrics: AdCampaignMetrics;
    dailyMetrics: PublicAdMetricsDaily[];
  }> {
    const campaign = await this.store.findById(workspaceId, campaignId);
    if (!campaign) {
      throw new AdsError(404, 'Ad campaign not found', 'CAMPAIGN_NOT_FOUND');
    }
    const dailyRows = await this.store.listDailyMetrics(workspaceId, campaignId);
    return {
      campaignId: campaign.id,
      latestMetrics: { ...campaign.latestMetrics },
      dailyMetrics: dailyRows.map(toPublicDailyMetric),
    };
  }

  async createCampaign(ctx: AdsActorContext, rawInput: unknown): Promise<PublicAdCampaign> {
    const parsed: AdCampaignCreateInput = AdCampaignCreateSchema.parse(rawInput);
    if (parsed.subjectId !== undefined && !isValidObjectIdValue(parsed.subjectId)) {
      throw new AdsError(400, 'Invalid subjectId', 'VALIDATION_ERROR');
    }
    const startAt = parsed.startAt ? new Date(parsed.startAt) : undefined;
    const endAt = parsed.endAt ? new Date(parsed.endAt) : undefined;
    assertCampaignCrossFieldRules({
      dailyBudgetMinor: parsed.dailyBudgetMinor,
      lifetimeBudgetMinor: parsed.lifetimeBudgetMinor,
      targeting: parsed.targeting,
      startAt,
      endAt,
    });

    await assertAdPlatformIntegrationConfigured(
      this.integrationsService,
      ctx.workspaceId,
      parsed.platform,
      parsed.integrationId
    );

    const created = await this.store.create({
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      subjectId: parsed.subjectId,
      integrationId: parsed.integrationId,
      platform: parsed.platform,
      name: parsed.name,
      objective: parsed.objective,
      currency: parsed.currency,
      dailyBudgetMinor: parsed.dailyBudgetMinor,
      lifetimeBudgetMinor: parsed.lifetimeBudgetMinor,
      maxCpaMinor: parsed.maxCpaMinor,
      targetCountries: parsed.targetCountries,
      targeting: parsed.targeting ?? { interests: [], keywords: [] },
      creative: parsed.creative ?? {},
      startAt,
      endAt,
      status: 'LAUNCH_QUEUED',
      latestMetrics: { ...EMPTY_AD_CAMPAIGN_METRICS },
      createdByUserId: ctx.userId,
    });

    await this.enqueueLaunchWithFallback(created);
    return toPublicAdCampaign(created);
  }

  async boostOrganicPost(ctx: AdsActorContext, rawInput: unknown): Promise<PublicAdCampaign> {
    const parsed: BoostPostInput = BoostPostSchema.parse(rawInput);
    assertCampaignCrossFieldRules({
      dailyBudgetMinor: parsed.dailyBudgetMinor,
      lifetimeBudgetMinor: parsed.lifetimeBudgetMinor,
      targeting: parsed.targeting,
    });

    const post = await this.socialPostStore.findById(ctx.workspaceId, parsed.socialPostId);
    if (!post) {
      throw new AdsError(404, 'Social post not found', 'SOCIAL_POST_NOT_FOUND');
    }
    if (post.state !== 'PUBLISHED') {
      throw new AdsError(
        409,
        `Only PUBLISHED social posts can be boosted (current state: ${post.state})`,
        'POST_NOT_PUBLISHED'
      );
    }

    const allowedProviders = PLATFORM_TO_SOCIAL_PROVIDERS[parsed.platform];
    const verifiedTarget = post.targets.find(
      (target) =>
        allowedProviders.includes(target.provider) &&
        target.status === 'PUBLISHED' &&
        typeof target.externalPostId === 'string' &&
        target.externalPostId.trim().length > 0
    );
    if (!verifiedTarget) {
      throw new AdsError(
        409,
        `Social post has no published target with verified externalPostId for ${parsed.platform}`,
        'MISSING_EXTERNAL_POST_ID'
      );
    }

    await assertAdPlatformIntegrationConfigured(
      this.integrationsService,
      ctx.workspaceId,
      parsed.platform,
      parsed.integrationId
    );

    const startAt = this.now();
    const endAt = new Date(startAt.getTime() + parsed.durationDays * 86_400_000);
    const derivedName = (parsed.name ?? (post.title ? `Boost: ${post.title}` : `Boost Post ${post.id}`))
      .trim()
      .slice(0, 200);

    const created = await this.store.create({
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      subjectId: post.subjectId,
      boostedSocialPostId: post.id,
      integrationId: parsed.integrationId,
      platform: parsed.platform,
      name: derivedName,
      objective: parsed.objective,
      currency: parsed.currency,
      dailyBudgetMinor: parsed.dailyBudgetMinor,
      lifetimeBudgetMinor: parsed.lifetimeBudgetMinor,
      maxCpaMinor: parsed.maxCpaMinor,
      targetCountries: parsed.targetCountries,
      targeting: parsed.targeting ?? { interests: [], keywords: [] },
      creative: buildBoostCreative(post),
      startAt,
      endAt,
      status: 'LAUNCH_QUEUED',
      latestMetrics: { ...EMPTY_AD_CAMPAIGN_METRICS },
      createdByUserId: ctx.userId,
    });

    await this.enqueueLaunchWithFallback(created, {
      boostedSocialPostId: post.id,
      sourceSocialProvider: verifiedTarget.provider,
      externalSourcePostId: verifiedTarget.externalPostId,
    });
    return toPublicAdCampaign(created);
  }

  async toggleStatus(
    ctx: AdsActorContext,
    campaignId: string,
    status: 'PAUSED' | 'ACTIVE',
    reason?: string
  ): Promise<PublicAdCampaign> {
    const parsed = AdCampaignStatusPatchSchema.parse({ status, reason });
    const campaign = await this.store.findById(ctx.workspaceId, campaignId);
    if (!campaign) {
      throw new AdsError(404, 'Ad campaign not found', 'CAMPAIGN_NOT_FOUND');
    }

    const allowedNext = VALID_TOGGLE_TRANSITIONS[campaign.status] ?? [];
    if (!allowedNext.includes(parsed.status)) {
      throw new AdsError(
        409,
        `Cannot toggle ad campaign status from ${campaign.status} to ${parsed.status}`,
        'INVALID_STATUS_TRANSITION'
      );
    }

    const updated = await this.store.updateByIdIfStatus(
      ctx.workspaceId,
      campaignId,
      campaign.status,
      {
        status: parsed.status,
        pauseReason: parsed.status === 'PAUSED' ? parsed.reason : undefined,
      }
    );
    if (!updated) {
      throw new AdsError(409, 'Ad campaign status changed concurrently', 'CONFLICT');
    }

    try {
      await this.enqueueOutbox(
        buildCampaignStatusUpdateOutboxEvent({
          campaign: updated,
          targetStatus: parsed.status,
          reason: parsed.reason,
          trigger: 'manual',
        })
      );
    } catch (err) {
      await this.store
        .updateByIdIfStatus(ctx.workspaceId, campaignId, updated.status, {
          status: campaign.status,
          pauseReason: campaign.pauseReason,
        })
        .catch(() => undefined);
      throw err;
    }

    return toPublicAdCampaign(updated);
  }

  async evaluateAutoPauseRules(
    workspaceId: string,
    campaignId: string,
    latestMetrics: AdCampaignMetrics
  ): Promise<PublicAdCampaign> {
    const parsedMetrics = AdCampaignMetricsSchema.parse(latestMetrics);
    const campaign = await this.store.findById(workspaceId, campaignId);
    if (!campaign) {
      throw new AdsError(404, 'Ad campaign not found', 'CAMPAIGN_NOT_FOUND');
    }

    const syncedAt = this.now();
    const shouldAutoPause =
      campaign.status === 'ACTIVE' &&
      typeof campaign.maxCpaMinor === 'number' &&
      campaign.maxCpaMinor > 0 &&
      parsedMetrics.cplMinor > campaign.maxCpaMinor &&
      parsedMetrics.spendMinor >= campaign.dailyBudgetMinor * 0.5;

    if (!shouldAutoPause) {
      const updated = await this.store.updateById(workspaceId, campaignId, {
        latestMetrics: parsedMetrics,
        lastSyncedAt: syncedAt,
      });
      return toPublicAdCampaign(updated ?? campaign);
    }

    const paused = await this.store.updateByIdIfStatus(workspaceId, campaignId, 'ACTIVE', {
      status: 'AUTO_PAUSED_CPA',
      pauseReason: 'AUTO_PAUSED_CPA',
      latestMetrics: parsedMetrics,
      lastSyncedAt: syncedAt,
    });
    if (!paused) {
      const latest = await this.store.findById(workspaceId, campaignId);
      return toPublicAdCampaign(latest ?? campaign);
    }

    try {
      await this.enqueueOutbox(
        buildCampaignStatusUpdateOutboxEvent({
          campaign: paused,
          targetStatus: 'PAUSED',
          reason: 'AUTO_PAUSED_CPA',
          trigger: 'cpa_guardrail',
          latestMetrics: parsedMetrics,
        })
      );
    } catch (err) {
      await this.store
        .updateByIdIfStatus(workspaceId, campaignId, 'AUTO_PAUSED_CPA', {
          status: 'ACTIVE',
          pauseReason: campaign.pauseReason,
        })
        .catch(() => undefined);
      throw err;
    }

    return toPublicAdCampaign(paused);
  }
}
