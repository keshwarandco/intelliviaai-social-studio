export type OutboxEventStatus = 'pending' | 'dispatched' | 'failed';

export interface OutboxRecord {
  id: string;
  workspaceId: string;
  organizationId?: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  status: OutboxEventStatus;
  attempts: number;
  lastError?: string;
  nextAttemptAt?: Date;
  dispatchedAt?: Date;
}

export interface OutboxStore {
  findDuePending(now: Date, limit: number): Promise<OutboxRecord[]>;
  markDispatched(id: string, workspaceId: string, dispatchedAt: Date): Promise<void>;
  markRetryOrFailed(
    id: string,
    workspaceId: string,
    update: {
      attempts: number;
      status: 'pending' | 'failed';
      lastError: string;
      nextAttemptAt?: Date;
    }
  ): Promise<void>;
}

export interface BullQueueLike {
  add(
    name: string,
    data: Record<string, unknown>,
    opts?: { jobId?: string; removeOnComplete?: boolean | number; removeOnFail?: boolean | number }
  ): Promise<unknown>;
}

export type WorkerQueueName = 'social-publish' | 'omnichannel-dispatch';

export interface OutboxPollerOptions {
  store: OutboxStore;
  queues: Record<WorkerQueueName, BullQueueLike>;
  batchSize?: number;
  maxAttempts?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  now?: () => Date;
}

export interface PollCycleSummary {
  claimed: number;
  dispatched: number;
  retried: number;
  failed: number;
}

const EVENT_QUEUE_MAP: Record<string, WorkerQueueName> = {
  'social.post.scheduled': 'social-publish',
  'messaging.dispatch.requested': 'omnichannel-dispatch',
};

/**
 * BullMQ v5 rejects custom jobIds containing `:`; normalize safely while preserving uniqueness.
 */
export function sanitizeBullJobId(rawKey: string): string {
  return rawKey.replace(/:/g, '__');
}

export class OutboxPoller {
  private readonly store: OutboxStore;
  private readonly queues: Record<WorkerQueueName, BullQueueLike>;
  private readonly batchSize: number;
  private readonly maxAttempts: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly now: () => Date;
  private timer: NodeJS.Timeout | null = null;
  private polling = false;

  constructor(options: OutboxPollerOptions) {
    this.store = options.store;
    this.queues = options.queues;
    this.batchSize = options.batchSize ?? 50;
    this.maxAttempts = options.maxAttempts ?? 5;
    this.baseBackoffMs = options.baseBackoffMs ?? 1_000;
    this.maxBackoffMs = options.maxBackoffMs ?? 300_000;
    this.now = options.now ?? (() => new Date());
  }

  /**
   * Polls due pending outbox events once and enqueues them onto BullMQ queues.
   */
  async pollOnce(): Promise<PollCycleSummary> {
    if (this.polling) {
      return { claimed: 0, dispatched: 0, retried: 0, failed: 0 };
    }

    this.polling = true;
    const summary: PollCycleSummary = {
      claimed: 0,
      dispatched: 0,
      retried: 0,
      failed: 0,
    };

    try {
      const currentTime = this.now();
      const events = await this.store.findDuePending(currentTime, this.batchSize);
      summary.claimed = events.length;

      for (const event of events) {
        const queueName = EVENT_QUEUE_MAP[event.eventType];
        if (!queueName) {
          await this.store.markRetryOrFailed(event.id, event.workspaceId, {
            attempts: event.attempts + 1,
            status: 'failed',
            lastError: `Unsupported outbox eventType: ${event.eventType}`,
          });
          summary.failed += 1;
          continue;
        }

        try {
          await this.queues[queueName].add(
            event.eventType,
            {
              ...event.payload,
              workspaceId: event.workspaceId,
              ...(event.organizationId ? { organizationId: event.organizationId } : {}),
              outboxEventId: event.id,
              idempotencyKey: event.idempotencyKey,
            },
            {
              jobId: sanitizeBullJobId(event.idempotencyKey),
              removeOnComplete: 100,
              removeOnFail: 200,
            }
          );
          await this.store.markDispatched(event.id, event.workspaceId, this.now());
          summary.dispatched += 1;
        } catch (err) {
          const attempts = event.attempts + 1;
          const errorMessage = (err instanceof Error ? err.message : String(err)).slice(0, 1900);
          if (attempts >= this.maxAttempts) {
            await this.store.markRetryOrFailed(event.id, event.workspaceId, {
              attempts,
              status: 'failed',
              lastError: errorMessage,
            });
            summary.failed += 1;
          } else {
            const backoffMs = Math.min(
              this.maxBackoffMs,
              this.baseBackoffMs * Math.pow(2, attempts - 1)
            );
            await this.store.markRetryOrFailed(event.id, event.workspaceId, {
              attempts,
              status: 'pending',
              lastError: errorMessage,
              nextAttemptAt: new Date(this.now().getTime() + backoffMs),
            });
            summary.retried += 1;
          }
        }
      }

      return summary;
    } finally {
      this.polling = false;
    }
  }

  start(intervalMs = 2_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.pollOnce().catch((err) => {
        console.error('[OutboxPoller] pollOnce failed:', err);
      });
    }, intervalMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
