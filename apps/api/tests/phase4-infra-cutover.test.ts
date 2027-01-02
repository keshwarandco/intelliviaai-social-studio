import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseApiEnv } from '../src/config/env.js';
import { parseRegionUris } from '../src/modules/residency/region-router.js';
import { validateDedicatedCutoverConfig } from '../../../infra/scripts/cutover-verify.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

const BASE_SECRETS = {
  JWT_SECRET: 'dedicated-cluster-jwt-secret-must-be-32-chars!!',
  VAULT_MASTER_KEY: 'a'.repeat(64),
  MONGODB_URI: 'mongodb+srv://prod.example.mongodb.net/intellivia_saas',
};

describe('Phase 4 Dedicated AWS Cluster Infra & Zero-Downtime Cutover Preflight', () => {
  it('enforces shared Lightsail concurrency cap (<=2) while unlocking dedicated ECS worker scaling', () => {
    expect(() =>
      parseApiEnv({
        ...BASE_SECRETS,
        DEPLOYMENT_MODE: 'shared',
        WORKER_CONCURRENCY: '8',
      })
    ).toThrow(/cannot exceed 2/i);

    const dedicated = parseApiEnv({
      ...BASE_SECRETS,
      NODE_ENV: 'production',
      DEPLOYMENT_MODE: 'dedicated',
      WORKER_CONCURRENCY: '16',
      DATA_REGION_STRICT: 'true',
      MONGODB_URI_UK_EU: 'mongodb+srv://uk.example.mongodb.net/intellivia_saas',
      MONGODB_URI_US_CA: 'mongodb+srv://us.example.mongodb.net/intellivia_saas',
      MONGODB_URI_AP_AU: 'mongodb+srv://au.example.mongodb.net/intellivia_saas',
      MONGODB_URI_IN: 'mongodb+srv://in.example.mongodb.net/intellivia_saas',
    });

    expect(dedicated.DEPLOYMENT_MODE).toBe('dedicated');
    expect(dedicated.WORKER_CONCURRENCY).toBe(16);
    expect(dedicated.DATA_REGION_STRICT).toBe(true);
    expect(Object.values(parseRegionUris(dedicated)).every(Boolean)).toBe(true);
  });

  it('validates Dockerfiles, Terraform cluster/noeviction definitions, cutover preflight, and hardening runbook', () => {
    const requiredFiles = [
      'infra/docker/Dockerfile.api',
      'infra/docker/Dockerfile.worker',
      'infra/aws/terraform/variables.tf',
      'infra/aws/terraform/main.tf',
      'infra/aws/terraform/ecs-cluster.tf',
      'infra/aws/terraform/redis-elasticache.tf',
      'infra/aws/terraform/alb-nginx.tf',
      'infra/scripts/cutover-verify.mjs',
      'docs/runbooks/phase4-aws-cutover-and-hardening.md',
    ];

    for (const rel of requiredFiles) {
      expect(existsSync(resolve(REPO_ROOT, rel)), `Missing ${rel}`).toBe(true);
    }

    const apiDockerfile = readFileSync(resolve(REPO_ROOT, 'infra/docker/Dockerfile.api'), 'utf8');
    const workerDockerfile = readFileSync(resolve(REPO_ROOT, 'infra/docker/Dockerfile.worker'), 'utf8');
    expect(apiDockerfile).toContain('FROM node:20-alpine');
    expect(apiDockerfile).toContain('USER node');
    expect(apiDockerfile).toContain('/healthz');
    expect(workerDockerfile).toContain('FROM node:20-alpine');
    expect(workerDockerfile).toContain('USER node');

    const redisTf = readFileSync(resolve(REPO_ROOT, 'infra/aws/terraform/redis-elasticache.tf'), 'utf8');
    expect(redisTf).toContain('maxmemory-policy');
    expect(redisTf).toContain('noeviction');

    const ecsTf = readFileSync(resolve(REPO_ROOT, 'infra/aws/terraform/ecs-cluster.tf'), 'utf8');
    expect(ecsTf).toContain('aws_ecs_service');
    expect(ecsTf).toContain('aws_appautoscaling_target');

    const albTf = readFileSync(resolve(REPO_ROOT, 'infra/aws/terraform/alb-nginx.tf'), 'utf8');
    expect(albTf).toContain('api.intelliviaai.com');
    expect(albTf).toContain('/healthz');

    const runbook = readFileSync(
      resolve(REPO_ROOT, 'docs/runbooks/phase4-aws-cutover-and-hardening.md'),
      'utf8'
    );
    expect(runbook).toContain('bharat-crm-backend');
    expect(runbook).toContain('GDPR');
    expect(runbook).toContain('noeviction');

    const failedCheck = validateDedicatedCutoverConfig({
      ...BASE_SECRETS,
      NODE_ENV: 'production',
      DEPLOYMENT_MODE: 'dedicated',
      REDIS_URL: 'redis://clustercfg.redis.internal:6379',
      DATA_REGION_STRICT: 'true',
      MONGODB_URI_UK_EU: 'mongodb+srv://uk.example.mongodb.net/intellivia_saas',
    });
    expect(failedCheck.ok).toBe(false);
    expect(failedCheck.errors.join(' ')).toMatch(/missing regional mongodb uri/i);

    const passedCheck = validateDedicatedCutoverConfig({
      ...BASE_SECRETS,
      NODE_ENV: 'production',
      DEPLOYMENT_MODE: 'dedicated',
      WORKER_CONCURRENCY: '12',
      REDIS_URL: 'rediss://master.intellivia.cache.amazonaws.com:6379',
      REDIS_DB: '0',
      DATA_REGION_STRICT: 'true',
      MONGODB_URI_UK_EU: 'mongodb+srv://uk.example.mongodb.net/intellivia_saas',
      MONGODB_URI_US_CA: 'mongodb+srv://us.example.mongodb.net/intellivia_saas',
      MONGODB_URI_AP_AU: 'mongodb+srv://au.example.mongodb.net/intellivia_saas',
      MONGODB_URI_IN: 'mongodb+srv://in.example.mongodb.net/intellivia_saas',
      RESEND_INBOUND_WEBHOOK_SECRET: 'resend-prod-secret',
      META_WEBHOOK_APP_SECRET: 'meta-prod-secret',
      STRIPE_SECRET_KEY: 'sk_live_prod',
      RAZORPAY_KEY_ID: 'rzp_live_id',
      RAZORPAY_KEY_SECRET: 'rzp_live_secret',
    });
    expect(passedCheck.ok).toBe(true);
    expect(passedCheck.errors).toEqual([]);
  });
});
