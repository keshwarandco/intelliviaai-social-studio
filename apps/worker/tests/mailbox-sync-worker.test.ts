import { describe, expect, it, vi } from 'vitest';
import { OutboxPoller, type OutboxRecord, type OutboxStore } from '../src/poller/outbox-poller.js';
import { executeMailboxSyncJob, type MailboxSyncWorkerDeps } from '../src/queues/mailbox-sync.worker.js';

describe('Phase 4 Worker Mailbox Sync Queue & Outbox Mapping', () => {
  it('routes mailbox.sync.due outbox events to mailbox-sync queue with bounded retries', async () => {
    const added: Array<{ name: string; data: Record<string, unknown>; opts?: Record<string, unknown> }> = [];
    const dispatched: string[] = [];

    const store: OutboxStore = {
      async findDuePending(): Promise<OutboxRecord[]> {
        return [
          {
            id: 'evt-mb-1',
            workspaceId: 'ws-1',
            organizationId: 'org-1',
            eventType: 'mailbox.sync.due',
            aggregateType: 'mailbox_connection',
            aggregateId: 'mb-1',
            idempotencyKey: 'mailbox-sync:ws-1:mb-1:1',
            payload: { connectionId: 'mb-1', maxMessages: 50 },
            status: 'pending',
            attempts: 0,
          },
        ];
      },
      async markDispatched(id: string) {
        dispatched.push(id);
      },
      async markRetryOrFailed() {
        throw new Error('Should not mark retry/failed');
      },
    };

    const poller = new OutboxPoller({
      store,
      queues: {
        'mailbox-sync': {
          async add(name, data, opts) {
            added.push({ name, data, opts });
          },
        },
      },
    });

    const summary = await poller.pollOnce();
    expect(summary).toEqual({ claimed: 1, dispatched: 1, retried: 0, failed: 0 });
    expect(dispatched).toEqual(['evt-mb-1']);
    expect(added[0]).toMatchObject({
      name: 'mailbox.sync.due',
      opts: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5_000 },
      },
    });
  });

  it('executes mailbox-sync job, throws on transient failures for retry, and swallows permanent OAUTH_REVOKED errors cleanly', async () => {
    const syncMock = vi
      .fn<MailboxSyncWorkerDeps['syncConnection']>()
      .mockRejectedValueOnce(Object.assign(new Error('Upstream 502'), { statusCode: 502 }))
      .mockResolvedValueOnce({
        connectionId: 'mb-1',
        ingestedCount: 2,
        deduplicatedCount: 1,
        nextCursor: 'cur-2',
      })
      .mockRejectedValueOnce(
        Object.assign(new Error('OAuth refresh token revoked'), {
          statusCode: 401,
          code: 'OAUTH_REVOKED',
        })
      );

    await expect(
      executeMailboxSyncJob(
        { workspaceId: 'ws-1', connectionId: 'mb-1', maxMessages: 50 },
        { syncConnection: syncMock }
      )
    ).rejects.toThrow(/Upstream 502/);

    const retryRes = await executeMailboxSyncJob(
      { workspaceId: 'ws-1', connectionId: 'mb-1', maxMessages: 50 },
      { syncConnection: syncMock }
    );
    expect(retryRes).toMatchObject({
      status: 'SYNCED',
      ingestedCount: 2,
      deduplicatedCount: 1,
    });

    const revokedRes = await executeMailboxSyncJob(
      { workspaceId: 'ws-1', connectionId: 'mb-1', maxMessages: 50 },
      { syncConnection: syncMock }
    );
    expect(revokedRes).toEqual({
      status: 'NEEDS_REAUTH',
      connectionId: 'mb-1',
      ingestedCount: 0,
      deduplicatedCount: 0,
    });
  });
});
