import type { ConversionsService } from '../modules/conversions/conversions.service.js';
import {
  createCalendarBookingClient,
  createCompositeDomainProvider,
} from '../modules/funnels/domains.providers.js';
import {
  FunnelsService,
  type FunnelAttributionTouchpointInput,
} from '../modules/funnels/funnels.service.js';
import type { IntegrationsService } from '../modules/integrations/integrations.service.js';
import { JourneysService } from '../modules/journeys/journeys.service.js';

/**
 * Instantiates JourneysService backed by MongoJourneysStore and durable transactional outbox.
 */
export function createJourneysService(): JourneysService {
  return new JourneysService();
}

/**
 * Instantiates FunnelsService with Cloudflare for SaaS / Vercel Domains providers,
 * Cal.com / Google Calendar booking client, Turnstile verification, and optional
 * Conversions + Attribution touchpoint hooks.
 */
export function createFunnelsService(options: {
  rawEnv: Record<string, string | undefined>;
  integrationsService: Pick<IntegrationsService, 'resolveProviderCredentials'>;
  conversionsService?: Pick<ConversionsService, 'recordAndQueueConversion'>;
  recordAttributionTouchpoint?: (input: FunnelAttributionTouchpointInput) => Promise<unknown>;
  fetchImpl?: typeof fetch;
}): FunnelsService {
  const domainProvider = createCompositeDomainProvider({
    cloudflareApiToken: options.rawEnv.CLOUDFLARE_API_TOKEN,
    cloudflareZoneId: options.rawEnv.CLOUDFLARE_ZONE_ID,
    cloudflareCnameTarget: options.rawEnv.CLOUDFLARE_SAAS_CNAME_TARGET,
    vercelToken: options.rawEnv.VERCEL_TOKEN,
    vercelProjectId: options.rawEnv.VERCEL_PROJECT_ID,
    vercelTeamId: options.rawEnv.VERCEL_TEAM_ID,
    vercelCnameTarget: options.rawEnv.VERCEL_CNAME_TARGET,
    fetchImpl: options.fetchImpl,
  });

  const bookingClient = createCalendarBookingClient({
    integrationsService: options.integrationsService,
    fetchImpl: options.fetchImpl,
  });

  return new FunnelsService({
    domainProvider,
    bookingClient,
    turnstileSecretKey: options.rawEnv.TURNSTILE_SECRET_KEY,
    fetchImpl: options.fetchImpl,
    recordAttributionTouchpoint: options.recordAttributionTouchpoint,
    ...(options.conversionsService
      ? {
          recordConversionEvent: async (input) => {
            const res = await options.conversionsService!.recordAndQueueConversion(
              { workspaceId: input.workspaceId, organizationId: input.organizationId },
              {
                idempotencyKey: input.idempotencyKey,
                source: input.source,
                eventName: input.eventName,
                valueMinor: input.valueMinor,
                currency: input.currency,
                contactId: input.contactId,
                adCampaignId: input.adCampaignId,
                email: input.email,
                phone: input.phone,
                firstName: input.firstName,
                lastName: input.lastName,
                country: input.country,
                fbp: input.fbp,
                fbc: input.fbc,
                gclid: input.gclid,
                eventSourceUrl: input.eventSourceUrl,
              }
            );
            return { conversionId: res.conversion.id };
          },
        }
      : {}),
  });
}
