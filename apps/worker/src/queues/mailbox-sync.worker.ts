import { Queue, Worker, type ConnectionOptions } from 'bullmq';

export const MAILBOX_SYNC_QUEUE = 'mailbox-sync' as const;

export interface MailboxSyncJobData {
  workspaceId: string;
  organizationId?: string;
  connectionId: string;
  maxMessages?: number;
  fullResync?: boolean;
  sinceCursor?: string;
}

export interface MailboxSyncWorkerDeps {
  syncConnection: (
    workspaceId: string,
    connectionId: string,
    options?: { maxMessages?: number; fullResync?: boolean; sinceCursor?: string }
  ) => Promise<{
    connectionId: string;
    ingestedCount: number;
    deduplicatedCount: number;
    nextCursor?: string;
  }>;
}

export interface MailboxSyncJobResult {
  status: 'SYNCED' | 'NEEDS_REAUTH';
  connectionId: string;
  ingestedCount: number;
  deduplicatedCount: number;
  nextCursor?: string;
}

function isPermanentOAuthRevokedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  return code === 'OAUTH_REVOKED' || code === 'MAILBOX_NOT_FOUND' || code === 'MAILBOX_DISCONNECTED';
}

export async function executeMailboxSyncJob(
  data: MailboxSyncJobData,
  deps: MailboxSyncWorkerDeps
): Promise<MailboxSyncJobResult> {
  try {
    const res = await deps.syncConnection(data.workspaceId, data.connectionId, {
      maxMessages: data.maxMessages,
      fullResync: data.fullResync,
      sinceCursor: data.sinceCursor,
    });
    return {
      status: 'SYNCED',
      connectionId: res.connectionId,
      ingestedCount: res.ingestedCount,
      deduplicatedCount: res.deduplicatedCount,
      nextCursor: res.nextCursor,
    };
  } catch (err) {
    if (isPermanentOAuthRevokedError(err)) {
      return {
        status: 'NEEDS_REAUTH',
        connectionId: data.connectionId,
        ingestedCount: 0,
        deduplicatedCount: 0,
      };
    }
    throw err;
  }
}

export interface CreateMailboxSyncWorkerOptions {
  connection: ConnectionOptions;
  concurrency: number;
  prefix?: string;
  deps: MailboxSyncWorkerDeps;
}

export function createMailboxSyncQueue(connection: ConnectionOptions, prefix: string): Queue {
  return new Queue(MAILBOX_SYNC_QUEUE, {
    connection,
    prefix,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: 'exponential', delay: 5_000 },
      removeOnComplete: 100,
      removeOnFail: 200,
    },
  });
}

export function createMailboxSyncWorker(options: CreateMailboxSyncWorkerOptions): Worker {
  const queueName = options.prefix ? MAILBOX_SYNC_QUEUE : MAILBOX_SYNC_QUEUE;
  return new Worker<MailboxSyncJobData, MailboxSyncJobResult>(
    queueName,
    async (job) => executeMailboxSyncJob(job.data, options.deps),
    {
      connection: options.connection,
      concurrency: options.concurrency,
      ...(options.prefix ? { prefix: options.prefix } : {}),
    }
  );
}
