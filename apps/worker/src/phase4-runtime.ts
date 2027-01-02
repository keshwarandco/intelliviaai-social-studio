import type { ConnectionOptions, Queue, Worker } from 'bullmq';
import {
  createMailboxSyncQueue,
  createMailboxSyncWorker,
  type MailboxSyncWorkerDeps,
} from './queues/mailbox-sync.worker.js';

export function bootPhase4WorkerComponents(options: {
  connection: ConnectionOptions;
  concurrency: number;
  prefix: string;
  mailboxRepo?: MailboxSyncWorkerDeps;
}): { mailboxSyncQueue: Queue; mailboxSyncWorker: Worker } {
  const mailboxSyncQueue = createMailboxSyncQueue(options.connection, options.prefix);
  const mailboxSyncWorker = createMailboxSyncWorker({
    connection: options.connection,
    concurrency: options.concurrency,
    prefix: options.prefix,
    deps: options.mailboxRepo ?? {
      syncConnection: async () => {
        throw new Error('Phase 4 Mongo mailbox sync runtime repository is not configured');
      },
    },
  });
  return { mailboxSyncQueue, mailboxSyncWorker };
}
