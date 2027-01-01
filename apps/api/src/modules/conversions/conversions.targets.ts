import { CAPI_DESTINATIONS, type CapiDestination } from '@intellivia/shared';
import type { IntegrationProvider } from '../../models/workspace-integration.model.js';
import {
  IntegrationError,
  type PublicWorkspaceIntegration,
  type ResolvedProviderCredentials,
} from '../integrations/integrations.service.js';
import { ConversionsError } from './conversions.store.js';

export interface ConversionsIntegrationsPort {
  listIntegrations(
    workspaceId: string,
    options?: { provider?: IntegrationProvider }
  ): Promise<PublicWorkspaceIntegration[]>;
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
}

export interface ResolvedCapiTarget {
  destination: CapiDestination;
  integrationId: string;
  pixelId?: string;
  customerId?: string;
  conversionActionId?: string;
}

function firstNonEmpty(...values: Array<string | undefined>): string | undefined {
  for (const val of values) {
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

async function resolveIntegrationSecrets(
  integrationsService: ConversionsIntegrationsPort,
  workspaceId: string,
  integrationId: string,
  provider: IntegrationProvider
): Promise<Record<string, string> | null> {
  try {
    const resolved = integrationsService.resolveCredentialsByIntegrationId
      ? await integrationsService.resolveCredentialsByIntegrationId(
          workspaceId,
          integrationId,
          { allowPlatformFallback: false }
        )
      : await integrationsService.resolveProviderCredentials(workspaceId, provider, {
          allowPlatformFallback: false,
        });
    return resolved.secrets;
  } catch (err) {
    if (err instanceof IntegrationError && (err.statusCode === 404 || err.statusCode === 503)) {
      return null;
    }
    throw err;
  }
}

async function resolveConfiguredTarget(
  integrationsService: ConversionsIntegrationsPort,
  workspaceId: string,
  destination: CapiDestination
): Promise<ResolvedCapiTarget | null> {
  const provider: IntegrationProvider =
    destination === 'meta_capi' ? 'meta_ads' : 'google_ads';
  const candidates = await integrationsService.listIntegrations(workspaceId, { provider });
  const active = candidates.filter((item) => item.status === 'active');

  for (const integration of active) {
    const secrets = await resolveIntegrationSecrets(
      integrationsService,
      workspaceId,
      integration.id,
      provider
    );
    if (!secrets) continue;

    if (destination === 'meta_capi') {
      const pixelId = firstNonEmpty(
        secrets.pixelId,
        secrets.metaPixelId,
        integration.metadata?.pixelId,
        integration.metadata?.metaPixelId
      );
      const capiToken = firstNonEmpty(secrets.capiAccessToken, secrets.accessToken);
      if (pixelId && capiToken) {
        return { destination, integrationId: integration.id, pixelId };
      }
    } else {
      const customerId = firstNonEmpty(
        secrets.customerId,
        integration.metadata?.customerId,
        integration.accountExternalId
      );
      const conversionActionId = firstNonEmpty(
        secrets.conversionActionId,
        secrets.conversionAction,
        integration.metadata?.conversionActionId,
        integration.metadata?.conversionAction
      );
      const hasAuth = firstNonEmpty(
        secrets.refreshToken,
        secrets.accessToken,
        secrets.developerToken
      );
      if (customerId && conversionActionId && hasAuth) {
        return { destination, integrationId: integration.id, customerId, conversionActionId };
      }
    }
  }

  return null;
}

/**
 * Resolves configured active CAPI destination targets (`meta_capi`, `google_enhanced_conversions`)
 * without exposing encrypted secret tokens. Fails with 412 when explicitly requested
 * destinations lack active configured credentials.
 */
export async function resolveCapiTargets(
  integrationsService: ConversionsIntegrationsPort,
  workspaceId: string,
  requested?: CapiDestination[]
): Promise<ResolvedCapiTarget[]> {
  const uniqueRequested = requested ? [...new Set(requested)] : [...CAPI_DESTINATIONS];
  const resolved = await Promise.all(
    uniqueRequested.map((dest) => resolveConfiguredTarget(integrationsService, workspaceId, dest))
  );

  if (requested) {
    const missing = uniqueRequested.filter((_, idx) => !resolved[idx]);
    if (missing.length > 0) {
      throw new ConversionsError(
        412,
        `Active integration credentials are not configured for destination(s): ${missing.join(', ')}`,
        'INTEGRATION_NOT_CONFIGURED'
      );
    }
  }

  return resolved.filter((target): target is ResolvedCapiTarget => target !== null);
}
