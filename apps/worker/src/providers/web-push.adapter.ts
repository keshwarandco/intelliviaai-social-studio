import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  createSign,
  hkdfSync,
  randomBytes,
  randomUUID,
  type KeyObject,
} from 'node:crypto';
import { lookup } from 'node:dns/promises';
import net from 'node:net';
import { httpsPublicUrlSchema, isPublicHostname } from '@intellivia/shared';
import { ProviderHttpError, type FetchLike } from './http-client.js';

export type WebPushDnsLookupFn = (
  hostname: string
) => Promise<Array<{ address: string; family: number }>>;

export class WebPushError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(message: string, code: string, statusCode = 400) {
    super(message);
    this.name = 'WebPushError';
    this.code = code;
    this.statusCode = statusCode;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface WebPushSubscriptionInput {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

export interface WebPushPayloadInput {
  title: string;
  body: string;
  clickUrl?: string;
  iconUrl?: string;
  tag?: string;
}

export interface WebPushCredentialsInput {
  publicKey: string;
  privateKey: string;
  subject?: string;
}

export interface WebPushSendInput {
  subscription: WebPushSubscriptionInput;
  payload: WebPushPayloadInput;
  credentials: WebPushCredentialsInput;
  ttlSeconds?: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_TTL_SECONDS = 86_400;
const DEFAULT_VAPID_SUBJECT = 'mailto:push@intelliviaai.com';
const EXPO_PUSH_HOSTS = new Set(['exp.host', 'api.expo.dev', 'expo.dev']);

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [o1, o2, o3] = parts as [number, number, number, number];
  if (o1 === 0 || o1 === 10 || o1 === 127) return true;
  if (o1 === 100 && o2 >= 64 && o2 <= 127) return true;
  if (o1 === 169 && o2 === 254) return true;
  if (o1 === 172 && o2 >= 16 && o2 <= 31) return true;
  if (o1 === 192 && o2 === 0 && (o3 === 0 || o3 === 2)) return true;
  if (o1 === 192 && o2 === 168) return true;
  if (o1 === 198 && (o2 === 18 || o2 === 19 || (o2 === 51 && o3 === 100))) return true;
  if (o1 === 203 && o2 === 0 && o3 === 113) return true;
  return o1 >= 224;
}

function isBlockedIp(rawAddress: string): boolean {
  const addr = rawAddress.trim().toLowerCase().split('%')[0] ?? '';
  if (net.isIPv4(addr)) return isPrivateOrReservedIpv4(addr);
  if (!net.isIPv6(addr)) return true;
  if (addr === '::' || addr === '::1') return true;
  if (addr.startsWith('fc') || addr.startsWith('fd') || addr.startsWith('fe8') || addr.startsWith('fe9') || addr.startsWith('fea') || addr.startsWith('feb') || addr.startsWith('ff')) {
    return true;
  }
  const mappedPrefix = '::ffff:';
  if (addr.startsWith(mappedPrefix)) {
    const tail = addr.slice(mappedPrefix.length);
    if (net.isIPv4(tail)) return isPrivateOrReservedIpv4(tail);
  }
  return false;
}

async function assertSafeWebPushEndpoint(
  rawEndpoint: string,
  dnsLookup: WebPushDnsLookupFn
): Promise<URL> {
  const parsedSchema = httpsPublicUrlSchema.safeParse(rawEndpoint);
  if (!parsedSchema.success) {
    throw new WebPushError(
      'Web push endpoint rejected by SSRF guard: must be a public https URL',
      'SSRF_BLOCKED_URL',
      400
    );
  }
  const url = new URL(parsedSchema.data);
  const host = url.hostname.toLowerCase();
  if (EXPO_PUSH_HOSTS.has(host) || host.endsWith('.exp.host')) {
    throw new WebPushError(
      'WebPushAdapter handles outbound customer web_push (VAPID) only; expo_push is reserved for internal mobile team alerts',
      'EXPO_PUSH_FORBIDDEN',
      400
    );
  }
  if (!isPublicHostname(host)) {
    throw new WebPushError(
      'Web push endpoint rejected by SSRF guard: invalid host',
      'SSRF_BLOCKED_URL',
      400
    );
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await dnsLookup(host);
  } catch (err) {
    throw new WebPushError(
      `Web push DNS resolution failed: ${err instanceof Error ? err.message : String(err)}`,
      'SSRF_BLOCKED_URL',
      400
    );
  }
  if (!Array.isArray(records) || records.length === 0) {
    throw new WebPushError(
      'Web push endpoint rejected by SSRF guard: DNS returned no addresses',
      'SSRF_BLOCKED_URL',
      400
    );
  }
  for (const rec of records) {
    if (!rec?.address || isBlockedIp(rec.address)) {
      throw new WebPushError(
        'Web push endpoint rejected by SSRF guard: resolved to private or reserved IP',
        'SSRF_BLOCKED_URL',
        400
      );
    }
  }
  return url;
}

function importVapidPrivateKey(publicKeyB64: string, privateKeyRaw: string): KeyObject {
  const trimmedPriv = privateKeyRaw.trim();
  if (trimmedPriv.startsWith('-----BEGIN')) {
    return createPrivateKey(trimmedPriv);
  }
  const pubBuf = Buffer.from(publicKeyB64.trim(), 'base64url');
  const privBuf = Buffer.from(trimmedPriv, 'base64url');
  if (pubBuf.length !== 65 || pubBuf[0] !== 0x04 || privBuf.length !== 32) {
    throw new WebPushError(
      'Invalid VAPID P-256 keypair format',
      'INVALID_VAPID_KEYS',
      400
    );
  }
  return createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: pubBuf.subarray(1, 33).toString('base64url'),
      y: pubBuf.subarray(33, 65).toString('base64url'),
      d: privBuf.toString('base64url'),
    },
    format: 'jwk',
  });
}

