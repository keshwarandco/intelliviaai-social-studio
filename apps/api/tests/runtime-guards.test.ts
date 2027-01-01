import { describe, it, expect, vi } from 'vitest';
import type { Redis } from 'ioredis';
import { parseApiEnv } from '../src/config/env';
import { assertRedisNoEviction } from '../src/config/redis';

describe('runtime startup guards', () => {
  it('rejects startup when VAULT_MASTER_KEY is missing or wrong length', () => {
    expect(() =>
      parseApiEnv({ MONGODB_URI: 'mongodb+srv://user:pass@cluster/intellivia_saas', VAULT_MASTER_KEY: 'short' })
    ).toThrow(/VAULT_MASTER_KEY/);

    expect(() =>
      parseApiEnv({
        MONGODB_URI: 'mongodb+srv://user:pass@cluster/intellivia_saas',
        JWT_SECRET: 'x'.repeat(32),
      })
    ).toThrow(/VAULT_MASTER_KEY/);
  });

  it('defaults REDIS_DB to 2 and WORKER_CONCURRENCY to 2', () => {
    const env = parseApiEnv({
      NODE_ENV: 'production',
      MONGODB_URI: 'mongodb+srv://user:pass@cluster/intellivia_saas',
      JWT_SECRET: 'x'.repeat(32),
      VAULT_MASTER_KEY: 'a'.repeat(64),
    });
    expect(env.REDIS_DB).toBe(2);
    expect(env.REDIS_KEY_PREFIX).toBe('intellivia:');
    expect(env.WORKER_CONCURRENCY).toBe(2);
  });

  it('fails boot if Redis maxmemory-policy is not noeviction', async () => {
    const mockRedis = { config: vi.fn().mockResolvedValue(['maxmemory-policy', 'allkeys-lru']) };
    await expect(assertRedisNoEviction(mockRedis)).rejects.toThrow(/noeviction/i);
  });

  it('passes boot when Redis maxmemory-policy is noeviction', async () => {
    const mockRedis = { config: vi.fn().mockResolvedValue(['maxmemory-policy', 'noeviction']) };
    await expect(assertRedisNoEviction(mockRedis)).resolves.toBeUndefined();
    expect(mockRedis.config).toHaveBeenCalledWith('GET', 'maxmemory-policy');
  });

  it('rejects non-hex VAULT_MASTER_KEY, short JWT_SECRET, missing MONGODB_URI, and WORKER_CONCURRENCY > 2 in shared mode', () => {
    expect(() =>
      parseApiEnv({
        MONGODB_URI: 'mongodb+srv://user:pass@cluster/intellivia_saas',
        JWT_SECRET: 'x'.repeat(32),
        VAULT_MASTER_KEY: 'z'.repeat(64),
      })
    ).toThrow(/VAULT_MASTER_KEY/);

    expect(() =>
      parseApiEnv({
        MONGODB_URI: 'mongodb+srv://user:pass@cluster/intellivia_saas',
        JWT_SECRET: 'short',
        VAULT_MASTER_KEY: 'a'.repeat(64),
      })
    ).toThrow(/JWT_SECRET/);

    expect(() =>
      parseApiEnv({
        JWT_SECRET: 'x'.repeat(32),
        VAULT_MASTER_KEY: 'a'.repeat(64),
      })
    ).toThrow(/MONGODB_URI/);

    expect(() =>
      parseApiEnv({
        MONGODB_URI: 'mongodb+srv://user:pass@cluster/intellivia_saas',
        JWT_SECRET: 'x'.repeat(32),
        VAULT_MASTER_KEY: 'a'.repeat(64),
        WORKER_CONCURRENCY: '4',
      })
    ).toThrow(/WORKER_CONCURRENCY/);

    const dedicated = parseApiEnv({
      MONGODB_URI: 'mongodb+srv://user:pass@cluster/intellivia_saas',
      JWT_SECRET: 'x'.repeat(32),
      VAULT_MASTER_KEY: 'a'.repeat(64),
      DEPLOYMENT_MODE: 'dedicated',
      WORKER_CONCURRENCY: '4',
    });
    expect(dedicated.WORKER_CONCURRENCY).toBe(4);
  });

  it('fails boot if Redis CONFIG GET maxmemory-policy returns an unexpected payload', async () => {
    const mockRedis = { config: vi.fn().mockResolvedValue(null) };
    await expect(assertRedisNoEviction(mockRedis)).rejects.toThrow(/maxmemory-policy/i);
  });

  it('defaults blank REDIS_DB to 2 instead of 0 and rejects out-of-range REDIS_DB', () => {
    const baseEnv = {
      MONGODB_URI: 'mongodb+srv://user:pass@cluster/intellivia_saas',
      JWT_SECRET: 'x'.repeat(32),
      VAULT_MASTER_KEY: 'a'.repeat(64),
    };

    expect(parseApiEnv({ ...baseEnv, REDIS_DB: '' }).REDIS_DB).toBe(2);
    expect(parseApiEnv({ ...baseEnv, REDIS_DB: '   ' }).REDIS_DB).toBe(2);
    expect(() => parseApiEnv({ ...baseEnv, REDIS_DB: '16' })).toThrow(/REDIS_DB/);
    expect(() => parseApiEnv({ ...baseEnv, REDIS_DB: '-1' })).toThrow(/REDIS_DB/);
  });

  it('accepts a real ioredis Redis client type in assertRedisNoEviction', () => {
    const checkAssignable = (client: Redis) => assertRedisNoEviction(client);
    expect(typeof checkAssignable).toBe('function');
  });

  it('rejects whitespace-only JWT_SECRET and non-redis REDIS_URL schemes', () => {
    const baseEnv = {
      MONGODB_URI: 'mongodb+srv://user:pass@cluster/intellivia_saas',
      JWT_SECRET: 'x'.repeat(32),
      VAULT_MASTER_KEY: 'a'.repeat(64),
    };

    expect(() =>
      parseApiEnv({
        ...baseEnv,
        JWT_SECRET: ' '.repeat(32),
      })
    ).toThrow(/JWT_SECRET/);

    expect(() =>
      parseApiEnv({
        ...baseEnv,
        REDIS_URL: 'https://redis.example.com:6379',
      })
    ).toThrow(/REDIS_URL/);

    const tlsRedis = parseApiEnv({
      ...baseEnv,
      REDIS_URL: 'rediss://user:pass@redis.example.com:6380',
    });
    expect(tlsRedis.REDIS_URL).toBe('rediss://user:pass@redis.example.com:6380');
  });
});
