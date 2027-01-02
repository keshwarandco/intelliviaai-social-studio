import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import { Redis } from 'ioredis';
import type { FastifyInstance } from 'fastify';
import { buildApiApp } from './app.js';
import { parseApiEnv, type ApiEnv } from './config/env.js';
import { assertRedisNoEviction, type RedisConfigClient } from './config/redis.js';
import {
  createAdsService,
  createAttributionService,
  createBullMqStatsProvider,
  createConversionsService,
  createEnvPlatformCredentials,
  createFunnelsService,
  createInboxService,
  createJourneysService,
  createLegacyChatResponder,
  createLiveIntegrationProbe,
  createSeoService,
  createVideoStudioService,
  withTimeout,
  type RedisStatsClient,
} from './config/server-wiring.js';
import {
  createAgencySplitService,
  createMailboxSyncService,
  createMobilePushService,
  createRegionConnectionRouter,
} from './config/server-phase4-wiring.js';
import { AuthService } from './modules/auth/auth.service.js';
import { IntegrationsService } from './modules/integrations/integrations.service.js';
import { CreditLedgerService } from './modules/billing/credit-ledger.service.js';
import { BillingRouterService } from './modules/billing/billing-router.service.js';
import { BrandKitService } from './modules/catalog/brand-kit.service.js';
import { SubjectService } from './modules/catalog/subject.service.js';
import { DsarService } from './modules/compliance/dsar.service.js';
import { UnifiedAIService } from './modules/ai-studio/unified-ai.service.js';
import { CreativeStudioService } from './modules/ai-studio/creative-studio.service.js';
import { SocialPostService } from './modules/social/social-post.service.js';
import { MessagingService } from './modules/messaging/messaging.service.js';
import { LegacyService } from './modules/legacy-bridge/legacy.service.js';

const DEFAULT_REDIS_TIMEOUT_MS = 2500;

export interface ApiRedisClient extends RedisConfigClient, RedisStatsClient {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  ping(): Promise<string>;
  quit(): Promise<unknown>;
  disconnect(): void;
}

export interface StartApiServerOptions {
  createRedisClient?: (env: ApiEnv) => ApiRedisClient;
  redisTimeoutMs?: number;
}

export interface ApiServerHandle {
  app: FastifyInstance;
  env: ApiEnv;
  shutdown: () => Promise<void>;
}

function createDefaultRedisClient(env: ApiEnv): ApiRedisClient {
  return new Redis(env.REDIS_URL, {
    db: env.REDIS_DB,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 3000,
    commandTimeout: 2000,
    retryStrategy: (times: number) => (times <= 2 ? 200 : null),
  });
}

/**
 * Connects MongoDB and Redis (verifying maxmemory-policy=noeviction), instantiates
 * production services, and starts the Fastify API server.
 */
