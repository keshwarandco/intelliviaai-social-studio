import {
  createDecipheriv,
  createECDH,
  createPublicKey,
  createVerify,
  generateKeyPairSync,
  hkdfSync,
} from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  WebPushAdapter,
  WebPushError,
} from '../src/providers/web-push.adapter.js';
import { ProviderHttpError } from '../src/providers/http-client.js';
import { createDefaultWorkerDeps } from '../src/providers/registry.js';
import { executeDirectMessageJob } from '../src/queues/omnichannel-dispatch.worker.js';

function generateVapidKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pubJwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
  const privJwk = privateKey.export({ format: 'jwk' }) as { d: string };
  const rawPub = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(pubJwk.x, 'base64url'),
    Buffer.from(pubJwk.y, 'base64url'),
  ]);
  return {
    publicKey: rawPub.toString('base64url'),
    privateKey: privJwk.d,
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

function generateSubscriberKeys() {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');
  return {
    ecdh,
    p256dh: ecdh.getPublicKey().toString('base64url'),
    auth: auth.toString('base64url'),
    authBuf: auth,
  };
}

function decryptAes128GcmPayload(
  encryptedBody: Uint8Array,
  subscriber: ReturnType<typeof generateSubscriberKeys>
): string {
  const buf = Buffer.from(encryptedBody);
  const salt = buf.subarray(0, 16);
  const idlen = buf.readUInt8(20);
  const asPublic = buf.subarray(21, 21 + idlen);
  const ciphertextWithTag = buf.subarray(21 + idlen);
  const authTag = ciphertextWithTag.subarray(ciphertextWithTag.length - 16);
  const ciphertext = ciphertextWithTag.subarray(0, ciphertextWithTag.length - 16);

  const sharedSecret = subscriber.ecdh.computeSecret(asPublic);
  const uaPublic = Buffer.from(subscriber.p256dh, 'base64url');
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(
    hkdfSync('sha256', sharedSecret, subscriber.authBuf, keyInfo, 32)
  );
  const cek = Buffer.from(
    hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16)
  );
  const nonce = Buffer.from(
    hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12)
  );

  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  expect(decrypted[decrypted.length - 1]).toBe(0x02);
  return decrypted.subarray(0, decrypted.length - 1).toString('utf8');
}

