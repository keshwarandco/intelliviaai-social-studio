import { pathToFileURL } from 'node:url';
import { Queue, type ConnectionOptions, type Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { z } from 'zod';
import { createMongoWorkerRuntimeDeps } from '@intellivia/api/worker-runtime';
import { OutboxPoller, type OutboxStore } from './poller/outbox-poller.js';
import {
  createOmnichannelDispatchWorker,
  OMNICHANNEL_DISPATCH_QUEUE,
  type CreditLedgerLike,
  type DeliveryReceiptRecord,
  type DirectMessageDepsObject,
  type PreflightFn,
} from './queues/omnichannel-dispatch.worker.js';
import {
  createRedisLeaseManager,
  createSocialPublishWorker,
  SOCIAL_PUBLISH_QUEUE,
  type SocialAdapterRegistry,
  type SocialPublishRepo,
} from './queues/social-publish.worker.js';
import type { FetchLike } from './providers/http-client.js';
import {
  createDefaultMessagingAdapters,
  createDefaultSocialAdapters,
  createDefaultWorkerDeps,
  type MessagingCredentialResolver,
} from './providers/registry.js';

export {
  createDefaultMessagingAdapters,
  createDefaultSocialAdapters,
  createDefaultWorkerDeps,
  type MessagingCredentialResolver,
};

export const WORKER_PACKAGE_NAME = '@intellivia/worker';
export const BULLMQ_PREFIX = 'intellivia';

const workerEnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    DEPLOYMENT_MODE: z.enum(['shared', 'dedicated']).default('shared'),
    REDIS_URL: z
      .string()
      .trim()
      .min(1)
      .refine((v) => /^rediss?:\/\//.test(v), 'REDIS_URL must start with redis:// or rediss://')
      .default('redis://127.0.0.1:6379'),
    REDIS_DB: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
      z.coerce.number().int().min(0).max(15).default(2)
    ),
    REDIS_KEY_PREFIX: z.string().trim().min(1).default('intellivia:'),
    WORKER_CONCURRENCY: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() === '' ? NaN : value),
      z.coerce.number().int().min(1).max(64).default(2)
    ),
    OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().min(200).max(60000).default(2000),
    MONGODB_URI: z
      .string()
      .trim()
      .min(1)
      .refine((v) => /^mongodb(\+srv)?:\/\//.test(v), 'MONGODB_URI must start with mongodb:// or mongodb+srv://')
      .optional(),
    VAULT_MASTER_KEY: z
      .string()
      .trim()
      .regex(/^[0-9a-fA-F]{64}$/, 'VAULT_MASTER_KEY must be a 64-character hex string (32 bytes)')
      .optional(),
  })
  .superRefine((data, ctx) => {
    if (data.DEPLOYMENT_MODE === 'shared' && data.WORKER_CONCURRENCY > 2) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['WORKER_CONCURRENCY'],
        message: 'WORKER_CONCURRENCY cannot exceed 2 in shared Lightsail mode',
      });
    }
    if (data.DEPLOYMENT_MODE === 'shared' && data.REDIS_DB !== 2) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['REDIS_DB'],
        message: 'REDIS_DB must be 2 in shared Lightsail mode',
      });
    }
  });

export type WorkerEnv = z.infer<typeof workerEnvSchema>;

export interface ParseWorkerEnvOptions {
  requireMongo?: boolean;
}

/**
 * Parses worker environment variables and enforces Lightsail shared-host concurrency,
 * Redis DB isolation, and standalone Mongo/Vault runtime requirements.
 */
export function parseWorkerEnv(
  rawEnv: Record<string, string | undefined>,
  options: ParseWorkerEnvOptions = {}
): WorkerEnv {
  const result = workerEnvSchema.safeParse(rawEnv);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid worker environment configuration: ${details}`);
  }
  const env = result.data;
  const mongoRequired = options.requireMongo ?? env.NODE_ENV === 'production';
  if (mongoRequired) {
    const missing: string[] = [];
    if (!env.MONGODB_URI) missing.push('MONGODB_URI is required');
    if (!env.VAULT_MASTER_KEY) missing.push('VAULT_MASTER_KEY is required');
    if (!rawEnv.REDIS_KEY_PREFIX?.trim() && env.NODE_ENV === 'production') {
      missing.push('REDIS_KEY_PREFIX is required in production');
    }
    if (missing.length > 0) {
      throw new Error(`Invalid worker environment configuration: ${missing.join('; ')}`);
    }
  }
  return env;
}

export interface RedisConfigClient {
  config(subcommand: 'GET', parameter: string): Promise<unknown>;
}

function extractMaxMemoryPolicy(response: unknown): string | undefined {
  if (Array.isArray(response)) {
    for (let i = 0; i + 1 < response.length; i += 2) {
      if (response[i] === 'maxmemory-policy' && typeof response[i + 1] === 'string') {
        return response[i + 1];
      }
    }
    return undefined;
  }
  if (response && typeof response === 'object' && 'maxmemory-policy' in response) {
    const value = (response as Record<string, unknown>)['maxmemory-policy'];
    return typeof value === 'string' ? value : undefined;
  }
  return undefined;
}

/**
 * Fails closed unless Redis is configured with maxmemory-policy=noeviction so BullMQ
 * keys and job state are never silently evicted under memory pressure.
 */
export async function assertRedisNoEviction(client: RedisConfigClient): Promise<void> {
  const response = await client.config('GET', 'maxmemory-policy');
  const policy = extractMaxMemoryPolicy(response);

  if (!policy) {
    throw new Error('Unable to verify Redis maxmemory-policy; expected "noeviction"');
  }
  if (policy.toLowerCase() !== 'noeviction') {
    throw new Error(
      `Unsafe Redis maxmemory-policy "${policy}": must be "noeviction" to prevent queue eviction`
    );
  }
}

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
}

export interface WorkerRuntimeHandle {
  env: WorkerEnv;
  socialQueue: Queue;
  messagingQueue: Queue;
  socialWorker: Worker;
  messagingWorker: Worker;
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
      });

    const messagingWorker = createOmnichannelDispatchWorker({
      connection,
      concurrency: env.WORKER_CONCURRENCY,
      prefix: bullPrefix,
      deps: defaultMessagingDeps,
    });

    const outboxStore = options.outboxStore ?? mongoDeps?.outboxStore;
    let poller: OutboxPoller | undefined;
    if (outboxStore) {
      poller = new OutboxPoller({
        store: outboxStore,
        queues: {
          [SOCIAL_PUBLISH_QUEUE]: socialQueue,
          [OMNICHANNEL_DISPATCH_QUEUE]: messagingQueue,
        },
      });
      poller.start(env.OUTBOX_POLL_INTERVAL_MS);
    }

    const shutdown = async (): Promise<void> => {
      await poller?.stop();
      await Promise.all([socialWorker.close(), messagingWorker.close()]);
      await Promise.all([socialQueue.close(), messagingQueue.close()]);
      if (ownsRedis) {
        await redis.quit();
      }
      await mongoDisconnect?.();
    };

    return { env, socialQueue, messagingQueue, socialWorker, messagingWorker, poller, shutdown };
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
