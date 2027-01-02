import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import {
  configureAuthGuard,
  type WorkspaceMembershipRecord,
} from './plugins/auth-guard.js';
import { registerCorsPlugin } from './plugins/cors.js';
import { registerAuthRoutes } from './modules/auth/auth.routes.js';
import type { AuthService } from './modules/auth/auth.service.js';
import { registerIntegrationRoutes } from './modules/integrations/integrations.routes.js';
import type {
  IntegrationsService,
  ProviderProbe,
} from './modules/integrations/integrations.service.js';
import { registerBillingRoutes } from './modules/billing/billing.routes.js';
import type { BillingRouterService } from './modules/billing/billing-router.service.js';
import { registerCatalogRoutes } from './modules/catalog/catalog.routes.js';
import type { BrandKitService } from './modules/catalog/brand-kit.service.js';
import type { SubjectService } from './modules/catalog/subject.service.js';
import { registerComplianceRoutes } from './modules/compliance/compliance.routes.js';
import type { DsarService } from './modules/compliance/dsar.service.js';
import { registerAiStudioRoutes } from './modules/ai-studio/ai-studio.routes.js';
import type { UnifiedAIService } from './modules/ai-studio/unified-ai.service.js';
import type { CreativeStudioService } from './modules/ai-studio/creative-studio.service.js';
import type { VideoStudioService } from './modules/ai-studio/video-studio.service.js';
import { registerSocialRoutes } from './modules/social/social.routes.js';
import type { SocialPostService } from './modules/social/social-post.service.js';
import { registerAdsRoutes } from './modules/ads/ads.routes.js';
import type { AdsService } from './modules/ads/ads.service.js';
import { registerConversionRoutes } from './modules/conversions/conversions.routes.js';
import type { ConversionsService } from './modules/conversions/conversions.service.js';
import { registerMessagingRoutes } from './modules/messaging/messaging.routes.js';
import type { MessagingService } from './modules/messaging/messaging.service.js';
import { registerInboxRoutes } from './modules/inbox/inbox.routes.js';
import type { InboxService } from './modules/inbox/inbox.service.js';
import { registerJourneysRoutes } from './modules/journeys/journeys.routes.js';
import type { JourneysService } from './modules/journeys/journeys.service.js';
import { registerFunnelsRoutes } from './modules/funnels/funnels.routes.js';
import type { FunnelsService } from './modules/funnels/funnels.service.js';
import { registerSeoRoutes } from './modules/seo/seo.routes.js';
import type { SeoService } from './modules/seo/seo.service.js';
import { registerAttributionRoutes } from './modules/attribution/attribution.routes.js';
import type { AttributionService } from './modules/attribution/attribution.service.js';
import { registerMobilePushRoutes } from './modules/mobile-push/mobile-push.routes.js';
import type { MobilePushService } from './modules/mobile-push/mobile-push.service.js';
import { registerMailboxAndResidencyRoutes } from './modules/mailbox-sync/mailbox-sync.routes.js';
import type { MailboxSyncService } from './modules/mailbox-sync/mailbox-sync.service.js';
import type { RegionConnectionRouter } from './modules/residency/region-router.js';
import { registerAgencySplitRoutes } from './modules/billing/agency-split.routes.js';
import type { AgencySplitService } from './modules/billing/agency-split.service.js';
import { registerLegacyRoutes } from './modules/legacy-bridge/legacy.routes.js';
import type { LegacyService } from './modules/legacy-bridge/legacy.service.js';

export interface ApiReadinessResult {
  mongo: boolean;
  redis: boolean;
}

export interface ApiAppDeps {
  jwtSecret: string;
  nodeEnv?: string;
  isProduction?: boolean;
  additionalOrigins?: string | string[];
  webBaseUrl?: string;
  logger?: boolean;
  resolveMembership?: (input: {
    userId: string;
    workspaceId: string;
  }) => Promise<WorkspaceMembershipRecord | null>;
  checkReadiness: () => Promise<ApiReadinessResult>;
  authService: AuthService;
  integrationsService: IntegrationsService;
  integrationProbeFn?: ProviderProbe;
  billingService: BillingRouterService;
  brandKitService: BrandKitService;
  subjectService: SubjectService;
  dsarService: DsarService;
  unifiedAIService: UnifiedAIService;
  creativeStudioService: CreativeStudioService;
  videoStudioService?: VideoStudioService;
  socialPostService: SocialPostService;
  adsService?: AdsService;
  conversionsService?: ConversionsService;
  messagingService: MessagingService;
  inboxService?: InboxService;
  journeysService?: JourneysService;
  funnelsService?: FunnelsService;
  seoService?: SeoService;
  attributionService?: AttributionService;
  mobilePushService?: MobilePushService;
  mailboxSyncService?: MailboxSyncService;
  regionRouter?: RegionConnectionRouter;
  agencySplitService?: AgencySplitService;
  legacyService: LegacyService;
}