function buildVapidJwt(params: {
  audience: string;
  subject: string;
  publicKey: string;
  privateKey: string;
  nowMs: number;
}): string {
  const key = importVapidPrivateKey(params.publicKey, params.privateKey);
  const header = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' }), 'utf8').toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      aud: params.audience,
      exp: Math.floor(params.nowMs / 1000) + 12 * 3600,
      sub: params.subject,
    }),
    'utf8'
  ).toString('base64url');
  const signingInput = `${header}.${payload}`;
  const signer = createSign('SHA256');
  signer.update(signingInput);
  const signature = signer.sign({ key, dsaEncoding: 'ieee-p1363' });
  return `${signingInput}.${signature.toString('base64url')}`;
}

function encryptAes128GcmPayload(
  plaintext: Buffer,
  p256dhB64: string,
  authB64: string
): Buffer {
  const uaPublic = Buffer.from(p256dhB64.trim(), 'base64url');
  const authSecret = Buffer.from(authB64.trim(), 'base64url');
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04 || authSecret.length < 16) {
    throw new WebPushError(
      'Invalid Web Push subscription p256dh/auth keys',
      'INVALID_SUBSCRIPTION_KEYS',
      400
    );
  }

  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const sharedSecret = ecdh.computeSecret(uaPublic);
  const salt = randomBytes(16);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', sharedSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(
    hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16)
  );
  const nonce = Buffer.from(
    hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12)
  );

  const paddedPlaintext = Buffer.concat([plaintext, Buffer.from([0x02])]);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const encrypted = Buffer.concat([cipher.update(paddedPlaintext), cipher.final(), cipher.getAuthTag()]);

  const rsBuf = Buffer.alloc(4);
  rsBuf.writeUInt32BE(4096, 0);
  const idlenBuf = Buffer.from([asPublic.length]);

  return Buffer.concat([salt, rsBuf, idlenBuf, asPublic, encrypted]);
}

/**
 * Outbound customer `web_push` adapter implementing RFC 8291 (`aes128gcm`) payload
 * encryption and RFC 8292 (VAPID ES256) authentication. Excludes internal `expo_push`.
 */
export class WebPushAdapter {
  private readonly fetchImpl: FetchLike;
  private readonly dnsLookup: WebPushDnsLookupFn;
  private readonly timeoutMs: number;
  private readonly now: () => Date;

  constructor(options: {
    fetchImpl?: FetchLike;
    dnsLookup?: WebPushDnsLookupFn;
    timeoutMs?: number;
    now?: () => Date;
  } = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.dnsLookup = options.dnsLookup ?? ((hostname) => lookup(hostname, { all: true }));
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.now = options.now ?? (() => new Date());
  }

  async send(input: WebPushSendInput): Promise<{ externalMessageId: string }> {
    const publicKey = input.credentials.publicKey?.trim();
    const privateKey = input.credentials.privateKey?.trim();
    if (!publicKey || !privateKey) {
      throw new WebPushError(
        'web_push VAPID publicKey and privateKey are required',
        'MISSING_VAPID_CREDENTIALS',
        400
      );
    }

    const endpointUrl = await assertSafeWebPushEndpoint(
      input.subscription.endpoint,
      this.dnsLookup
    );

    const rawSubject = input.credentials.subject?.trim() || DEFAULT_VAPID_SUBJECT;
    const subject =
      rawSubject.startsWith('mailto:') || rawSubject.startsWith('https://')
        ? rawSubject
        : `mailto:${rawSubject}`;

    const jwt = buildVapidJwt({
      audience: endpointUrl.origin,
      subject,
      publicKey,
      privateKey,
      nowMs: this.now().getTime(),
    });

    const bodyJson = Buffer.from(
      JSON.stringify({
        title: input.payload.title,
        body: input.payload.body,
        ...(input.payload.clickUrl ? { clickUrl: input.payload.clickUrl } : {}),
        ...(input.payload.iconUrl ? { iconUrl: input.payload.iconUrl } : {}),
        ...(input.payload.tag ? { tag: input.payload.tag } : {}),
      }),
      'utf8'
    );

    const encryptedBody = encryptAes128GcmPayload(
      bodyJson,
      input.subscription.keys.p256dh,
      input.subscription.keys.auth
    );

    const ttl = Math.max(60, Math.min(2_419_200, Math.floor(input.ttlSeconds ?? DEFAULT_TTL_SECONDS)));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    let response: Response;
    try {
      response = await this.fetchImpl(endpointUrl.toString(), {
        method: 'POST',
        headers: {
          'content-type': 'application/octet-stream',
          'content-encoding': 'aes128gcm',
          ttl: String(ttl),
          urgency: 'normal',
          authorization: `vapid t=${jwt}, k=${publicKey}`,
        },
        body: encryptedBody,
        redirect: 'error',
        signal: controller.signal,
      });
    } catch (err) {
      if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
        throw new ProviderHttpError(
          'web_push',
          504,
          `web_push request timed out after ${this.timeoutMs}ms`,
          'ETIMEDOUT'
        );
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new ProviderHttpError(
        'web_push',
        response.status,
        `web_push HTTP ${response.status}: ${detail.slice(0, 300)}`.trim()
      );
    }

    const locationHeader = response.headers.get('location')?.trim();
    const msgIdHeader =
      response.headers.get('x-wns-msg-id')?.trim() ||
      response.headers.get('apns-id')?.trim() ||
      response.headers.get('x-message-id')?.trim();

    return {
      externalMessageId: locationHeader || msgIdHeader || `webpush:${randomUUID()}`,
    };
  }
}
