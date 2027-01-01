import type { AdCreativeInput, AdPlatform } from '@intellivia/shared';
import type { EnqueueOutboxEventInput } from '../../models/outbox-event.model.js';
import type { IntegrationProvider } from '../../models/workspace-integration.model.js';
import type { StoredSocialPost } from '../social/social-post.store.js';
import {
  IntegrationError,
  type PublicWorkspaceIntegration,
  type ResolvedProviderCredentials,
} from '../integrations/integrations.service.js';
import { AdsError, type AdCampaignMetrics, type StoredAdCampaign } from './ads.types.js';

export interface AdsIntegrationsPort {
  resolveProviderCredentials(
    workspaceId: string,
    provider: IntegrationProvider,
    options?: { allowPlatformFallback?: boolean }
  ): Promise<ResolvedProviderCredentials>;
  resolveCredentialsByIntegrationId?(
    workspaceId: string,
    integrationId: string,
    options?: { allowPlatformFallback?: boolean }
  ): Promise<ResolvedProviderCredentials>;
  listIntegrations(
    workspaceId: string,
    options?: { provider?: IntegrationProvider }
  ): Promise<PublicWorkspaceIntegration[]>;
}

/**
 * Verifies that an active client ad-account integration exists for the target platform.
 * Paid ads never fall back to platform-managed credentials.
 */
export async function assertAdPlatformIntegrationConfigured(
  integrationsService: AdsIntegrationsPort,
  workspaceId: string,
  platform: AdPlatform,
  integrationId?: string
): Promise<void> {
  try {
    if (integrationId) {
      const matching = await integrationsService.listIntegrations(workspaceId, {
        provider: platform,
      });
      const activeMatch = matching.find(
        (item) => item.id === integrationId && item.status === 'active'
      );
      if (!activeMatch) {
        throw new AdsError(
          412,
          `Active ${platform} ad account integration ${integrationId} is not configured`,
          'INTEGRATION_NOT_CONFIGURED'
        );
      }
      if (integrationsService.resolveCredentialsByIntegrationId) {
        await integrationsService.resolveCredentialsByIntegrationId(workspaceId, integrationId, {
          allowPlatformFallback: false,
        });
        return;
      }
    }
    await integrationsService.resolveProviderCredentials(workspaceId, platform, {
      allowPlatformFallback: false,
    });
  } catch (err) {
    if (err instanceof AdsError) throw err;
    if (err instanceof IntegrationError && (err.statusCode === 404 || err.statusCode === 503)) {
      throw new AdsError(
        412,
        `Active ${platform} ad account integration is not configured`,
        'INTEGRATION_NOT_CONFIGURED'
      );
    }
    throw err;
  }
}

export function buildCampaignLaunchOutboxEvent(
  campaign: StoredAdCampaign,
  extraPayload: Record<string, unknown> = {}
): EnqueueOutboxEventInput {
  return {
    workspaceId: campaign.workspaceId,
    organizationId: campaign.organizationId,
    eventType: 'ads.campaign.launch',
    aggregateType: 'AdCampaign',
    aggregateId: campaign.id,
    idempotencyKey: `ads.campaign.launch:${campaign.id}`,
    payload: {
      campaignId: campaign.id,
      workspaceId: campaign.workspaceId,
      organizationId: campaign.organizationId,
      platform: campaign.platform,
      ...(campaign.integrationId ? { integrationId: campaign.integrationId } : {}),
      name: campaign.name,
      objective: campaign.objective,
      currency: campaign.currency,
      dailyBudgetMinor: campaign.dailyBudgetMinor,
      ...(campaign.lifetimeBudgetMinor !== undefined
        ? { lifetimeBudgetMinor: campaign.lifetimeBudgetMinor }
        : {}),
      ...(campaign.maxCpaMinor !== undefined ? { maxCpaMinor: campaign.maxCpaMinor } : {}),
      targetCountries: campaign.targetCountries,
      targeting: campaign.targeting,
      creative: campaign.creative,
      ...(campaign.startAt ? { startAt: campaign.startAt.toISOString() } : {}),
      ...(campaign.endAt ? { endAt: campaign.endAt.toISOString() } : {}),
      ...extraPayload,
    },
  };
}

export function buildCampaignStatusUpdateOutboxEvent(input: {
  campaign: StoredAdCampaign;
  targetStatus: 'ACTIVE' | 'PAUSED';
  reason?: string;
  trigger?: 'manual' | 'cpa_guardrail';
  latestMetrics?: AdCampaignMetrics;
}): EnqueueOutboxEventInput {
  const { campaign, targetStatus, reason, trigger, latestMetrics } = input;
  return {
    workspaceId: campaign.workspaceId,
    organizationId: campaign.organizationId,
    eventType: 'ads.campaign.status_update',
    aggregateType: 'AdCampaign',
    aggregateId: campaign.id,
    payload: {
      campaignId: campaign.id,
      workspaceId: campaign.workspaceId,
      organizationId: campaign.organizationId,
      platform: campaign.platform,
      ...(campaign.externalCampaignId ? { externalCampaignId: campaign.externalCampaignId } : {}),
      targetStatus,
      campaignStatus: campaign.status,
      ...(reason ? { reason } : {}),
      ...(trigger ? { trigger } : {}),
      ...(trigger === 'cpa_guardrail' && campaign.maxCpaMinor !== undefined
        ? { maxCpaMinor: campaign.maxCpaMinor }
        : {}),
      ...(latestMetrics ? { latestMetrics } : {}),
    },
  };
}

export function buildBoostCreative(post: Pick<StoredSocialPost, 'title' | 'caption' | 'mediaUrls'>): AdCreativeInput {
  const rawMediaUrl = post.mediaUrls?.[0]?.trim();
  const mediaUrl =
    rawMediaUrl && rawMediaUrl.length > 0 && rawMediaUrl.length <= 2048 ? rawMediaUrl : undefined;
  return {
    ...(post.title ? { headline: post.title.slice(0, 160) } : {}),
    primaryText: post.caption.slice(0, 2000),
    ...(mediaUrl ? { mediaUrl } : {}),
  };
}