/**
 * Builds the Phase 1 Fastify API application with strict CORS, cookie support,
 * fail-closed workspace auth guard, /healthz readiness probe, and all v1 + legacy routes.
 */
export async function buildApiApp(deps: ApiAppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: deps.logger ?? false,
    trustProxy: true,
  });

  await app.register(cookie);

  await registerCorsPlugin(app, {
    nodeEnv: deps.nodeEnv,
    additionalOrigins: deps.additionalOrigins,
    strictOriginPaths: ['/api/chat'],
  });

  configureAuthGuard(app, {
    jwtSecret: deps.jwtSecret,
    resolveMembership: deps.resolveMembership,
  });

  app.get('/healthz', async (_request, reply) => {
    try {
      const readiness = await deps.checkReadiness();
      const ok = readiness.mongo && readiness.redis;
      return await reply.code(ok ? 200 : 503).send({
        status: ok ? 'ok' : 'degraded',
        service: 'intellivia-api',
        mongo: readiness.mongo ? 'up' : 'down',
        redis: readiness.redis ? 'up' : 'down',
      });
    } catch {
      return await reply.code(503).send({
        status: 'degraded',
        service: 'intellivia-api',
        mongo: 'down',
        redis: 'down',
      });
    }
  });

  registerAuthRoutes(app, {
    authService: deps.authService,
    jwtSecret: deps.jwtSecret,
    isProduction: deps.isProduction,
  });

  registerIntegrationRoutes(app, {
    integrationsService: deps.integrationsService,
    probeFn: deps.integrationProbeFn,
  });

  registerBillingRoutes(app, {
    billingService: deps.billingService,
  });

  registerCatalogRoutes(app, {
    brandKitService: deps.brandKitService,
    subjectService: deps.subjectService,
    jwtSecret: deps.jwtSecret,
  });

  registerComplianceRoutes(app, {
    dsarService: deps.dsarService,
  });

  registerAiStudioRoutes(app, {
    unifiedAIService: deps.unifiedAIService,
    creativeStudioService: deps.creativeStudioService,
    videoStudioService: deps.videoStudioService,
    brandKitService: deps.brandKitService,
    subjectService: deps.subjectService,
    webBaseUrl: deps.webBaseUrl,
  });

  registerSocialRoutes(app, {
    socialPostService: deps.socialPostService,
  });

  if (deps.adsService) {
    registerAdsRoutes(app, {
      adsService: deps.adsService,
    });
  }

  if (deps.conversionsService) {
    registerConversionRoutes(app, {
      conversionsService: deps.conversionsService,
    });
  }

  registerMessagingRoutes(app, {
    messagingService: deps.messagingService,
  });

  if (deps.inboxService) {
    registerInboxRoutes(app, {
      inboxService: deps.inboxService,
    });
  }

  if (deps.journeysService) {
    registerJourneysRoutes(app, {
      journeysService: deps.journeysService,
    });
  }

  if (deps.funnelsService) {
    registerFunnelsRoutes(app, {
      funnelsService: deps.funnelsService,
    });
  }

  if (deps.seoService) {
    registerSeoRoutes(app, {
      seoService: deps.seoService,
    });
  }

  if (deps.attributionService) {
    registerAttributionRoutes(app, {
      attributionService: deps.attributionService,
    });
  }

  if (deps.mobilePushService) {
    registerMobilePushRoutes(app, {
      mobilePushService: deps.mobilePushService,
    });
  }

  if (deps.mailboxSyncService || deps.regionRouter) {
    registerMailboxAndResidencyRoutes(app, {
      mailboxSyncService: deps.mailboxSyncService,
      regionRouter: deps.regionRouter,
    });
  }

  if (deps.agencySplitService) {
    registerAgencySplitRoutes(app, {
      agencySplitService: deps.agencySplitService,
    });
  }

  registerLegacyRoutes(app, {
    service: deps.legacyService,
    jwtSecret: deps.jwtSecret,
    nodeEnv: deps.nodeEnv,
    additionalOrigins: deps.additionalOrigins,
  });

  await app.ready();
  return app;
}
