import { Worker, type ConnectionOptions, type Job } from 'bullmq';
import { randomUUID } from 'node:crypto';
import type { PublicationState } from '@intellivia/shared';

export const SOCIAL_PUBLISH_QUEUE = 'social-publish';
export const DEFAULT_LEASE_TTL_MS = 120_000;

const AMBIGUOUS_ERROR_CODES = new Set([
  'ETIMEDOUT',
  'ECONNABORTED',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'ESOCKETTIMEDOUT',
  'ECONNRESET',
]);

const AMBIGUOUS_HTTP_STATUSES = new Set([502, 503, 504]);

const RELEASE_LEASE_LUA = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
else
  return 0
end
`;

export function buildSocialLeaseKey(postId: string): string {
  return `intellivia:lease:post:${postId}`;
}

export interface SocialTargetJobItem {
  provider: string;
  integrationId: string;
  credentials?: Record<string, string>;
}

export interface SocialDispatchJobData {
  postId: string;
  workspaceId: string;
  organizationId?: string;
  title?: string;
  caption?: string;
  hashtags?: string[];
  mediaUrls?: string[];
  firstComment?: string;
  targets: SocialTargetJobItem[];
  leaseToken?: string;
  reconciliationRequired?: boolean;
}

export interface SocialTargetPublishInput {
  postId: string;
  workspaceId: string;
  provider: string;
  integrationId: string;
  title?: string;
  caption: string;
  mediaUrls: string[];
  credentials: Record<string, string>;
}

export interface SocialProviderAdapter {
  publish(input: SocialTargetPublishInput): Promise<{ externalPostId: string }>;
}

export type SocialAdapterRegistry = Record<string, SocialProviderAdapter>;

export interface SocialTargetResult {
  provider: string;
  integrationId: string;
  status: 'PUBLISHED' | 'FAILED' | 'DELIVERY_UNKNOWN';
  externalPostId?: string;
  error?: string;
}

export interface DispatchOutcome {
  postId: string;
  workspaceId: string;
  leaseToken: string;
  nextState: Extract<PublicationState, 'PUBLISHED' | 'PARTIAL' | 'DELIVERY_UNKNOWN' | 'FAILED'>;
  reconciliationRequired: boolean;
  targetResults: SocialTargetResult[];
}

export interface PersistedSocialTargetSnapshot {
  provider: string;
  integrationId: string;
  status: 'PENDING' | 'DISPATCHING' | 'PUBLISHED' | 'FAILED' | 'DELIVERY_UNKNOWN';
  externalPostId?: string;
  reconciliationRequired?: boolean;
}

export interface PersistedSocialPostSnapshot {
  state?: PublicationState;
  reconciliationRequired?: boolean;
  targets?: PersistedSocialTargetSnapshot[];
}

export interface SocialPublishRepo {
  acquireLease?(postId: string, leaseToken: string, ttlMs: number): Promise<boolean>;
  releaseLease?(postId: string, leaseToken: string): Promise<void>;
  getPostSnapshot?(
    workspaceId: string,
    postId: string
  ): Promise<PersistedSocialPostSnapshot | null>;
  markDispatching?(workspaceId: string, postId: string, leaseToken: string): Promise<void>;
  saveOutcome?(workspaceId: string, postId: string, outcome: DispatchOutcome): Promise<void>;
  resolveTargetCredentials?(
    workspaceId: string,
    integrationId: string,
    provider: string
  ): Promise<Record<string, string> | null>;
}

export interface RedisLeaseClient {
  set(
    key: string,
    value: string,
    expiryMode: 'PX',
    time: number,
    setMode: 'NX'
  ): Promise<string | null>;
  eval(script: string, numkeys: number, ...args: string[]): Promise<unknown>;
}

export function createRedisLeaseManager(
  redis: RedisLeaseClient,
  ttlMs = DEFAULT_LEASE_TTL_MS
): Pick<SocialPublishRepo, 'acquireLease' | 'releaseLease'> {
  return {
    async acquireLease(postId, leaseToken, overrideTtlMs = ttlMs) {
      const result = await redis.set(
        buildSocialLeaseKey(postId),
        leaseToken,
        'PX',
        overrideTtlMs,
        'NX'
      );
      return result === 'OK';
    },
    async releaseLease(postId, leaseToken) {
      await redis.eval(RELEASE_LEASE_LUA, 1, buildSocialLeaseKey(postId), leaseToken);
    },
  };
}

/**
 * Identifies ambiguous network/gateway errors where the provider may have created
 * the post before the response was lost, requiring reconciliation instead of blind retry.
 */
export function isAmbiguousDeliveryError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const candidate = err as {
    code?: unknown;
    name?: unknown;
    status?: unknown;
    statusCode?: unknown;
    message?: unknown;
  };
  if (typeof candidate.code === 'string' && AMBIGUOUS_ERROR_CODES.has(candidate.code)) {
    return true;
  }
  if (candidate.name === 'AbortError' || candidate.name === 'TimeoutError') {
    return true;
  }
  const status =
    typeof candidate.statusCode === 'number'
      ? candidate.statusCode
      : typeof candidate.status === 'number'
        ? candidate.status
        : undefined;
  if (status !== undefined && AMBIGUOUS_HTTP_STATUSES.has(status)) {
    return true;
  }
  if (typeof candidate.message === 'string') {
    const upper = candidate.message.toUpperCase();
    if (
      upper.includes('ETIMEDOUT') ||
      upper.includes('ECONNABORTED') ||
      upper.includes('UND_ERR_CONNECT_TIMEOUT') ||
      upper.includes('TIMED OUT')
    ) {
      return true;
    }
  }
  return false;
}

function classifyOutcomeState(
  results: SocialTargetResult[]
): {
  nextState: DispatchOutcome['nextState'];
  reconciliationRequired: boolean;
} {
  const publishedCount = results.filter((r) => r.status === 'PUBLISHED').length;
  const unknownCount = results.filter((r) => r.status === 'DELIVERY_UNKNOWN').length;
  const failedCount = results.filter((r) => r.status === 'FAILED').length;

  if (results.length > 0 && publishedCount === results.length) {
    return { nextState: 'PUBLISHED', reconciliationRequired: false };
  }
  if (publishedCount > 0 && (failedCount > 0 || unknownCount > 0)) {
    return { nextState: 'PARTIAL', reconciliationRequired: unknownCount > 0 };
  }
  if (unknownCount > 0) {
    return { nextState: 'DELIVERY_UNKNOWN', reconciliationRequired: true };
  }
  return { nextState: 'FAILED', reconciliationRequired: false };
}

async function saveOutcomeWithRetry(
  repo: SocialPublishRepo | undefined,
  workspaceId: string,
  postId: string,
  outcome: DispatchOutcome,
  maxAttempts = 3
): Promise<void> {
  if (!repo?.saveOutcome) return;

  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await repo.saveOutcome(workspaceId, postId, outcome);
      return;
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 25));
      }
    }
  }

  const hasPublishedOrUnknown = outcome.targetResults.some(
    (r) => r.status === 'PUBLISHED' || r.status === 'DELIVERY_UNKNOWN'
  );

  console.error(
    JSON.stringify({
      level: 'error',
      event: 'social_publish.save_outcome_failed',
      workspaceId,
      postId,
      nextState: outcome.nextState,
      reconciliationRequired: outcome.reconciliationRequired,
      targetResults: outcome.targetResults,
      error: lastErr instanceof Error ? lastErr.message : String(lastErr),
    })
  );

  if (!hasPublishedOrUnknown) {
    throw lastErr;
  }
}

/**
 * Executes a social publication job under a per-post Redis lease lock and computes a
 * truthful aggregate PublicationState without ever fabricating PUBLISHED states.
 */
export async function executeSocialDispatchJob(
  jobData: SocialDispatchJobData,
  adapters: SocialAdapterRegistry,
  repo?: SocialPublishRepo
): Promise<DispatchOutcome> {
  if (jobData.reconciliationRequired) {
    throw new Error(
      `Refusing blind re-dispatch for post ${jobData.postId}: reconciliation required`
    );
  }

  const leaseToken = jobData.leaseToken?.trim() || randomUUID();
  let leaseAcquired = false;

  if (repo?.acquireLease) {
    leaseAcquired = await repo.acquireLease(jobData.postId, leaseToken, DEFAULT_LEASE_TTL_MS);
    if (!leaseAcquired) {
      throw new Error(`Could not acquire Redis lease lock for post ${jobData.postId}`);
    }
  }

  try {
    const snapshot = await repo?.getPostSnapshot?.(jobData.workspaceId, jobData.postId);
    if (snapshot?.reconciliationRequired) {
      throw new Error(
        `Refusing blind re-dispatch for post ${jobData.postId}: persisted reconciliation required`
      );
    }
    const targetReconciliation = snapshot?.targets?.some(
      (t) => t.reconciliationRequired === true || t.status === 'DELIVERY_UNKNOWN'
    );
    if (targetReconciliation) {
      throw new Error(
        `Refusing blind re-dispatch for post ${jobData.postId}: target reconciliation required`
      );
    }

    await repo?.markDispatching?.(jobData.workspaceId, jobData.postId, leaseToken);

    const targetResults: SocialTargetResult[] = [];
    for (const target of jobData.targets) {
      const persistedTarget = snapshot?.targets?.find(
        (t) => t.provider === target.provider && t.integrationId === target.integrationId
      );
      const persistedExternalId =
        typeof persistedTarget?.externalPostId === 'string'
          ? persistedTarget.externalPostId.trim()
          : '';
      if (persistedTarget?.status === 'PUBLISHED' && persistedExternalId) {
        targetResults.push({
          provider: target.provider,
          integrationId: target.integrationId,
          status: 'PUBLISHED',
          externalPostId: persistedExternalId,
        });
        continue;
      }

      const adapter = adapters[target.provider];
      if (!adapter) {
        targetResults.push({
          provider: target.provider,
          integrationId: target.integrationId,
          status: 'FAILED',
          error: `No adapter registered for provider ${target.provider}`,
        });
        continue;
      }

      try {
        const resolvedCredentials =
          target.credentials ??
          (await repo?.resolveTargetCredentials?.(
            jobData.workspaceId,
            target.integrationId,
            target.provider
          )) ??
          {};
        const res = await adapter.publish({
          postId: jobData.postId,
          workspaceId: jobData.workspaceId,
          provider: target.provider,
          integrationId: target.integrationId,
          title: jobData.title,
          caption: jobData.caption ?? '',
          mediaUrls: jobData.mediaUrls ?? [],
          credentials: resolvedCredentials,
        });

        const externalPostId =
          typeof res?.externalPostId === 'string' ? res.externalPostId.trim() : '';
        if (!externalPostId) {
          targetResults.push({
            provider: target.provider,
            integrationId: target.integrationId,
            status: 'FAILED',
            error: 'Provider returned empty externalPostId',
          });
        } else {
          targetResults.push({
            provider: target.provider,
            integrationId: target.integrationId,
            status: 'PUBLISHED',
            externalPostId,
          });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        targetResults.push({
          provider: target.provider,
          integrationId: target.integrationId,
          status: isAmbiguousDeliveryError(err) ? 'DELIVERY_UNKNOWN' : 'FAILED',
          error: message.slice(0, 1500),
        });
      }
    }

    const { nextState, reconciliationRequired } = classifyOutcomeState(targetResults);
    const outcome: DispatchOutcome = {
      postId: jobData.postId,
      workspaceId: jobData.workspaceId,
      leaseToken,
      nextState,
      reconciliationRequired,
      targetResults,
    };

    await saveOutcomeWithRetry(repo, jobData.workspaceId, jobData.postId, outcome);
    return outcome;
  } finally {
    if (leaseAcquired && repo?.releaseLease) {
      await repo.releaseLease(jobData.postId, leaseToken);
    }
  }
}

export function createSocialPublishWorker(options: {
  connection: ConnectionOptions;
  concurrency: number;
  prefix: string;
  adapters: SocialAdapterRegistry;
  repo?: SocialPublishRepo;
}): Worker<SocialDispatchJobData, DispatchOutcome> {
  return new Worker<SocialDispatchJobData, DispatchOutcome>(
    SOCIAL_PUBLISH_QUEUE,
    async (job: Job<SocialDispatchJobData>) =>
      executeSocialDispatchJob(job.data, options.adapters, options.repo),
    {
      connection: options.connection,
      concurrency: options.concurrency,
      prefix: options.prefix,
    }
  );
}
