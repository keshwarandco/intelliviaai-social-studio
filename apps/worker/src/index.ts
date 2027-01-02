import { pathToFileURL } from 'node:url';
import { Queue, type ConnectionOptions, type Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { createMongoWorkerRuntimeDeps } from '@intellivia/api/worker-runtime';
import {
  assertRedisNoEviction,
  parseWorkerEnv,
  type ParseWorkerEnvOptions,
  type RedisConfigClient,
  type WorkerEnv,
} from './env.js';
import { OutboxPoller, type OutboxStore } from './poller/outbox-poller.js';
import {
  createOmnichannelDispatchWorker,
  OMNICHANNEL_DISPATCH_QUEUE,
  type CreditLedgerLike,
  type DeliveryReceiptRecord,
  type DirectMessageDepsObject,
  type PreflightFn,
  type WebPushStatusUpdate,
} from './queues/omnichannel-dispatch.worker.js';
import {
  createRedisLeaseManager,
  createSocialPublishWorker,
  SOCIAL_PUBLISH_QUEUE,
  type SocialAdapterRegistry,
  type SocialPublishRepo,
} from './queues/social-publish.worker.js';
import {
  ADS_DISPATCH_QUEUE,
  createAdsDispatchWorker,
  type AdsDispatchDeps,
} from './queues/ads-dispatch.worker.js';
import {
  ADS_SYNC_QUEUE,
  createAdsSyncWorker,
  type AdsSyncDeps,
} from './queues/ads-sync.worker.js';
import {
  CAPI_DISPATCH_QUEUE,
  createCapiDispatchWorker,
  type CapiDispatchDeps,
} from './queues/capi-dispatch.worker.js';
import {
  createJourneyStepWorker,
  JOURNEY_STEP_QUEUE,
  type JourneyStepDeps,
} from './queues/journey-step.worker.js';
import { bootPhase4WorkerComponents } from './phase4-runtime.js';
import { MAILBOX_SYNC_QUEUE, type MailboxSyncWorkerDeps } from './queues/mailbox-sync.worker.js';
import type { FetchLike } from './providers/http-client.js';
import {
  createDefaultMessagingAdapters,
  createDefaultSocialAdapters,
  createDefaultWorkerDeps,
  type MessagingCredentialResolver,
} from './providers/registry.js';

export {
  assertRedisNoEviction,
  createDefaultMessagingAdapters,
  createDefaultSocialAdapters,
  createDefaultWorkerDeps,
  parseWorkerEnv,
  type MessagingCredentialResolver,
  type ParseWorkerEnvOptions,
  type RedisConfigClient,
  type WorkerEnv,
};

export const WORKER_PACKAGE_NAME = '@intellivia/worker';
export const BULLMQ_PREFIX = 'intellivia';

export interface WorkerRuntimeOptions {
  rawEnv?: Record<string, string | undefined>;
  redisClient?: Redis;
  connectMongo?: boolean;
  standalone?: boolean;
  socialAdapters?: SocialAdapterRegistry;
  socialRepo?: SocialPublishRepo;
  messagingDeps?: DirectMessageDepsObject;
  outboxStore?: OutboxStore;
  fetchImpl?: FetchLike;
  resolveMessagingCredentials?: MessagingCredentialResolver;
  messagingPreflight?: PreflightFn;
  creditLedger?: CreditLedgerLike;
  saveDeliveryReceipt?: (receipt: DeliveryReceiptRecord) => Promise<void>;
  updateWebPushStatus?: (update: WebPushStatusUpdate) => Promise<void>;
  adsRepo?: Omit<AdsDispatchDeps, 'meta' | 'google' | 'linkedin'> & Omit<AdsSyncDeps, 'meta' | 'google' | 'linkedin'>;
  conversionsRepo?: Omit<CapiDispatchDeps, 'metaCapi' | 'googleEnhanced'>;
  journeysRepo?: JourneyStepDeps;
  mailboxRepo?: MailboxSyncWorkerDeps;
}

export interface WorkerRuntimeHandle {
  env: WorkerEnv;
  socialQueue: Queue;
  messagingQueue: Queue;
  adsDispatchQueue: Queue;
  adsSyncQueue: Queue;
  capiDispatchQueue: Queue;
  journeyStepQueue: Queue;
  mailboxSyncQueue: Queue;
  socialWorker: Worker;
  messagingWorker: Worker;
  adsDispatchWorker: Worker;
  adsSyncWorker: Worker;
  capiDispatchWorker: Worker;
  journeyStepWorker: Worker;
  mailboxSyncWorker: Worker;
  poller?: OutboxPoller;
  shutdown: () => Promise<void>;
}

/**
 * Boots the BullMQ workers and outbox poller after validating Lightsail concurrency,
 * Redis noeviction guards, and optional standalone MongoDB/Vault runtime dependencies.
 */
export async function bootWorkerRuntime(
  options: WorkerRuntimeOptions = {}
): Promise<WorkerRuntimeHandle> {
  const rawEnv = options.rawEnv ?? process.env;
  const requireMongo =
    options.connectMongo !== false &&
    Boolean(options.standalone || options.connectMongo === true);
  const env = parseWorkerEnv(rawEnv, { requireMongo });

  const shouldAutoConnectMongo =
    options.connectMongo !== false &&
    (Boolean(options.standalone) ||
      options.connectMongo === true ||
      (!options.outboxStore && Boolean(env.MONGODB_URI && env.VAULT_MASTER_KEY)));

  if (shouldAutoConnectMongo && (!env.MONGODB_URI || !env.VAULT_MASTER_KEY)) {
    throw new Error('MONGODB_URI and VAULT_MASTER_KEY are required when Mongo worker runtime is active');
  }

  const ownsRedis = !options.redisClient;
  const redis =
    options.redisClient ??
    new Redis(env.REDIS_URL, {
      db: env.REDIS_DB,
      maxRetriesPerRequest: null,
      enableReadyCheck: true,
    });

  let mongoDisconnect: (() => Promise<void>) | undefined;
  try {
    await assertRedisNoEviction(redis);

    const mongoDeps = shouldAutoConnectMongo
      ? await createMongoWorkerRuntimeDeps({
          mongodbUri: env.MONGODB_URI!,
          vaultMasterKey: env.VAULT_MASTER_KEY!,
          rawEnv,
          fetchImpl: options.fetchImpl,
        })
      : undefined;
    mongoDisconnect = mongoDeps?.disconnect;

    const bullPrefix = env.REDIS_KEY_PREFIX.replace(/:+$/, '') || BULLMQ_PREFIX;
    const connection = redis as unknown as ConnectionOptions;
    const socialQueue = new Queue(SOCIAL_PUBLISH_QUEUE, { connection, prefix: bullPrefix });
    const messagingQueue = new Queue(OMNICHANNEL_DISPATCH_QUEUE, { connection, prefix: bullPrefix });
    const adsDispatchQueue = new Queue(ADS_DISPATCH_QUEUE, { connection, prefix: bullPrefix });
    const adsSyncQueue = new Queue(ADS_SYNC_QUEUE, { connection, prefix: bullPrefix });
    const capiDispatchQueue = new Queue(CAPI_DISPATCH_QUEUE, { connection, prefix: bullPrefix });
    const journeyStepQueue = new Queue(JOURNEY_STEP_QUEUE, {
      connection,
      prefix: bullPrefix,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: 100,
        removeOnFail: 200,
      },
    });

    const leaseManager = createRedisLeaseManager(redis);
    const socialRepo: SocialPublishRepo = {
      ...leaseManager,
      ...(mongoDeps?.socialRepo ?? {}),
      ...(options.socialRepo ?? {}),
    };

    const socialWorker = createSocialPublishWorker({
      connection,
      concurrency: env.WORKER_CONCURRENCY,
      prefix: bullPrefix,
      adapters: options.socialAdapters ?? createDefaultSocialAdapters({ fetchImpl: options.fetchImpl }),
      repo: socialRepo,
    });

    const defaultMessagingDeps: DirectMessageDepsObject =
      options.messagingDeps ??
      createDefaultWorkerDeps({
        fetchImpl: options.fetchImpl,
        rawEnv,
        resolveMessagingCredentials:
          options.resolveMessagingCredentials ?? mongoDeps?.resolveMessagingCredentials,
        messagingPreflight: options.messagingPreflight ?? mongoDeps?.messagingPreflight,
        creditLedger: options.creditLedger ?? mongoDeps?.creditLedger,
        saveDeliveryReceipt: options.saveDeliveryReceipt ?? mongoDeps?.saveDeliveryReceipt,
        updateWebPushStatus: options.updateWebPushStatus ?? mongoDeps?.updateWebPushStatus,
      });

    const messagingWorker = createOmnichannelDispatchWorker({
      connection,
      concurrency: env.WORKER_CONCURRENCY,
      prefix: bullPrefix,
      deps: defaultMessagingDeps,
    });

    const adsRepo = options.adsRepo ?? mongoDeps?.adsRepo;
    const conversionsRepo = options.conversionsRepo ?? mongoDeps?.conversionsRepo;
    const failMissingRepo = async (): Promise<never> => {
      throw new Error('Phase 2 Mongo ads/conversions runtime repository is not configured');
    };
    const adsDispatchWorker = createAdsDispatchWorker({
      connection,
      concurrency: env.WORKER_CONCURRENCY,
      prefix: bullPrefix,
      deps: adsRepo ?? {
        loadCampaign: failMissingRepo,
        resolveAdCredentials: failMissingRepo,
        saveOutcome: failMissingRepo,
      },
    });
    const adsSyncWorker = createAdsSyncWorker({
      connection,
      concurrency: 1,
      prefix: bullPrefix,
      deps: adsRepo ?? {
        listActiveCampaigns: async () => [],
        resolveAdCredentials: failMissingRepo,
        upsertDailyMetrics: failMissingRepo,
        evaluateAutoPause: async () => ({ paused: false }),
      },
    });
    const capiDispatchWorker = createCapiDispatchWorker({
      connection,
      concurrency: env.WORKER_CONCURRENCY,
      prefix: bullPrefix,
      deps: conversionsRepo ?? {
        loadConversion: failMissingRepo,
        resolveTargetCredentials: failMissingRepo,
        saveDeliveryOutcome: failMissingRepo,
      },
    });
    const journeysRepo = options.journeysRepo ?? mongoDeps?.journeysRepo;
    const journeyStepWorker = createJourneyStepWorker({
      connection,
      concurrency: env.WORKER_CONCURRENCY,
      prefix: bullPrefix,
      deps: journeysRepo ?? {
        loadJourney: failMissingRepo,
        loadEnrollment: failMissingRepo,
        loadContact: failMissingRepo,
        checkCompliance: failMissingRepo,
        sendMessage: failMissingRepo,
        callWebhook: failMissingRepo,
        createTask: failMissingRepo,
        saveEnrollmentState: failMissingRepo,
        scheduleNextStep: failMissingRepo,
      },
    });
    const { mailboxSyncQueue, mailboxSyncWorker } = bootPhase4WorkerComponents({
      connection, concurrency: env.WORKER_CONCURRENCY, prefix: bullPrefix, mailboxRepo: options.mailboxRepo ?? mongoDeps?.mailboxRepo,
    });

    if (adsRepo && rawEnv.ENABLE_HOURLY_ADS_SYNC !== 'false') {
      await adsSyncQueue.add(
        'hourly-ads-metrics-sync',
        {},
        {
          jobId: 'hourly_ads_metrics_sync',
          repeat: { pattern: '0 * * * *' },
          removeOnComplete: 24,
          removeOnFail: 48,
        }
      );
    }

    const outboxStore = options.outboxStore ?? mongoDeps?.outboxStore;
    let poller: OutboxPoller | undefined;
    if (outboxStore) {
      poller = new OutboxPoller({
        store: outboxStore,
        queues: {
          [SOCIAL_PUBLISH_QUEUE]: socialQueue,
          [OMNICHANNEL_DISPATCH_QUEUE]: messagingQueue,
          [ADS_DISPATCH_QUEUE]: adsDispatchQueue,
          [CAPI_DISPATCH_QUEUE]: capiDispatchQueue,
          [JOURNEY_STEP_QUEUE]: journeyStepQueue,
          [MAILBOX_SYNC_QUEUE]: mailboxSyncQueue,
        },
      });
      poller.start(env.OUTBOX_POLL_INTERVAL_MS);
    }

    const shutdown = async (): Promise<void> => {
      await poller?.stop();
      await Promise.all([
        socialWorker.close(), messagingWorker.close(), adsDispatchWorker.close(),
        adsSyncWorker.close(), capiDispatchWorker.close(), journeyStepWorker.close(), mailboxSyncWorker.close(),
      ]);
      await Promise.all([
        socialQueue.close(), messagingQueue.close(), adsDispatchQueue.close(),
        adsSyncQueue.close(), capiDispatchQueue.close(), journeyStepQueue.close(), mailboxSyncQueue.close(),
      ]);
      if (ownsRedis) {
        await redis.quit();
      }
      await mongoDisconnect?.();
    };

    return {
      env,
      socialQueue,
      messagingQueue,
      adsDispatchQueue,
      adsSyncQueue,
      capiDispatchQueue,
      journeyStepQueue,
      mailboxSyncQueue,
      socialWorker,
      messagingWorker,
      adsDispatchWorker,
      adsSyncWorker,
      capiDispatchWorker,
      journeyStepWorker,
      mailboxSyncWorker,
      poller,
      shutdown,
    };
  } catch (err) {
    await mongoDisconnect?.().catch(() => undefined);
    if (ownsRedis) {
      redis.disconnect();
    }
    throw err;
  }
}

function isMainEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(entry).href;
}

if (isMainEntrypoint()) {
  bootWorkerRuntime({ standalone: true })
    .then((runtime) => {
      const handleSignal = () => {
        void runtime.shutdown().finally(() => process.exit(0));
      };
      process.on('SIGTERM', handleSignal);
      process.on('SIGINT', handleSignal);
    })
    .catch((err) => {
      console.error('[worker] Boot failed:', err);
      process.exit(1);
    });
}
