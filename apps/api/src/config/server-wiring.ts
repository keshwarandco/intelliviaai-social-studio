import type { IntegrationProvider } from '../models/workspace-integration.model.js';
import type { CreditLedgerLike } from '../modules/ai-studio/claim-guard.js';
import { MongoAiMediaJobStore } from '../modules/ai-studio/ai-media-job.store.js';
import { VideoStudioService } from '../modules/ai-studio/video-studio.service.js';
import { AdsService } from '../modules/ads/ads.service.js';
import { MongoAdsStore } from '../modules/ads/ads.store.js';
import { ConversionsService } from '../modules/conversions/conversions.service.js';
import { MongoConversionEventStore } from '../modules/conversions/conversions.store.js';
import { MongoSocialPostStore } from '../modules/social/social-post.store.js';
import type {
  IntegrationsService,
  PlatformCredentialsProvider,
} from '../modules/integrations/integrations.service.js';
import { createLiveIntegrationProbe } from '../modules/integrations/live-probe.js';
import { LegacyBridgeError, type LegacyChatResponder } from '../modules/legacy-bridge/legacy.errors.js';

export { createLiveIntegrationProbe };

const CHAT_TIMEOUT_MS = 15_000;

export interface RedisStatsClient {
  llen(key: string): Promise<number>;
  zcard(key: string): Promise<number>;
}

export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function compactSecrets(entries: Record<string, string | undefined>): Record<string, string> | null {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(entries)) {
    if (typeof value === 'string' && value.trim().length > 0) {
      result[key] = value.trim();
    }
  }
  return Object.keys(result).length > 0 ? result : null;
}

export function createEnvPlatformCredentials(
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
      case 'runway':
        return compactSecrets({ apiKey: rawEnv.RUNWAY_API_KEY });
      case 'tiktok':
        return compactSecrets({
          clientKey: rawEnv.TIKTOK_CLIENT_KEY,
          clientSecret: rawEnv.TIKTOK_CLIENT_SECRET,
        });
      case 'pinterest':
        return compactSecrets({
          appId: rawEnv.PINTEREST_APP_ID,
          appSecret: rawEnv.PINTEREST_APP_SECRET,
        });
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
          phoneNumberId: rawEnv.WHATSAPP_PHONE_NUMBER_ID ?? rawEnv.META_WHATSAPP_PHONE_NUMBER_ID,
          accessToken: rawEnv.WHATSAPP_ACCESS_TOKEN ?? rawEnv.META_WHATSAPP_ACCESS_TOKEN,
        });
      case 'twilio_sms':
        return compactSecrets({
          accountSid: rawEnv.TWILIO_ACCOUNT_SID,
          authToken: rawEnv.TWILIO_AUTH_TOKEN,
          from: rawEnv.TWILIO_FROM_NUMBER ?? rawEnv.TWILIO_FROM,
          messagingServiceSid: rawEnv.TWILIO_MESSAGING_SERVICE_SID,
        });
      case 'smsgatewayhub_dlt':
        return compactSecrets({
          apiKey: rawEnv.DLT_SMS_API_KEY ?? rawEnv.SMSGATEWAYHUB_API_KEY,
          senderHeader: rawEnv.DLT_SENDER_HEADER ?? rawEnv.DLT_SENDER_ID,
          dltEntityId: rawEnv.DLT_ENTITY_ID,
        });
      case 'msg91_dlt':
        return compactSecrets({
          apiKey: rawEnv.MSG91_API_KEY ?? rawEnv.DLT_SMS_API_KEY,
          senderHeader: rawEnv.DLT_SENDER_HEADER ?? rawEnv.DLT_SENDER_ID,
          dltEntityId: rawEnv.DLT_ENTITY_ID,
        });
      case 'resend_email':
        return compactSecrets({
          apiKey: rawEnv.RESEND_API_KEY,
          fromEmail: rawEnv.RESEND_FROM_EMAIL ?? rawEnv.DEFAULT_FROM_EMAIL,
        });
      default:
        return null;
    }
  };
}

export function createBullMqStatsProvider(
  redis: RedisStatsClient,
  keyPrefix: string
): () => Promise<{ waiting: number; active: number; failed: number }> {
  const prefix = keyPrefix.replace(/:+$/, '') || 'intellivia';
  const queues = ['social-publish', 'omnichannel-dispatch'] as const;

  return async () => {
    try {
      const perQueue = await withTimeout(
        Promise.all(
          queues.map(async (q) => {
            const [waiting, active, failed] = await Promise.all([
              redis.llen(`${prefix}:${q}:wait`),
              redis.llen(`${prefix}:${q}:active`),
              redis.zcard(`${prefix}:${q}:failed`),
            ]);
            return { waiting, active, failed };
          })
        ),
        1500,
        'BullMQ stats query'
      );
      return perQueue.reduce(
        (acc, row) => ({
          waiting: acc.waiting + row.waiting,
          active: acc.active + row.active,
          failed: acc.failed + row.failed,
        }),
        { waiting: 0, active: 0, failed: 0 }
      );
    } catch {
      return { waiting: 0, active: 0, failed: 0 };
    }
  };
}

