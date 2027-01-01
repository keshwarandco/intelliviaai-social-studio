import { z } from 'zod';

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
    ENABLE_HOURLY_ADS_SYNC: z.string().optional(),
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
