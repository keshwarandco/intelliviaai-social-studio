import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import { Redis } from 'ioredis';
import type { FastifyInstance } from 'fastify';
import { buildApiApp } from './app.js';
import { parseApiEnv, type ApiEnv } from './config/env.js';
import { assertRedisNoEviction } from './config/redis.js';
import type { IntegrationProvider } from './models/workspace-integration.model.js';
import { AuthService } from './modules/auth/auth.service.js';
import {
  IntegrationsService,
  type PlatformCredentialsProvider,
} from './modules/integrations/integrations.service.js';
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

function compactSecrets(entries: Record<string, string | undefined>): Record<string, string> | null {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(entries)) {
    if (typeof value === 'string' && value.trim().length > 0) {
      result[key] = value.trim();
    }
  }
  return Object.keys(result).length > 0 ? result : null;
}

function createEnvPlatformCredentials(
  rawEnv: Record<string, string | undefined>
): PlatformCredentialsProvider {
  return (provider: IntegrationProvider) => {
    switch (provider) {
      case 'openai':
        return compactSecrets({ apiKey: rawEnv.OPENAI_API_KEY });
      case 'google_gemini':
        return compactSecrets({ apiKey: rawEnv.GEMINI_API_KEY });
      case 'anthropic':
        return compactSecrets({ apiKey: rawEnv.ANTHROPIC_API_KEY });
      case 'meta':
        return compactSecrets({ appId: rawEnv.META_APP_ID, appSecret: rawEnv.META_APP_SECRET });
      case 'linkedin':
        return compactSecrets({
          clientId: rawEnv.LINKEDIN_CLIENT_ID,
          clientSecret: rawEnv.LINKEDIN_CLIENT_SECRET,
        });
      case 'google_business':
      case 'youtube':
        return compactSecrets({
          clientId: rawEnv.GOOGLE_CLIENT_ID,
          clientSecret: rawEnv.GOOGLE_CLIENT_SECRET,
        });
      case 'x_twitter':
        return compactSecrets({
          clientId: rawEnv.X_CLIENT_ID,
          clientSecret: rawEnv.X_CLIENT_SECRET,
        });
      case 'meta_whatsapp_cloud':
        return compactSecrets({
          phoneNumberId: rawEnv.WHATSAPP_PHONE_NUMBER_ID,
          accessToken: rawEnv.WHATSAPP_ACCESS_TOKEN,
        });
      case 'twilio_sms':
        return compactSecrets({
          accountSid: rawEnv.TWILIO_ACCOUNT_SID,
          authToken: rawEnv.TWILIO_AUTH_TOKEN,
          fromNumber: rawEnv.TWILIO_FROM_NUMBER,
        });
      case 'smsgatewayhub_dlt':
      case 'msg91_dlt':
        return compactSecrets({
          senderId: rawEnv.DLT_SENDER_ID,
          entityId: rawEnv.DLT_ENTITY_ID,
        });
      case 'resend_email':
        return compactSecrets({ apiKey: rawEnv.RESEND_API_KEY });
      default:
        return null;
    }
  };
}

export interface ApiServerHandle {
  app: FastifyInstance;
  env: ApiEnv;
  shutdown: () => Promise<void>;
}

/**
 * Connects MongoDB and Redis (verifying maxmemory-policy=noeviction), instantiates
 * production services, and starts the Fastify API server.
 */
export async function startApiServer(
  rawEnv: Record<string, string | undefined> = process.env
): Promise<ApiServerHandle> {
  const env = parseApiEnv(rawEnv);

  const redis = new Redis(env.REDIS_URL, {
    db: env.REDIS_DB,
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  });

  try {
    await assertRedisNoEviction(redis);
    await mongoose.connect(env.MONGODB_URI);

    const integrationsService = new IntegrationsService({
      vaultMasterKey: env.VAULT_MASTER_KEY,
      getPlatformCredentials: createEnvPlatformCredentials(rawEnv),
    });
    const creditLedger = new CreditLedgerService();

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
          redisReady = (await redis.ping()) === 'PONG';
        } catch {
          redisReady = false;
        }
        return { mongo: mongoReady, redis: redisReady };
      },
      authService: new AuthService({ jwtSecret: env.JWT_SECRET }),
      integrationsService,
      billingService: new BillingRouterService({
        creditLedger,
        stripeSecretKey: rawEnv.STRIPE_SECRET_KEY,
        stripeWebhookSecret: rawEnv.STRIPE_WEBHOOK_SECRET,
        razorpayKeyId: rawEnv.RAZORPAY_KEY_ID,
        razorpayKeySecret: rawEnv.RAZORPAY_KEY_SECRET,
        razorpayWebhookSecret: rawEnv.RAZORPAY_WEBHOOK_SECRET,
        indiaSupplierStateCode: rawEnv.INDIA_SUPPLIER_STATE_CODE,
        webBaseUrl: env.WEB_BASE_URL,
      }),
      brandKitService: new BrandKitService(),
      subjectService: new SubjectService(),
      dsarService: new DsarService(),
      unifiedAIService: new UnifiedAIService({
        integrationsService,
        creditLedgerService: creditLedger,
      }),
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
      socialPostService: new SocialPostService(),
      messagingService: new MessagingService({
        creditLedger,
        integrationsService,
      }),
      legacyService: new LegacyService({ jwtSecret: env.JWT_SECRET }),
    });

    await app.listen({ port: env.PORT, host: '0.0.0.0' });

    let shuttingDown = false;
    const shutdown = async (): Promise<void> => {
      if (shuttingDown) return;
      shuttingDown = true;
      await app.close();
      await mongoose.disconnect();
      await redis.quit();
    };

    return { app, env, shutdown };
  } catch (err) {
    await mongoose.disconnect().catch(() => undefined);
    await redis.quit().catch(() => undefined);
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
