import { pathToFileURL } from 'node:url';
import { Queue, type ConnectionOptions, type Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { z } from 'zod';
import {
  OutboxPoller,
  type OutboxStore,
} from './poller/outbox-poller.js';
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
    REDIS_URL: z.string().trim().min(1).default('redis://127.0.0.1:6379'),
    REDIS_DB: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
      z.coerce.number().int().min(0).max(15).default(2)
    ),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(2),
    OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().min(200).max(60000).default(2000),
  })
  .superRefine((data, ctx) => {
    if (data.DEPLOYMENT_MODE === 'shared' && data.WORKER_CONCURRENCY > 2) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['WORKER_CONCURRENCY'],
        message: 'WORKER_CONCURRENCY cannot exceed 2 in shared Lightsail mode',
      });
    }
  });

export type WorkerEnv = z.infer<typeof workerEnvSchema>;

/**
 * Parses worker environment variables and enforces Lightsail shared-host concurrency limits.
 */
export function parseWorkerEnv(rawEnv: Record<string, string | undefined>): WorkerEnv {
  const result = workerEnvSchema.safeParse(rawEnv);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid worker environment configuration: ${details}`);
  }
  return result.data;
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
 * Boots the BullMQ workers and outbox poller after validating Lightsail concurrency
 * and Redis noeviction guards.
 */
export async function bootWorkerRuntime(
  options: WorkerRuntimeOptions = {}
): Promise<WorkerRuntimeHandle> {
  const env = parseWorkerEnv(options.rawEnv ?? process.env);
  const ownsRedis = !options.redisClient;
  const redis =
    options.redisClient ??
    new Redis(env.REDIS_URL, {
      db: env.REDIS_DB,
      maxRetriesPerRequest: null,
      enableReadyCheck: true,
    });

  await assertRedisNoEviction(redis);

  const connection = redis as unknown as ConnectionOptions;
  const socialQueue = new Queue(SOCIAL_PUBLISH_QUEUE, {
    connection,
    prefix: BULLMQ_PREFIX,
  });
  const messagingQueue = new Queue(OMNICHANNEL_DISPATCH_QUEUE, {
    connection,
    prefix: BULLMQ_PREFIX,
  });

  const leaseManager = createRedisLeaseManager(redis);
  const socialRepo: SocialPublishRepo = {
    ...leaseManager,
    ...(options.socialRepo ?? {}),
  };

  const socialWorker = createSocialPublishWorker({
    connection,
    concurrency: env.WORKER_CONCURRENCY,
    prefix: BULLMQ_PREFIX,
    adapters: options.socialAdapters ?? createDefaultSocialAdapters({ fetchImpl: options.fetchImpl }),
    repo: socialRepo,
  });

  const defaultMessagingDeps: DirectMessageDepsObject =
    options.messagingDeps ??
    createDefaultWorkerDeps({
      fetchImpl: options.fetchImpl,
      rawEnv: options.rawEnv,
      resolveMessagingCredentials: options.resolveMessagingCredentials,
      messagingPreflight: options.messagingPreflight,
      creditLedger: options.creditLedger,
      saveDeliveryReceipt: options.saveDeliveryReceipt,
    });

  const messagingWorker = createOmnichannelDispatchWorker({
    connection,
    concurrency: env.WORKER_CONCURRENCY,
    prefix: BULLMQ_PREFIX,
    deps: defaultMessagingDeps,
  });

  let poller: OutboxPoller | undefined;
  if (options.outboxStore) {
    poller = new OutboxPoller({
      store: options.outboxStore,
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
  };

  return {
    env,
    socialQueue,
    messagingQueue,
    socialWorker,
    messagingWorker,
    poller,
    shutdown,
  };
}

function isMainEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(entry).href;
}

if (isMainEntrypoint()) {
  bootWorkerRuntime()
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