export async function startApiServer(
  rawEnv: Record<string, string | undefined> = process.env,
  options: StartApiServerOptions = {}
): Promise<ApiServerHandle> {
  const env = parseApiEnv(rawEnv);
  const redisTimeoutMs = options.redisTimeoutMs ?? DEFAULT_REDIS_TIMEOUT_MS;
  const redis = (options.createRedisClient ?? createDefaultRedisClient)(env);
  redis.on('error', () => undefined);

  try {
    await withTimeout(assertRedisNoEviction(redis), redisTimeoutMs, 'Redis noeviction check');
    await mongoose.connect(env.MONGODB_URI);

    const liveProbe = createLiveIntegrationProbe();
    const integrationsService = new IntegrationsService({
      vaultMasterKey: env.VAULT_MASTER_KEY,
      getPlatformCredentials: createEnvPlatformCredentials(rawEnv),
      defaultProbe: liveProbe,
    });
    const creditLedger = new CreditLedgerService();
    const attributionService = createAttributionService();
    const conversionsService = createConversionsService({
      integrationsService,
      recordAttributionTouchpoint: (input) => attributionService.recordTouchpoint(input),
    });
    const brandKitService = new BrandKitService();
    const subjectService = new SubjectService();
    const unifiedAIService = new UnifiedAIService({
      integrationsService,
      creditLedgerService: creditLedger,
    });
    const messagingService = new MessagingService({
      creditLedger,
      integrationsService,
    });
    const mobilePushService = createMobilePushService({ rawEnv });
    const inboxService = createInboxService({
      rawEnv,
      integrationsService,
      messagingService,
      unifiedAIService,
      brandKitService,
      subjectService,
      notifyTeamPush: (alert) => mobilePushService.notifyInboxTeamAlert(alert),
    });
    const mailboxSyncService = createMailboxSyncService({
      vaultMasterKey: env.VAULT_MASTER_KEY,
      rawEnv,
      notifyTeamPush: (alert) => mobilePushService.notifyInboxTeamAlert(alert),
    });
    const regionRouter = createRegionConnectionRouter(rawEnv, env.MONGODB_URI);

    const app = await buildApiApp({
      jwtSecret: env.JWT_SECRET,
      nodeEnv: env.NODE_ENV,
      isProduction: env.NODE_ENV === 'production',
      additionalOrigins: env.ALLOWED_ORIGINS,
      webBaseUrl: env.WEB_BASE_URL,
      logger: env.NODE_ENV !== 'test',
      checkReadiness: async () => {
        const mongoReady = mongoose.connection.readyState === 1;
        let redisReady = false;
        try {
          redisReady = (await withTimeout(redis.ping(), redisTimeoutMs, 'Redis ping')) === 'PONG';
        } catch {
          redisReady = false;
        }
        return { mongo: mongoReady, redis: redisReady };
      },
      authService: new AuthService({ jwtSecret: env.JWT_SECRET }),
      integrationsService,
      integrationProbeFn: liveProbe,
      billingService: new BillingRouterService({
        creditLedger,
        stripeSecretKey: rawEnv.STRIPE_SECRET_KEY,
        stripeWebhookSecret: rawEnv.STRIPE_WEBHOOK_SECRET,
        razorpayKeyId: rawEnv.RAZORPAY_KEY_ID,
        razorpayKeySecret: rawEnv.RAZORPAY_KEY_SECRET,
        razorpayWebhookSecret: rawEnv.RAZORPAY_WEBHOOK_SECRET,
        indiaSupplierStateCode: rawEnv.INDIA_SUPPLIER_STATE_CODE,
        webBaseUrl: env.WEB_BASE_URL,
        conversionsService,
      }),
      brandKitService,
      subjectService,
      dsarService: new DsarService(),
      unifiedAIService,
      creativeStudioService: new CreativeStudioService({
        integrationsService,
        creditLedgerService: creditLedger,
        r2Config: {
          accountId: rawEnv.R2_ACCOUNT_ID,
          accessKeyId: rawEnv.R2_ACCESS_KEY_ID,
          secretAccessKey: rawEnv.R2_SECRET_ACCESS_KEY,
          bucket: rawEnv.R2_BUCKET,
          publicBaseUrl: rawEnv.R2_PUBLIC_BASE_URL,
        },
      }),
      videoStudioService: createVideoStudioService({
        integrationsService,
        creditLedgerService: creditLedger,
      }),
      socialPostService: new SocialPostService(),
      adsService: createAdsService({ integrationsService }),
      conversionsService,
      messagingService,
      inboxService,
      journeysService: createJourneysService(),
      funnelsService: createFunnelsService({
        rawEnv,
        integrationsService,
        conversionsService,
        recordAttributionTouchpoint: (input) => attributionService.recordTouchpoint(input),
        contactLinkSecret: env.JWT_SECRET,
      }),
      seoService: createSeoService({
        integrationsService,
        unifiedAIService,
        brandKitService,
        subjectService,
        webBaseUrl: env.WEB_BASE_URL,
        contactLinkSecret: env.JWT_SECRET,
      }),
      attributionService,
      mobilePushService,
      mailboxSyncService,
      regionRouter,
      agencySplitService: createAgencySplitService({
        rawEnv,
        webBaseUrl: env.WEB_BASE_URL,
      }),
      legacyService: new LegacyService({
        jwtSecret: env.JWT_SECRET,
        chatResponder: createLegacyChatResponder({ rawEnv, integrationsService }),
        bullMqStatsProvider: createBullMqStatsProvider(redis, env.REDIS_KEY_PREFIX),
      }),
    });

    await app.listen({ port: env.PORT, host: '0.0.0.0' });

    let shuttingDown = false;
    const shutdown = async (): Promise<void> => {
      if (shuttingDown) return;
      shuttingDown = true;
      await app.close();
      await mongoose.disconnect();
      await withTimeout(redis.quit(), 1000, 'Redis quit').catch(() => redis.disconnect());
    };

    return { app, env, shutdown };
  } catch (err) {
    await mongoose.disconnect().catch(() => undefined);
    redis.disconnect();
    throw err;
  }
}

function isMainEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(entry).href;
}

if (isMainEntrypoint()) {
  startApiServer()
    .then((handle) => {
      const onSignal = () => {
        void handle.shutdown().finally(() => process.exit(0));
      };
      process.on('SIGTERM', onSignal);
      process.on('SIGINT', onSignal);
    })
    .catch((err) => {
      console.error('[api] Boot failed:', err);
      process.exit(1);
    });
}