describe('Task 5: WebPushAdapter (RFC 8291/8292 VAPID) & Worker Dispatch', () => {
  const publicDns = async () => [{ address: '142.250.180.4', family: 4 }];

  it('encrypts payload with RFC 8291 aes128gcm and signs RFC 8292 ES256 VAPID JWT', async () => {
    const vapid = generateVapidKeys();
    const subscriber = generateSubscriberKeys();
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;

    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(null, {
        status: 201,
        headers: { location: 'https://fcm.googleapis.com/fcm/send/msg-123' },
      });
    });

    const adapter = new WebPushAdapter({
      fetchImpl: fetchMock,
      dnsLookup: publicDns,
    });

    const res = await adapter.send({
      subscription: {
        endpoint: 'https://fcm.googleapis.com/fcm/send/sub-token-abc',
        keys: { p256dh: subscriber.p256dh, auth: subscriber.auth },
      },
      payload: {
        title: 'Appointment Reminder',
        body: 'Your consultation starts in 1 hour.',
        clickUrl: 'https://clinic.example.com/bookings/1',
        tag: 'appt-1',
      },
      credentials: {
        publicKey: vapid.publicKey,
        privateKey: vapid.privateKey,
        subject: 'mailto:alerts@intelliviaai.com',
      },
    });

    expect(res.externalMessageId).toBe('https://fcm.googleapis.com/fcm/send/msg-123');
    expect(capturedUrl).toBe('https://fcm.googleapis.com/fcm/send/sub-token-abc');
    expect(capturedInit?.method).toBe('POST');
    expect(capturedInit?.redirect).toBe('error');

    const headers = new Headers(capturedInit?.headers);
    expect(headers.get('content-encoding')).toBe('aes128gcm');
    expect(headers.get('content-type')).toBe('application/octet-stream');
    expect(headers.get('ttl')).toBe('86400');

    const authHeader = headers.get('authorization') ?? '';
    const match = /^vapid t=([^,]+),\s*k=(.+)$/.exec(authHeader);
    expect(match).not.toBeNull();
    const jwt = match![1]!;
    expect(match![2]).toBe(vapid.publicKey);

    const [hB64, pB64, sB64] = jwt.split('.');
    const claims = JSON.parse(Buffer.from(pB64!, 'base64url').toString('utf8')) as {
      aud: string;
      sub: string;
      exp: number;
    };
    expect(claims.aud).toBe('https://fcm.googleapis.com');
    expect(claims.sub).toBe('mailto:alerts@intelliviaai.com');
    expect(claims.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));

    const verify = createVerify('SHA256');
    verify.update(`${hB64}.${pB64}`);
    const sigOk = verify.verify(
      { key: createPublicKey(vapid.publicKeyPem), dsaEncoding: 'ieee-p1363' },
      Buffer.from(sB64!, 'base64url')
    );
    expect(sigOk).toBe(true);

    const plaintext = decryptAes128GcmPayload(
      capturedInit?.body as Uint8Array,
      subscriber
    );
    expect(JSON.parse(plaintext)).toEqual({
      title: 'Appointment Reminder',
      body: 'Your consultation starts in 1 hour.',
      clickUrl: 'https://clinic.example.com/bookings/1',
      tag: 'appt-1',
    });
  });

  it('enforces SSRF guards on push endpoints (HTTP, IP literals, private DNS) and blocks expo_push', async () => {
    const vapid = generateVapidKeys();
    const subscriber = generateSubscriberKeys();
    const fetchSpy = vi.fn<typeof fetch>();

    const adapter = new WebPushAdapter({
      fetchImpl: fetchSpy,
      dnsLookup: publicDns,
    });

    const badEndpoints = [
      'http://fcm.googleapis.com/fcm/send/insecure',
      'https://127.0.0.1/push',
      'https://169.254.169.254/latest/meta-data',
      'https://localhost/push',
      'https://push.internal/sub',
      'https://exp.host/--/api/v2/push/send',
    ];

    for (const endpoint of badEndpoints) {
      await expect(
        adapter.send({
          subscription: {
            endpoint,
            keys: { p256dh: subscriber.p256dh, auth: subscriber.auth },
          },
          payload: { title: 'Test', body: 'Blocked' },
          credentials: { publicKey: vapid.publicKey, privateKey: vapid.privateKey },
        })
      ).rejects.toBeInstanceOf(WebPushError);
    }

    const privateDnsAdapter = new WebPushAdapter({
      fetchImpl: fetchSpy,
      dnsLookup: async () => [{ address: '10.0.0.12', family: 4 }],
    });
    await expect(
      privateDnsAdapter.send({
        subscription: {
          endpoint: 'https://push.example.com/sub/123',
          keys: { p256dh: subscriber.p256dh, auth: subscriber.auth },
        },
        payload: { title: 'Test', body: 'Private DNS' },
        credentials: { publicKey: vapid.publicKey, privateKey: vapid.privateKey },
      })
    ).rejects.toThrow(/SSRF/i);

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('wraps upstream HTTP errors (410/502) and timeouts (504) cleanly without faking success', async () => {
    const vapid = generateVapidKeys();
    const subscriber = generateSubscriberKeys();

    const failAdapter = new WebPushAdapter({
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(
        new Response('Subscription expired', { status: 410 })
      ),
      dnsLookup: publicDns,
    });
    await expect(
      failAdapter.send({
        subscription: {
          endpoint: 'https://fcm.googleapis.com/fcm/send/gone',
          keys: { p256dh: subscriber.p256dh, auth: subscriber.auth },
        },
        payload: { title: 'Test', body: 'Expired' },
        credentials: { publicKey: vapid.publicKey, privateKey: vapid.privateKey },
      })
    ).rejects.toMatchObject({ statusCode: 410 });

    const timeoutErr = new Error('The operation was aborted due to timeout');
    timeoutErr.name = 'TimeoutError';
    const timeoutAdapter = new WebPushAdapter({
      fetchImpl: vi.fn<typeof fetch>().mockRejectedValue(timeoutErr),
      dnsLookup: publicDns,
    });
    await expect(
      timeoutAdapter.send({
        subscription: {
          endpoint: 'https://fcm.googleapis.com/fcm/send/slow',
          keys: { p256dh: subscriber.p256dh, auth: subscriber.auth },
        },
        payload: { title: 'Test', body: 'Slow' },
        credentials: { publicKey: vapid.publicKey, privateKey: vapid.privateKey },
      })
    ).rejects.toBeInstanceOf(ProviderHttpError);
  });

  it('wires web_push into createDefaultWorkerDeps and rejects expo_push', async () => {
    const vapid = generateVapidKeys();
    const subscriber = generateSubscriberKeys();
    const settleReservation = vi.fn().mockResolvedValue(undefined);
    const refundReservation = vi.fn().mockResolvedValue(undefined);
    const saveReceipt = vi.fn().mockResolvedValue(undefined);
    const updateWebPushStatus = vi.fn().mockResolvedValue(undefined);

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(null, {
        status: 201,
        headers: { location: 'https://fcm.googleapis.com/fcm/send/receipt-99' },
      })
    );

    const deps = createDefaultWorkerDeps({
      fetchImpl: fetchMock,
      dnsLookup: publicDns,
      resolveMessagingCredentials: async (_ws, provider) =>
        provider === 'web_push'
          ? { publicKey: vapid.publicKey, privateKey: vapid.privateKey }
          : null,
      creditLedger: { settleReservation, refundReservation },
      saveDeliveryReceipt: saveReceipt,
      updateWebPushStatus,
    });

    const sent = await executeDirectMessageJob(
      {
        receiptId: 'rec-wp-1',
        workspaceId: 'ws-1',
        organizationId: 'org-1',
        channel: 'web_push',
        provider: 'web_push',
        contactId: 'c-1',
        to: 'https://fcm.googleapis.com/fcm/send/sub-1',
        subject: 'Flash Offer',
        body: '20% off today only',
        webPushSubscription: {
          endpoint: 'https://fcm.googleapis.com/fcm/send/sub-1',
          keys: { p256dh: subscriber.p256dh, auth: subscriber.auth },
        },
        creditReservationKey: 'res-wp-1',
      },
      deps
    );

    expect(sent.status).toBe('SENT');
    expect(sent.provider).toBe('web_push');
    expect(sent.externalMessageId).toBe('https://fcm.googleapis.com/fcm/send/receipt-99');
    expect(settleReservation).toHaveBeenCalledWith('res-wp-1', 'org-1');
    expect(refundReservation).not.toHaveBeenCalled();
    expect(updateWebPushStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'ws-1',
        endpoint: 'https://fcm.googleapis.com/fcm/send/sub-1',
        status: 'ACTIVE',
        lastPushedAt: expect.any(Date),
      })
    );

    // 410 Gone marks subscription EXPIRED and refunds reserved credit
    const goneDeps = createDefaultWorkerDeps({
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response('Gone', { status: 410 })),
      dnsLookup: publicDns,
      resolveMessagingCredentials: async () => ({
        publicKey: vapid.publicKey,
        privateKey: vapid.privateKey,
      }),
      creditLedger: { settleReservation, refundReservation },
      saveDeliveryReceipt: saveReceipt,
      updateWebPushStatus,
    });
    const expired410 = await executeDirectMessageJob(
      {
        receiptId: 'rec-wp-410',
        workspaceId: 'ws-1',
        organizationId: 'org-1',
        channel: 'web_push',
        provider: 'web_push',
        contactId: 'c-1',
        to: 'https://fcm.googleapis.com/fcm/send/sub-gone',
        subject: 'Reminder',
        body: 'Gone test',
        webPushSubscription: {
          endpoint: 'https://fcm.googleapis.com/fcm/send/sub-gone',
          keys: { p256dh: subscriber.p256dh, auth: subscriber.auth },
        },
        creditReservationKey: 'res-wp-410',
      },
      goneDeps
    );
    expect(expired410.status).toBe('FAILED');
    expect(expired410.errorCode).toBe('SUBSCRIPTION_EXPIRED');
    expect(updateWebPushStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'ws-1',
        endpoint: 'https://fcm.googleapis.com/fcm/send/sub-gone',
        status: 'EXPIRED',
        lastError: expect.stringMatching(/410/),
      })
    );

    // 404 Not Found also marks subscription EXPIRED
    const notFoundDeps = createDefaultWorkerDeps({
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response('Not Found', { status: 404 })),
      dnsLookup: publicDns,
      resolveMessagingCredentials: async () => ({
        publicKey: vapid.publicKey,
        privateKey: vapid.privateKey,
      }),
      creditLedger: { settleReservation, refundReservation },
      saveDeliveryReceipt: saveReceipt,
      updateWebPushStatus,
    });
    const expired404 = await executeDirectMessageJob(
      {
        receiptId: 'rec-wp-404',
        workspaceId: 'ws-1',
        organizationId: 'org-1',
        channel: 'web_push',
        provider: 'web_push',
        contactId: 'c-1',
        to: 'https://fcm.googleapis.com/fcm/send/sub-404',
        subject: 'Reminder',
        body: '404 test',
        webPushSubscription: {
          endpoint: 'https://fcm.googleapis.com/fcm/send/sub-404',
          keys: { p256dh: subscriber.p256dh, auth: subscriber.auth },
        },
        creditReservationKey: 'res-wp-404',
      },
      notFoundDeps
    );
    expect(expired404.status).toBe('FAILED');
    expect(expired404.errorCode).toBe('SUBSCRIPTION_EXPIRED');
    expect(updateWebPushStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'ws-1',
        endpoint: 'https://fcm.googleapis.com/fcm/send/sub-404',
        status: 'EXPIRED',
        lastError: expect.stringMatching(/404/),
      })
    );

    const blockedExpo = await executeDirectMessageJob(
      {
        receiptId: 'rec-expo-1',
        workspaceId: 'ws-1',
        organizationId: 'org-1',
        channel: 'web_push',
        provider: 'expo_push',
        contactId: 'c-1',
        to: 'ExponentPushToken[abc]',
        body: 'Internal alert',
        creditReservationKey: 'res-expo-1',
      },
      deps
    );

    expect(blockedExpo.status).toBe('FAILED');
    expect(refundReservation).toHaveBeenCalledWith(
      'res-expo-1',
      expect.stringMatching(/expo_push/i),
      'org-1'
    );
  });
});
