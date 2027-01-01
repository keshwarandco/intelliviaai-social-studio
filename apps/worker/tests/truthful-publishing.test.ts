import { describe, it, expect, vi } from 'vitest';
import {
  executeSocialDispatchJob,
  createRedisLeaseManager,
} from '../src/queues/social-publish.worker.js';
import { executeDirectMessageJob } from '../src/queues/omnichannel-dispatch.worker.js';
import { OutboxPoller, type OutboxRecord, type OutboxStore } from '../src/poller/outbox-poller.js';
import { MetaAdapter } from '../src/providers/meta.adapter.js';
import { LinkedInAdapter } from '../src/providers/linkedin.adapter.js';
import { GbpAdapter } from '../src/providers/gbp.adapter.js';
import { YouTubeAdapter } from '../src/providers/youtube.adapter.js';
import { XAdapter } from '../src/providers/x.adapter.js';
import { TikTokAdapter } from '../src/providers/tiktok.adapter.js';
import { PinterestAdapter } from '../src/providers/pinterest.adapter.js';
import { WhatsAppCloudAdapter } from '../src/providers/whatsapp-cloud.adapter.js';
import { EmailAdapter, buildInboundReplyToAddress } from '../src/providers/email.adapter.js';
import { TwilioSmsAdapter } from '../src/providers/twilio-sms.adapter.js';
import { DltSmsAdapter } from '../src/providers/dlt-sms.adapter.js';
import { executeProviderRequest } from '../src/providers/http-client.js';
import {
  parseWorkerEnv,
  assertRedisNoEviction,
  BULLMQ_PREFIX,
  createDefaultSocialAdapters,
  createDefaultWorkerDeps,
} from '../src/index.js';

