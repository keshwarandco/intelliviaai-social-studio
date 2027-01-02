import { afterEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  queueClose: vi.fn().mockResolvedValue(undefined),
  queueAdd: vi.fn().mockResolvedValue({ id: 'job-1' }),
  workerClose: vi.fn().mockResolvedValue(undefined),
  pollerDisconnect: vi.fn().mockResolvedValue(undefined),
  findDuePending: vi.fn().mockResolvedValue([]),
  markDispatched: vi.fn().mockResolvedValue(undefined),
  markRetryOrFailed: vi.fn().mockResolvedValue(undefined),
  createMongoDeps: vi.fn(),
}));

vi.mock('bullmq', () => ({
  Queue: vi.fn().mockImplementation(() => ({
    add: mockState.queueAdd,
    close: mockState.queueClose,
  })),
  Worker: vi.fn().mockImplementation(() => ({
    close: mockState.workerClose,
  })),
}));

vi.mock('@intellivia/api/worker-runtime', () => ({
  createMongoWorkerRuntimeDeps: mockState.createMongoDeps,
}));

import { bootWorkerRuntime } from '../src/index.js';

afterEach(() => {
  vi.clearAllMocks();
});

describe('bootWorkerRuntime standalone Mongo/OutboxPoller lifecycle', () => {
  it('wires createMongoWorkerRuntimeDeps, starts OutboxPoller, and disconnects cleanly on shutdown', async () => {
    mockState.createMongoDeps.mockResolvedValue({
      outboxStore: {
        findDuePending: mockState.findDuePending,
        markDispatched: mockState.markDispatched,
        markRetryOrFailed: mockState.markRetryOrFailed,
      },
      socialRepo: {
        getPostSnapshot: vi.fn(),
        markDispatching: vi.fn(),
        saveOutcome: vi.fn(),
        resolveTargetCredentials: vi.fn(),
      },
      adsRepo: {
        loadCampaign: vi.fn(),
        resolveAdCredentials: vi.fn(),
        saveOutcome: vi.fn(),
        listActiveCampaigns: vi.fn().mockResolvedValue([]),
        upsertDailyMetrics: vi.fn(),
        evaluateAutoPause: vi.fn(),
      },
      conversionsRepo: {
        loadConversion: vi.fn(),
        resolveTargetCredentials: vi.fn(),
        saveDeliveryOutcome: vi.fn(),
      },
      journeysRepo: {
        loadJourney: vi.fn(),
        loadEnrollment: vi.fn(),
        loadContact: vi.fn(),
        checkCompliance: vi.fn(),
        sendMessage: vi.fn(),
        callWebhook: vi.fn(),
        createTask: vi.fn(),
        saveEnrollmentState: vi.fn(),
        scheduleNextStep: vi.fn(),
      },
      resolveMessagingCredentials: vi.fn().mockResolvedValue(null),
      messagingPreflight: vi.fn().mockResolvedValue({ allowed: true }),
      creditLedger: { refundReservation: vi.fn(), settleReservation: vi.fn() },
      saveDeliveryReceipt: vi.fn().mockResolvedValue(undefined),
      disconnect: mockState.pollerDisconnect,
    });

    const redisMock = {
      config: vi.fn().mockResolvedValue(['maxmemory-policy', 'noeviction']),
      set: vi.fn().mockResolvedValue('OK'),
      eval: vi.fn().mockResolvedValue(1),
    };

    const runtime = await bootWorkerRuntime({
      standalone: true,
      redisClient: redisMock as never,
      rawEnv: {
        NODE_ENV: 'production',
        DEPLOYMENT_MODE: 'shared',
        REDIS_URL: 'redis://127.0.0.1:6379',
        REDIS_DB: '2',
        REDIS_KEY_PREFIX: 'intellivia:',
        WORKER_CONCURRENCY: '2',
        MONGODB_URI: 'mongodb+srv://user:pass@cluster.mongodb.net/intellivia_saas',
        VAULT_MASTER_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      },
    });

    expect(mockState.createMongoDeps).toHaveBeenCalledTimes(1);
    expect(runtime.poller).toBeDefined();

    expect(mockState.queueAdd).toHaveBeenCalledWith(
      'hourly-ads-metrics-sync',
      {},
      expect.objectContaining({ repeat: { pattern: '0 * * * *' } })
    );

    await runtime.shutdown();
    expect(mockState.workerClose).toHaveBeenCalledTimes(7);
    expect(mockState.queueClose).toHaveBeenCalledTimes(7);
    expect(mockState.pollerDisconnect).toHaveBeenCalledTimes(1);
  });

  it('skips Mongo connection when connectMongo is false for pure mock unit runs', async () => {
    const redisMock = {
      config: vi.fn().mockResolvedValue(['maxmemory-policy', 'noeviction']),
      set: vi.fn().mockResolvedValue('OK'),
      eval: vi.fn().mockResolvedValue(1),
    };

    const runtime = await bootWorkerRuntime({
      connectMongo: false,
      redisClient: redisMock as never,
      rawEnv: {
        NODE_ENV: 'test',
        DEPLOYMENT_MODE: 'shared',
        REDIS_DB: '2',
        WORKER_CONCURRENCY: '2',
      },
    });

    expect(mockState.createMongoDeps).not.toHaveBeenCalled();
    expect(runtime.poller).toBeUndefined();
    await runtime.shutdown();
  });
});
