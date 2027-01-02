import { z } from 'zod';

const optionalMongoUri = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z
    .string()
    .trim()
    .refine(
      (value) => /^mongodb(\+srv)?:\/\//.test(value),
      'Regional MONGODB_URI must start with mongodb:// or mongodb+srv://'
    )
    .optional()
);

const apiEnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    DEPLOYMENT_MODE: z.enum(['shared', 'dedicated']).default('shared'),
    MONGODB_URI: z
      .string({ required_error: 'MONGODB_URI is required' })
      .trim()
      .min(1, 'MONGODB_URI is required')
      .refine(
        (value) => /^mongodb(\+srv)?:\/\//.test(value),
        'MONGODB_URI must start with mongodb:// or mongodb+srv://'
      ),
    DATA_REGION_STRICT: z.preprocess(
      (value) => (value === 'true' || value === true ? true : false),
      z.boolean().default(false)
    ),
    MONGODB_URI_UK_EU: optionalMongoUri,
    MONGODB_URI_US_CA: optionalMongoUri,
    MONGODB_URI_AP_AU: optionalMongoUri,
    MONGODB_URI_IN: optionalMongoUri,
    REDIS_URL: z
      .string()
      .trim()
      .min(1)
      .refine(
        (value) => /^rediss?:\/\//.test(value),
        'REDIS_URL must start with redis:// or rediss://'
      )
      .default('redis://127.0.0.1:6379'),
    REDIS_DB: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
      z.coerce.number().int().min(0).max(15).default(2)
    ),
    REDIS_KEY_PREFIX: z.string().trim().min(1).default('intellivia:'),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(2),
    JWT_SECRET: z
      .string({ required_error: 'JWT_SECRET is required' })
      .trim()
      .min(32, 'JWT_SECRET must be at least 32 characters'),
    VAULT_MASTER_KEY: z
      .string({ required_error: 'VAULT_MASTER_KEY is required' })
      .regex(/^[0-9a-fA-F]{64}$/, 'VAULT_MASTER_KEY must be a 64-character hex string (32 bytes)'),
    WEB_BASE_URL: z.string().url().default('https://app.intelliviaai.com'),
    ALLOWED_ORIGINS: z.string().optional(),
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

export type ApiEnv = z.infer<typeof apiEnvSchema>;

export function parseApiEnv(rawEnv: Record<string, string | undefined>): ApiEnv {
  const result = apiEnvSchema.safeParse(rawEnv);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid API environment configuration: ${details}`);
  }
  return result.data;
}