describe('Truthful social publication & direct message execution', () => {
  it('marks DELIVERY_UNKNOWN on network timeout and PARTIAL when Meta succeeds but IG fails', async () => {
    const timeoutOutcome = await executeSocialDispatchJob(
      {
        postId: 'p1',
        workspaceId: 'ws1',
        targets: [{ provider: 'meta_fb', integrationId: 'i1' }],
        leaseToken: 'lease-1',
      },
      {
        meta_fb: {
          publish: vi
            .fn()
            .mockRejectedValue(Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' })),
        },
      }
    );
    expect(timeoutOutcome.nextState).toBe('DELIVERY_UNKNOWN');
    expect(timeoutOutcome.reconciliationRequired).toBe(true);

    const partialOutcome = await executeSocialDispatchJob(
      {
        postId: 'p2',
        workspaceId: 'ws1',
        targets: [
          { provider: 'meta_fb', integrationId: 'i1' },
          { provider: 'meta_ig', integrationId: 'i2' },
        ],
        leaseToken: 'lease-2',
      },
      {
        meta_fb: { publish: vi.fn().mockResolvedValue({ externalPostId: 'fb_999' }) },
        meta_ig: { publish: vi.fn().mockRejectedValue(new Error('IG container error')) },
      }
    );
    expect(partialOutcome.nextState).toBe('PARTIAL');
    expect(partialOutcome.targetResults[0].externalPostId).toBe('fb_999');
    expect(partialOutcome.targetResults[1].status).toBe('FAILED');
    expect(partialOutcome.targetResults[1].externalPostId).toBeUndefined();
  });

  it('detects ECONNABORTED, UND_ERR_CONNECT_TIMEOUT, and 502/503/504 as DELIVERY_UNKNOWN and rejects empty externalPostId', async () => {
    for (const err of [
      Object.assign(new Error('socket aborted'), { code: 'ECONNABORTED' }),
      Object.assign(new Error('connect timeout'), { code: 'UND_ERR_CONNECT_TIMEOUT' }),
      Object.assign(new Error('Bad Gateway'), { statusCode: 502 }),
      Object.assign(new Error('Service Unavailable'), { status: 503 }),
      Object.assign(new Error('Gateway Timeout'), { status: 504 }),
    ]) {
      const outcome = await executeSocialDispatchJob(
        {
          postId: 'p-net',
          workspaceId: 'ws1',
          targets: [{ provider: 'x_twitter', integrationId: 'i-x' }],
          leaseToken: 'lease-net',
        },
        {
          x_twitter: { publish: vi.fn().mockRejectedValue(err) },
        }
      );
      expect(outcome.nextState).toBe('DELIVERY_UNKNOWN');
      expect(outcome.reconciliationRequired).toBe(true);
    }

    const emptyIdOutcome = await executeSocialDispatchJob(
      {
        postId: 'p-empty',
        workspaceId: 'ws1',
        targets: [{ provider: 'linkedin', integrationId: 'i-li' }],
        leaseToken: 'lease-empty',
      },
      {
        linkedin: { publish: vi.fn().mockResolvedValue({ externalPostId: '   ' }) },
      }
    );
    expect(emptyIdOutcome.nextState).toBe('FAILED');
    expect(emptyIdOutcome.targetResults[0].status).toBe('FAILED');

    const publishedOutcome = await executeSocialDispatchJob(
      {
        postId: 'p-ok',
        workspaceId: 'ws1',
        targets: [{ provider: 'linkedin', integrationId: 'i-li' }],
        leaseToken: 'lease-ok',
      },
      {
        linkedin: { publish: vi.fn().mockResolvedValue({ externalPostId: 'urn:li:share:123' }) },
      }
    );
    expect(publishedOutcome.nextState).toBe('PUBLISHED');
    expect(publishedOutcome.targetResults[0].externalPostId).toBe('urn:li:share:123');
  });

  it('enforces Redis lease lock NX PX and guarded token-matched release in finally', async () => {
    const store = new Map<string, string>();
    const redisMock = {
      set: vi.fn(async (key: string, val: string, _px: string, _ttl: number, _nx: string) => {
        if (store.has(key)) return null;
        store.set(key, val);
        return 'OK';
      }),
      eval: vi.fn(async (_script: string, _numKeys: number, key: string, token: string) => {
        if (store.get(key) === token) {
          store.delete(key);
          return 1;
        }
        return 0;
      }),
    };

    const leaseRepo = createRedisLeaseManager(redisMock, 30_000);
    // Simulate another worker holding the lock
    store.set('intellivia:lease:post:p-locked', 'other-worker-token');
    await expect(
      executeSocialDispatchJob(
        {
          postId: 'p-locked',
          workspaceId: 'ws1',
          targets: [{ provider: 'meta_fb', integrationId: 'i1' }],
          leaseToken: 'my-token',
        },
        { meta_fb: { publish: vi.fn() } },
        leaseRepo
      )
    ).rejects.toThrow(/lease/i);
    // Must not delete other worker's lock
    expect(store.get('intellivia:lease:post:p-locked')).toBe('other-worker-token');

    // Now test clean acquisition + release on failure
    store.clear();
    const markDispatching = vi.fn();
    const saveOutcome = vi.fn();
    const outcome = await executeSocialDispatchJob(
      {
        postId: 'p-free',
        workspaceId: 'ws1',
        targets: [{ provider: 'meta_fb', integrationId: 'i1' }],
        leaseToken: 'my-token',
      },
      { meta_fb: { publish: vi.fn().mockRejectedValue(new Error('API error 400')) } },
      { ...leaseRepo, markDispatching, saveOutcome }
    );
    expect(outcome.nextState).toBe('FAILED');
    expect(markDispatching).toHaveBeenCalledWith('ws1', 'p-free', 'my-token');
    expect(saveOutcome).toHaveBeenCalledTimes(1);
    expect(store.has('intellivia:lease:post:p-free')).toBe(false);
  });

  it('records real FAILED DeliveryReceipt without simulated_success when SMS provider errors', async () => {
    const receipt = await executeDirectMessageJob(
      {
        workspaceId: 'ws1',
        organizationId: 'org1',
        channel: 'sms',
        contactId: 'c1',
        dltTemplateId: '110799',
      },
      {
        preflight: () => ({ allowed: true }),
        send: vi.fn().mockRejectedValue(new Error('Twilio 21610 unsubscribed')),
        refundCredit: vi.fn(),
      }
    );
    expect(receipt.status).toBe('FAILED');
    expect(receipt.errorMessage).toContain('Twilio 21610');
  });

  it('supports both executeDirectMessageJob overloads and refunds cleanly on preflight block/deferral', async () => {
    const refundReservation = vi.fn().mockResolvedValue(undefined);
    const settleReservation = vi.fn().mockResolvedValue(undefined);
    const sendBlocked = vi.fn();

    // 4-arg overload: (jobData, preflight, creditLedger, sender)
    const deferred = await executeDirectMessageJob(
      {
        workspaceId: 'ws1',
        organizationId: 'org1',
        channel: 'sms',
        contactId: 'c2',
        idempotencyKey: 'msg-key-1',
      },
      () => ({
        allowed: false,
        code: 'QUIET_HOURS_DEFERRED',
        reason: 'Quiet hours active',
        deferUntilUtc: new Date('2027-01-02T03:30:00.000Z'),
      }),
      { refundReservation, settleReservation },
      sendBlocked
    );

    expect(deferred.status).toBe('DEFERRED');
    expect(deferred.deferUntilUtc?.toISOString()).toBe('2027-01-02T03:30:00.000Z');
    expect(sendBlocked).not.toHaveBeenCalled();
    expect(refundReservation).toHaveBeenCalledTimes(1);
    expect(settleReservation).not.toHaveBeenCalled();

    // 4-arg overload on success
    const sent = await executeDirectMessageJob(
      {
        workspaceId: 'ws1',
        organizationId: 'org1',
        channel: 'email',
        contactId: 'c3',
        idempotencyKey: 'msg-key-2',
      },
      () => ({ allowed: true }),
      { refundReservation, settleReservation },
      vi.fn().mockResolvedValue({ externalMessageId: 're_abc123', provider: 'resend_email' })
    );
    expect(sent.status).toBe('SENT');
    expect(sent.externalMessageId).toBe('re_abc123');
    expect(settleReservation).toHaveBeenCalledWith('msg-key-2', 'org1');
  });
});

describe('OutboxPoller, 9 provider adapters, and Lightsail boot guard', () => {
  it('polls due pending outbox events, routes to BullMQ queues, and handles bounded retry backoff', async () => {
    const now = new Date('2027-01-01T12:00:00Z');
    const records: OutboxRecord[] = [
      {
        id: 'evt-1',
        workspaceId: 'ws1',
        organizationId: 'org1',
        eventType: 'social.post.scheduled',
        aggregateType: 'SocialPost',
        aggregateId: 'post-1',
        idempotencyKey: 'social:post:post-1',
        payload: { postId: 'post-1', workspaceId: 'ws1', targets: [] },
        status: 'pending',
        attempts: 0,
        nextAttemptAt: new Date('2027-01-01T11:59:00Z'),
      },
      {
        id: 'evt-2',
        workspaceId: 'ws1',
        organizationId: 'org1',
        eventType: 'messaging.dispatch.requested',
        aggregateType: 'DeliveryReceipt',
        aggregateId: 'rcpt-1',
        idempotencyKey: 'msg:rcpt-1',
        payload: { workspaceId: 'ws1', organizationId: 'org1', channel: 'email', contactId: 'c1' },
        status: 'pending',
        attempts: 0,
        nextAttemptAt: new Date('2027-01-01T12:05:00Z'), // future, not due yet
      },
      {
        id: 'evt-3',
        workspaceId: 'ws1',
        organizationId: 'org1',
        eventType: 'messaging.dispatch.requested',
        aggregateType: 'DeliveryReceipt',
        aggregateId: 'rcpt-2',
        idempotencyKey: 'msg:rcpt-2',
        payload: { workspaceId: 'ws1', organizationId: 'org1', channel: 'sms', contactId: 'c2' },
        status: 'pending',
        attempts: 0,
        nextAttemptAt: new Date('2027-01-01T11:58:00Z'),
      },
    ];

    const store: OutboxStore = {
      async findDuePending(currentTime, limit) {
        return records
          .filter((r) => r.status === 'pending' && (!r.nextAttemptAt || r.nextAttemptAt <= currentTime))
          .slice(0, limit);
      },
      async markDispatched(id, workspaceId, dispatchedAt) {
        const rec = records.find((r) => r.id === id && r.workspaceId === workspaceId);
        if (rec) {
          rec.status = 'dispatched';
          rec.dispatchedAt = dispatchedAt;
        }
      },
      async markRetryOrFailed(id, workspaceId, update) {
        const rec = records.find((r) => r.id === id && r.workspaceId === workspaceId);
        if (rec) {
          rec.attempts = update.attempts;
          rec.status = update.status;
          rec.lastError = update.lastError;
          rec.nextAttemptAt = update.nextAttemptAt;
        }
      },
    };

    const socialQueueAdd = vi.fn().mockResolvedValue({ id: 'j1' });
    const msgQueueAdd = vi.fn().mockRejectedValueOnce(new Error('Redis queue full'));

    const poller = new OutboxPoller({
      store,
      queues: {
        'social-publish': { add: socialQueueAdd },
        'omnichannel-dispatch': { add: msgQueueAdd },
      },
      maxAttempts: 3,
      now: () => now,
    });

    const summary = await poller.pollOnce();
    expect(summary.dispatched).toBe(1);
    expect(summary.retried).toBe(1);
    expect(socialQueueAdd).toHaveBeenCalledTimes(1);
    expect(records[0].status).toBe('dispatched');
    expect(records[1].status).toBe('pending'); // future event untouched
    expect(records[2].attempts).toBe(1);
    expect(records[2].status).toBe('pending'); // scheduled for retry
    expect(records[2].nextAttemptAt!.getTime()).toBeGreaterThan(now.getTime());
  });

  it('implements all 9 fetch-based provider adapters with truthful external IDs and compliance headers', async () => {
    const okFetch = (body: unknown, headers: Record<string, string> = {}) =>
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers(headers),
        json: async () => body,
        text: async () => JSON.stringify(body),
      } as unknown as Response);

    const metaFb = await new MetaAdapter({
      fetchImpl: okFetch({ id: 'fb_post_1' }),
    }).publish({
      provider: 'meta_fb',
      caption: 'Hello FB',
      credentials: { accessToken: 'tok', pageId: 'pg1' },
    });
    expect(metaFb.externalPostId).toBe('fb_post_1');

    const li = await new LinkedInAdapter({
      fetchImpl: okFetch({}, { 'x-restli-id': 'urn:li:share:42' }),
    }).publish({
      caption: 'Hello LI',
      credentials: { accessToken: 'tok', authorUrn: 'urn:li:organization:1' },
    });
    expect(li.externalPostId).toBe('urn:li:share:42');

    const gbp = await new GbpAdapter({
      fetchImpl: okFetch({ name: 'accounts/1/locations/2/localPosts/3' }),
    }).publish({
      caption: 'Hello GBP',
      credentials: { accessToken: 'tok', locationName: 'accounts/1/locations/2' },
    });
    expect(gbp.externalPostId).toBe('accounts/1/locations/2/localPosts/3');

    const yt = await new YouTubeAdapter({
      fetchImpl: okFetch({ id: 'yt_vid_9' }),
    }).publish({
      title: 'My Video',
      caption: 'Desc',
      credentials: { accessToken: 'tok' },
    });
    expect(yt.externalPostId).toBe('yt_vid_9');

    const x = await new XAdapter({
      fetchImpl: okFetch({ data: { id: 'tweet_777' } }),
    }).publish({
      caption: 'Hello X',
      credentials: { accessToken: 'tok' },
    });
    expect(x.externalPostId).toBe('tweet_777');

    const wa = await new WhatsAppCloudAdapter({
      fetchImpl: okFetch({ messages: [{ id: 'wamid.123' }] }),
    }).send({
      to: '+447700900123',
      body: 'Hi there',
      credentials: { accessToken: 'tok', phoneNumberId: 'pn_1' },
    });
    expect(wa.externalMessageId).toBe('wamid.123');

    const emailFetch = okFetch({ id: 're_msg_1' });
    const emailRes = await new EmailAdapter({ fetchImpl: emailFetch }).send({
      to: 'customer@example.com',
      from: 'hello@intelliviaai.com',
      subject: 'Welcome',
      body: '<p>Hello</p>',
      replyToToken: 'tok_abc',
      credentials: { apiKey: 're_key' },
    });
    expect(emailRes.externalMessageId).toBe('re_msg_1');
    expect(buildInboundReplyToAddress('tok_abc')).toBe('reply+tok_abc@inbound.intelliviaai.com');
    const emailReqInit = emailFetch.mock.calls[0][1] as RequestInit;
    expect(String(emailReqInit.body)).toContain('reply+tok_abc@inbound.intelliviaai.com');

    const twilioFetch = okFetch({ sid: 'SM_123' });
    const twilioRes = await new TwilioSmsAdapter({ fetchImpl: twilioFetch }).send({
      to: '+14155550100',
      country: 'US',
      body: 'Promo',
      credentials: { accountSid: 'AC123', authToken: 'sec', messagingServiceSid: 'MG123' },
    });
    expect(twilioRes.externalMessageId).toBe('SM_123');

    const dltAdapter = new DltSmsAdapter({ fetchImpl: okFetch({ request_id: 'dlt_999' }) });
    await expect(
      dltAdapter.send({
        to: '+919876543210',
        body: 'OTP is 1234',
        dltEntityId: '',
        senderHeader: 'INTLVA',
        dltTemplateId: '110799',
        credentials: { apiKey: 'k1' },
      })
    ).rejects.toThrow(/dltEntityId/i);

    const dltOk = await dltAdapter.send({
      to: '+919876543210',
      body: 'OTP is 1234',
      dltEntityId: '17011234',
      senderHeader: 'INTLVA',
      dltTemplateId: '110799',
      credentials: { apiKey: 'k1', provider: 'msg91_dlt' },
    });
    expect(dltOk.externalMessageId).toBe('dlt_999');

    const sghFetch = okFetch({ MessageData: [{ MessageId: 'sgh_msg_777' }] });
    const sghAdapter = new DltSmsAdapter({ fetchImpl: sghFetch });
    const sghOk = await sghAdapter.send({
      to: '+919876543210',
      body: 'OTP is 5678',
      dltEntityId: '17011234',
      senderHeader: 'INTLVA',
      dltTemplateId: '110799',
      credentials: { apiKey: 'sgh-secret-key', provider: 'smsgatewayhub_dlt' },
    });
    expect(sghOk.externalMessageId).toBe('sgh_msg_777');
    expect(sghFetch.mock.calls[0][0]).toBe('https://www.smsgatewayhub.com/api/mt/SendSMS');
    expect(String((sghFetch.mock.calls[0][1] as RequestInit).body)).toContain('"APIKey":"sgh-secret-key"');
    expect(String((sghFetch.mock.calls[0][1] as RequestInit).body)).toContain('"EntityId":"17011234"');
    expect(String((sghFetch.mock.calls[0][1] as RequestInit).body)).toContain('"DLTTemplateId":"110799"');
  });

  it('enforces Lightsail shared concurrency <= 2, Redis noeviction, and BullMQ prefix intellivia', async () => {
    expect(BULLMQ_PREFIX).toBe('intellivia');

    expect(() =>
      parseWorkerEnv({
        DEPLOYMENT_MODE: 'shared',
        WORKER_CONCURRENCY: '4',
        REDIS_URL: 'redis://127.0.0.1:6379',
      })
    ).toThrow(/concurrency/i);

    const validEnv = parseWorkerEnv({
      DEPLOYMENT_MODE: 'shared',
      WORKER_CONCURRENCY: '2',
      REDIS_URL: 'redis://127.0.0.1:6379',
    });
    expect(validEnv.WORKER_CONCURRENCY).toBe(2);

    await expect(
      assertRedisNoEviction({
        config: async () => ['maxmemory-policy', 'allkeys-lru'],
      })
    ).rejects.toThrow(/noeviction/i);

    await expect(
      assertRedisNoEviction({
        config: async () => ['maxmemory-policy', 'noeviction'],
      })
    ).resolves.toBeUndefined();
  });

  it('does NOT refund credit or overwrite SENT receipt when post-send settleCredit or saveReceipt throws', async () => {
    const refundCredit = vi.fn().mockResolvedValue(undefined);
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const receipt = await executeDirectMessageJob(
      {
        workspaceId: 'ws1',
        organizationId: 'org1',
        channel: 'email',
        contactId: 'c1',
        idempotencyKey: 'msg-post-send-1',
      },
      {
        preflight: () => ({ allowed: true }),
        send: vi.fn().mockResolvedValue({ externalMessageId: 're_sent_1', provider: 'resend_email' }),
        settleCredit: vi.fn().mockRejectedValue(new Error('Ledger settle timeout')),
        saveReceipt: vi.fn().mockRejectedValue(new Error('Mongo saveReceipt timeout')),
        refundCredit,
      }
    );

    expect(receipt.status).toBe('SENT');
    expect(receipt.externalMessageId).toBe('re_sent_1');
    expect(refundCredit).not.toHaveBeenCalled();
    expect(consoleSpy).toHaveBeenCalled();
    consoleSpy.mockRestore();
  });

  it('preserves raw HTML/text body on non-JSON HTTP 502/503 responses in executeProviderRequest', async () => {
    const htmlBody = '<html><body><h1>502 Bad Gateway</h1>upstream nginx error</body></html>';
    const htmlFetch = vi.fn().mockImplementation(async () => new Response(htmlBody, {
      status: 502,
      headers: { 'content-type': 'text/html' },
    }));

    await expect(
      executeProviderRequest({
        provider: 'meta_fb',
        url: 'https://graph.facebook.com/v21.0/pg1/feed',
        body: { message: 'hello' },
        fetchImpl: htmlFetch,
      })
    ).rejects.toThrow(/502 Bad Gateway/);
  });

  it('skips already-PUBLISHED targets, halts on persisted reconciliationRequired, and bounded-retries saveOutcome', async () => {
    const fbPublish = vi.fn();
    const igPublish = vi.fn().mockResolvedValue({ externalPostId: 'ig_222' });
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    // 1. Skip already-PUBLISHED target and only publish remaining PENDING/FAILED target
    const retryOutcome = await executeSocialDispatchJob(
      {
        postId: 'p-retry',
        workspaceId: 'ws1',
        targets: [
          { provider: 'meta_fb', integrationId: 'i-fb' },
          { provider: 'meta_ig', integrationId: 'i-ig' },
        ],
        leaseToken: 'lease-r1',
      },
      {
        meta_fb: { publish: fbPublish },
        meta_ig: { publish: igPublish },
      },
      {
        getPostSnapshot: async () => ({
          state: 'PARTIAL',
          reconciliationRequired: false,
          targets: [
            {
              provider: 'meta_fb',
              integrationId: 'i-fb',
              status: 'PUBLISHED',
              externalPostId: 'fb_existing_111',
            },
            {
              provider: 'meta_ig',
              integrationId: 'i-ig',
              status: 'FAILED',
            },
          ],
        }),
        saveOutcome: vi
          .fn()
          .mockRejectedValueOnce(new Error('Transient DB blip'))
          .mockResolvedValueOnce(undefined),
      }
    );

    expect(fbPublish).not.toHaveBeenCalled();
    expect(igPublish).toHaveBeenCalledTimes(1);
    expect(retryOutcome.nextState).toBe('PUBLISHED');
    expect(retryOutcome.targetResults[0]).toMatchObject({
      provider: 'meta_fb',
      status: 'PUBLISHED',
      externalPostId: 'fb_existing_111',
    });
    expect(retryOutcome.targetResults[1]).toMatchObject({
      provider: 'meta_ig',
      status: 'PUBLISHED',
      externalPostId: 'ig_222',
    });

    // 2. Refuse when persisted snapshot has reconciliationRequired: true
    await expect(
      executeSocialDispatchJob(
        {
          postId: 'p-recon',
          workspaceId: 'ws1',
          targets: [{ provider: 'meta_fb', integrationId: 'i-fb' }],
        },
        { meta_fb: { publish: fbPublish } },
        {
          getPostSnapshot: async () => ({
            state: 'DELIVERY_UNKNOWN',
            reconciliationRequired: true,
            targets: [
              {
                provider: 'meta_fb',
                integrationId: 'i-fb',
                status: 'DELIVERY_UNKNOWN',
                reconciliationRequired: true,
              },
            ],
          }),
        }
      )
    ).rejects.toThrow(/reconciliation required/i);
    expect(fbPublish).not.toHaveBeenCalled();
    consoleSpy.mockRestore();
  });

  it('awaits in-flight pollOnce() during OutboxPoller.stop()', async () => {
    let resolvePoll!: () => void;
    const pollGate = new Promise<void>((resolve) => {
      resolvePoll = resolve;
    });

    const store: OutboxStore = {
      async findDuePending() {
        await pollGate;
        return [];
      },
      async markDispatched() {},
      async markRetryOrFailed() {},
    };

    const poller = new OutboxPoller({
      store,
      queues: {
        'social-publish': { add: vi.fn() },
        'omnichannel-dispatch': { add: vi.fn() },
      },
    });

    const pollPromise = poller.pollOnce();
    let stopResolved = false;
    const stopPromise = poller.stop().then(() => {
      stopResolved = true;
    });

    await new Promise((r) => setTimeout(r, 20));
    expect(stopResolved).toBe(false);

    resolvePoll();
    await Promise.all([pollPromise, stopPromise]);
    expect(stopResolved).toBe(true);
  });

  it('wires real default social & messaging adapters without WORKER_MISCONFIGURED stub', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('resend.com')) {
        return new Response(JSON.stringify({ id: 're_wired_1' }), { status: 200 });
      }
      return new Response(JSON.stringify({ id: 'fb_wired_1' }), { status: 200 });
    });

    const socialAdapters = createDefaultSocialAdapters({ fetchImpl: fetchMock as unknown as typeof fetch });
    expect(Object.keys(socialAdapters)).toEqual(
      expect.arrayContaining([
        'meta_fb',
        'meta_ig',
        'meta_threads',
        'linkedin',
        'google_business',
        'youtube',
        'tiktok',
        'x_twitter',
        'pinterest',
      ])
    );

    const fbRes = await socialAdapters.meta_fb.publish({
      postId: 'p1',
      workspaceId: 'ws1',
      provider: 'meta_fb',
      integrationId: 'i1',
      caption: 'Hello',
      mediaUrls: [],
      credentials: { accessToken: 'tok', pageId: 'pg1' },
    });
    expect(fbRes.externalPostId).toBe('fb_wired_1');

    const deps = createDefaultWorkerDeps({
      fetchImpl: fetchMock as unknown as typeof fetch,
      resolveMessagingCredentials: async () => ({ apiKey: 're_key', fromEmail: 'hi@brand.com' }),
    });
    const dmReceipt = await executeDirectMessageJob(
      {
        workspaceId: 'ws1',
        organizationId: 'org1',
        channel: 'email',
        provider: 'resend_email',
        contactId: 'c1',
        to: 'user@example.com',
        subject: 'Wired test',
        body: 'Body',
        idempotencyKey: 'wired-dm-1',
      },
      deps
    );
    expect(dmReceipt.status).toBe('SENT');
    expect(dmReceipt.externalMessageId).toBe('re_wired_1');
  });

  it('resolves decrypted target credentials via repo.resolveTargetCredentials and assigns unique fallback DM keys', async () => {
    const publishSpy = vi.fn().mockResolvedValue({ externalPostId: 'fb_vault_1' });
    const resolveTargetCredentials = vi
      .fn()
      .mockResolvedValue({ accessToken: 'decrypted-fb-token', pageId: 'pg-42' });

    const outcome = await executeSocialDispatchJob(
      {
        postId: 'p-vault',
        workspaceId: 'ws1',
        targets: [{ provider: 'meta_fb', integrationId: 'int-fb-42' }],
        leaseToken: 'lease-v1',
      },
      { meta_fb: { publish: publishSpy } },
      { resolveTargetCredentials }
    );

    expect(outcome.nextState).toBe('PUBLISHED');
    expect(resolveTargetCredentials).toHaveBeenCalledWith('ws1', 'int-fb-42', 'meta_fb');
    expect(publishSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        credentials: { accessToken: 'decrypted-fb-token', pageId: 'pg-42' },
      })
    );

    const dmA = await executeDirectMessageJob(
      { workspaceId: 'ws1', organizationId: 'org1', channel: 'email', contactId: 'c1' },
      {
        preflight: () => ({ allowed: true }),
        send: vi.fn().mockResolvedValue({ externalMessageId: 're_1' }),
      }
    );
    const dmB = await executeDirectMessageJob(
      { workspaceId: 'ws1', organizationId: 'org1', channel: 'email', contactId: 'c1' },
      {
        preflight: () => ({ allowed: true }),
        send: vi.fn().mockResolvedValue({ externalMessageId: 're_2' }),
      }
    );
    expect(dmA.idempotencyKey).toMatch(/^msg:ws1:c1:email:[0-9a-f-]{8}$/);
    expect(dmB.idempotencyKey).toMatch(/^msg:ws1:c1:email:[0-9a-f-]{8}$/);
    expect(dmA.idempotencyKey).not.toBe(dmB.idempotencyKey);
  });

  it('enforces REDIS_DB=2 in shared mode, rejects blank WORKER_CONCURRENCY, and validates Mongo env when required', () => {
    expect(() =>
      parseWorkerEnv({
        DEPLOYMENT_MODE: 'shared',
        REDIS_DB: '0',
      })
    ).toThrow(/REDIS_DB/);

    expect(() =>
      parseWorkerEnv({
        DEPLOYMENT_MODE: 'shared',
        WORKER_CONCURRENCY: '   ',
      })
    ).toThrow(/WORKER_CONCURRENCY/);

    expect(() =>
      parseWorkerEnv(
        {
          DEPLOYMENT_MODE: 'shared',
          REDIS_DB: '2',
          WORKER_CONCURRENCY: '2',
        },
        { requireMongo: true }
      )
    ).toThrow(/MONGODB_URI/);
  });

  it('publishes truthfully via TikTokAdapter and PinterestAdapter and marks FAILED or DELIVERY_UNKNOWN on errors', async () => {
    const tiktokFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { publish_id: 'tt_pub_123' }, error: { code: 'ok', message: '' } }), { status: 200 })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code: 'spam_risk_too_many_posts', message: 'Rate limited' } }), { status: 429 })
      )
      .mockResolvedValueOnce(new Response('Gateway Timeout', { status: 504 }));

    const tiktok = new TikTokAdapter({ fetchImpl: tiktokFetch });
    const pinterestFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'pin_456' }), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'Invalid board' }), { status: 400 }))
      .mockResolvedValueOnce(new Response('Bad Gateway', { status: 502 }));

    const pinterest = new PinterestAdapter({ fetchImpl: pinterestFetch });

    // 1. Both succeed -> PUBLISHED
    const okOutcome = await executeSocialDispatchJob(
      {
        postId: 'p-tt-pin-1',
        workspaceId: 'ws1',
        title: 'Spring Reel',
        caption: 'New treatment launch',
        mediaUrls: ['https://cdn.example.com/reel.mp4'],
        targets: [
          { provider: 'tiktok', integrationId: 'int-tt', credentials: { accessToken: 'tt-tok' } },
          { provider: 'pinterest', integrationId: 'int-pin', credentials: { accessToken: 'pin-tok', boardId: 'board-1' } },
        ],
        leaseToken: 'lease-tt-1',
      },
      {
        tiktok: {
          publish: (input) =>
            tiktok.publish({
              title: input.title,
              caption: input.caption,
              mediaUrls: input.mediaUrls,
              credentials: { accessToken: input.credentials.accessToken ?? '' },
            }),
        },
        pinterest: {
          publish: (input) =>
            pinterest.publish({
              title: input.title,
              caption: input.caption,
              mediaUrls: input.mediaUrls,
              credentials: {
                accessToken: input.credentials.accessToken ?? '',
                boardId: input.credentials.boardId,
              },
            }),
        },
      }
    );
    expect(okOutcome.nextState).toBe('PUBLISHED');
    expect(okOutcome.targetResults[0]).toMatchObject({ provider: 'tiktok', status: 'PUBLISHED', externalPostId: 'tt_pub_123' });
    expect(okOutcome.targetResults[1]).toMatchObject({ provider: 'pinterest', status: 'PUBLISHED', externalPostId: 'pin_456' });
    expect(tiktokFetch.mock.calls[0][0]).toBe('https://open.tiktokapis.com/v2/post/publish/video/init/');
    expect(pinterestFetch.mock.calls[0][0]).toBe('https://api.pinterest.com/v5/pins');

    // 2. Missing media URL -> FAILED truthfully without hitting network
    const missingMediaOutcome = await executeSocialDispatchJob(
      {
        postId: 'p-tt-pin-missing',
        workspaceId: 'ws1',
        caption: 'No media',
        mediaUrls: [],
        targets: [
          { provider: 'tiktok', integrationId: 'int-tt', credentials: { accessToken: 'tt-tok' } },
          { provider: 'pinterest', integrationId: 'int-pin', credentials: { accessToken: 'pin-tok' } },
        ],
        leaseToken: 'lease-tt-2',
      },
      createDefaultSocialAdapters({ fetchImpl: tiktokFetch })
    );
    expect(missingMediaOutcome.nextState).toBe('FAILED');
    expect(missingMediaOutcome.targetResults.every((t) => t.status === 'FAILED')).toBe(true);

    // 3. 4xx API errors -> FAILED truthfully
    const failedOutcome = await executeSocialDispatchJob(
      {
        postId: 'p-tt-pin-4xx',
        workspaceId: 'ws1',
        caption: 'Error test',
        mediaUrls: ['https://cdn.example.com/media.mp4'],
        targets: [
          { provider: 'tiktok', integrationId: 'int-tt', credentials: { accessToken: 'tt-tok' } },
          { provider: 'pinterest', integrationId: 'int-pin', credentials: { accessToken: 'pin-tok' } },
        ],
        leaseToken: 'lease-tt-3',
      },
      {
        tiktok: {
          publish: (input) =>
            tiktok.publish({
              caption: input.caption,
              mediaUrls: input.mediaUrls,
              credentials: { accessToken: input.credentials.accessToken ?? '' },
            }),
        },
        pinterest: {
          publish: (input) =>
            pinterest.publish({
              caption: input.caption,
              mediaUrls: input.mediaUrls,
              credentials: { accessToken: input.credentials.accessToken ?? '' },
            }),
        },
      }
    );
    expect(failedOutcome.nextState).toBe('FAILED');
    expect(failedOutcome.targetResults[0].status).toBe('FAILED');
    expect(failedOutcome.targetResults[1].status).toBe('FAILED');

    // 4. 504 / 502 gateway errors -> DELIVERY_UNKNOWN truthfully
    const unknownOutcome = await executeSocialDispatchJob(
      {
        postId: 'p-tt-pin-5xx',
        workspaceId: 'ws1',
        caption: 'Ambiguous test',
        mediaUrls: ['https://cdn.example.com/media.mp4'],
        targets: [
          { provider: 'tiktok', integrationId: 'int-tt', credentials: { accessToken: 'tt-tok' } },
          { provider: 'pinterest', integrationId: 'int-pin', credentials: { accessToken: 'pin-tok' } },
        ],
        leaseToken: 'lease-tt-4',
      },
      {
        tiktok: {
          publish: (input) =>
            tiktok.publish({
              caption: input.caption,
              mediaUrls: input.mediaUrls,
              credentials: { accessToken: input.credentials.accessToken ?? '' },
            }),
        },
        pinterest: {
          publish: (input) =>
            pinterest.publish({
              caption: input.caption,
              mediaUrls: input.mediaUrls,
              credentials: { accessToken: input.credentials.accessToken ?? '' },
            }),
        },
      }
    );
    expect(unknownOutcome.nextState).toBe('DELIVERY_UNKNOWN');
    expect(unknownOutcome.reconciliationRequired).toBe(true);
    expect(unknownOutcome.targetResults[0].status).toBe('DELIVERY_UNKNOWN');
    expect(unknownOutcome.targetResults[1].status).toBe('DELIVERY_UNKNOWN');
  });
});