export function createLegacyChatResponder(options: {
  rawEnv: Record<string, string | undefined>;
  integrationsService: Pick<IntegrationsService, 'resolveProviderCredentials'>;
  fetchImpl?: typeof fetch;
}): LegacyChatResponder {
  const fetchImpl = options.fetchImpl ?? fetch;

  return async ({ messages, workspaceId }) => {
    let anthropicKey = options.rawEnv.ANTHROPIC_API_KEY?.trim();
    let openaiKey = options.rawEnv.OPENAI_API_KEY?.trim();

    if (!anthropicKey && !openaiKey) {
      const anthropicCreds = await options.integrationsService
        .resolveProviderCredentials(workspaceId, 'anthropic')
        .catch(() => null);
      anthropicKey = anthropicCreds?.secrets.apiKey?.trim();
      if (!anthropicKey) {
        const openaiCreds = await options.integrationsService
          .resolveProviderCredentials(workspaceId, 'openai')
          .catch(() => null);
        openaiKey = openaiCreds?.secrets.apiKey?.trim();
      }
    }

    if (anthropicKey) {
      const model = 'claude-3-5-haiku-latest';
      const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': anthropicKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model,
          max_tokens: 600,
          system: 'You are IntelliviaAI assistant. Be concise, helpful, and accurate.',
          messages,
        }),
        signal: AbortSignal.timeout(CHAT_TIMEOUT_MS),
      });
      if (!res.ok) {
        throw new LegacyBridgeError(502, `Chat upstream returned ${res.status}`);
      }
      const json = (await res.json()) as { content?: Array<{ type?: string; text?: string }> };
      const reply = json.content?.find((b) => b.type === 'text')?.text?.trim() ?? '';
      return { reply, model };
    }

    if (openaiKey) {
      const model = 'gpt-4o-mini';
      const res = await fetchImpl('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${openaiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: 'You are IntelliviaAI assistant. Be concise, helpful, and accurate.' },
            ...messages,
          ],
        }),
        signal: AbortSignal.timeout(CHAT_TIMEOUT_MS),
      });
      if (!res.ok) {
        throw new LegacyBridgeError(502, `Chat upstream returned ${res.status}`);
      }
      const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const reply = json.choices?.[0]?.message?.content?.trim() ?? '';
      return { reply, model };
    }

    throw new LegacyBridgeError(503, 'Chat service is not configured');
  };
}

/**
 * Instantiates VideoStudioService backed by MongoAiMediaJobStore for durable
 * Runway `seedance2_5` job status and EU AI Act provenance tracking.
 */
export function createVideoStudioService(options: {
  integrationsService: Pick<IntegrationsService, 'resolveProviderCredentials'>;
  creditLedgerService: CreditLedgerLike;
  fetchImpl?: typeof fetch;
}): VideoStudioService {
  return new VideoStudioService({
    integrationsService: options.integrationsService,
    creditLedgerService: options.creditLedgerService,
    jobStore: new MongoAiMediaJobStore(),
    fetchImpl: options.fetchImpl,
  });
}

/**
 * Instantiates AdsService backed by MongoAdsStore and MongoSocialPostStore.
 * Never connects CreditLedger because paid ad spend bills directly to client ad accounts.
 */
export function createAdsService(options: {
  integrationsService: Pick<
    IntegrationsService,
    'resolveProviderCredentials' | 'resolveCredentialsByIntegrationId' | 'listIntegrations'
  >;
}): AdsService {
  return new AdsService({
    store: new MongoAdsStore(),
    socialPostStore: new MongoSocialPostStore(),
    integrationsService: options.integrationsService,
  });
}

/**
 * Instantiates ConversionsService backed by MongoConversionEventStore for SHA-256 PII
 * CAPI/Enhanced Conversions tracking and outbox dispatch.
 */
export function createConversionsService(options: {
  integrationsService: Pick<
    IntegrationsService,
    'resolveProviderCredentials' | 'resolveCredentialsByIntegrationId' | 'listIntegrations'
  >;
}): ConversionsService {
  return new ConversionsService({
    store: new MongoConversionEventStore(),
    integrationsService: options.integrationsService,
  });
}
