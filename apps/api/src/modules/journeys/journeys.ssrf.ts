import { lookup } from 'node:dns/promises';
import net from 'node:net';
import { httpsPublicUrlSchema, isPublicHostname } from '@intellivia/shared';

export type DnsLookupFn = (
  hostname: string
) => Promise<Array<{ address: string; family: number }>>;

export class JourneyEvaluationError extends Error {
  public readonly code: string;
  public readonly retryable: boolean;

  constructor(message: string, code: string, retryable = false) {
    super(message);
    this.name = 'JourneyEvaluationError';
    this.code = code;
    this.retryable = retryable;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

const RESTRICTED_HEADER_NAMES = new Set([
  'host',
  'content-length',
  'content-type',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'te',
  'trailer',
  'proxy-connection',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'origin',
  'referer',
  'forwarded',
  'x-real-ip',
]);

const RESTRICTED_HEADER_PREFIXES = ['x-forwarded-', 'cf-'] as const;

function ipv4ToUint32(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    value = (value * 256) + n;
  }
  return value >>> 0;
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const num = ipv4ToUint32(ip);
  if (num === null) return true;
  const o1 = (num >>> 24) & 0xff;
  const o2 = (num >>> 16) & 0xff;
  const o3 = (num >>> 8) & 0xff;

  if (o1 === 0 || o1 === 10 || o1 === 127) return true;
  if (o1 === 100 && o2 >= 64 && o2 <= 127) return true; // CGNAT 100.64.0.0/10
  if (o1 === 169 && o2 === 254) return true; // Link-local / cloud metadata
  if (o1 === 172 && o2 >= 16 && o2 <= 31) return true; // RFC1918
  if (o1 === 192 && o2 === 0 && (o3 === 0 || o3 === 2)) return true;
  if (o1 === 192 && o2 === 168) return true; // RFC1918
  if (o1 === 198 && (o2 === 18 || o2 === 19)) return true; // Benchmark
  if (o1 === 198 && o2 === 51 && o3 === 100) return true; // TEST-NET-2
  if (o1 === 203 && o2 === 0 && o3 === 113) return true; // TEST-NET-3
  if (o1 >= 224) return true; // Multicast & reserved
  return false;
}

function parseIpv6Groups(raw: string): number[] | null {
  const clean = raw.trim().toLowerCase().split('%')[0] ?? '';
  if (!net.isIPv6(clean)) return null;

  // Handle embedded IPv4 tail (e.g., ::ffff:127.0.0.1)
  let normalized = clean;
  const lastColon = normalized.lastIndexOf(':');
  const tail = lastColon >= 0 ? normalized.slice(lastColon + 1) : '';
  if (tail.includes('.')) {
    const v4 = ipv4ToUint32(tail);
    if (v4 === null) return null;
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = normalized.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves[1] ? halves[1].split(':').filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 0) return null;

  const full = [...left, ...Array<string>(missing).fill('0'), ...right];
  if (full.length !== 8) return null;
  const groups: number[] = [];
  for (const hex of full) {
    if (!/^[0-9a-f]{1,4}$/.test(hex)) return null;
    groups.push(Number.parseInt(hex, 16));
  }
  return groups;
}

export function isPrivateOrReservedIp(rawAddress: string): boolean {
  const addr = rawAddress.trim().toLowerCase().split('%')[0] ?? '';
  if (net.isIPv4(addr)) return isPrivateOrReservedIpv4(addr);
  const groups = parseIpv6Groups(addr);
  if (!groups) return true;

  const allZeroExceptLast = groups.slice(0, 7).every((g) => g === 0);
  if (allZeroExceptLast && (groups[7] === 0 || groups[7] === 1)) return true; // :: and ::1
  if ((groups[0]! & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((groups[0]! & 0xffc0) === 0xfe80) return true; // fe80::/10 Link-local
  if ((groups[0]! & 0xff00) === 0xff00) return true; // ff00::/8 Multicast
  if (groups[0] === 0x0064 && groups[1] === 0xff9b && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0) {
    const mappedV4 = `${(groups[6]! >>> 8) & 0xff}.${groups[6]! & 0xff}.${(groups[7]! >>> 8) & 0xff}.${groups[7]! & 0xff}`;
    return isPrivateOrReservedIpv4(mappedV4);
  }
  // ::ffff:0:0/96 IPv4-mapped IPv6
  if (groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0xffff) {
    const mappedV4 = `${(groups[6]! >>> 8) & 0xff}.${groups[6]! & 0xff}.${(groups[7]! >>> 8) & 0xff}.${groups[7]! & 0xff}`;
    return isPrivateOrReservedIpv4(mappedV4);
  }
  return false;
}

/**
 * Validates outbound journey webhook URLs strictly using public HTTPS + DNS hostname checks.
 */
export function validatePublicWebhookUrl(rawUrl: unknown): URL {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    throw new JourneyEvaluationError('Webhook URL is required', 'SSRF_BLOCKED_URL', false);
  }
  const parsedSchema = httpsPublicUrlSchema.safeParse(rawUrl);
  if (!parsedSchema.success) {
    throw new JourneyEvaluationError(
      'Webhook URL rejected by SSRF guard: must be a public https URL',
      'SSRF_BLOCKED_URL',
      false
    );
  }
  const parsed = new URL(parsedSchema.data);
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    !isPublicHostname(parsed.hostname)
  ) {
    throw new JourneyEvaluationError(
      'Webhook URL rejected by SSRF guard: invalid or non-public host',
      'SSRF_BLOCKED_URL',
      false
    );
  }
  return parsed;
}

/**
 * Resolves webhook hostname via DNS and fails closed if any A/AAAA address is private, loopback,
 * link-local, metadata, or reserved.
 */
export async function assertSafePublicUrlWithDns(
  rawUrl: unknown,
  dnsLookup: DnsLookupFn = (hostname) => lookup(hostname, { all: true })
): Promise<URL> {
  const parsed = validatePublicWebhookUrl(rawUrl);
  let records: Array<{ address: string; family: number }>;
  try {
    records = await dnsLookup(parsed.hostname);
  } catch (err) {
    throw new JourneyEvaluationError(
      `Webhook DNS resolution failed: ${err instanceof Error ? err.message : String(err)}`,
      'SSRF_BLOCKED_URL',
      false
    );
  }
  if (!Array.isArray(records) || records.length === 0) {
    throw new JourneyEvaluationError(
      'Webhook URL rejected by SSRF guard: DNS returned no addresses',
      'SSRF_BLOCKED_URL',
      false
    );
  }
  for (const record of records) {
    if (!record?.address || isPrivateOrReservedIp(record.address)) {
      throw new JourneyEvaluationError(
        'Webhook URL rejected by SSRF guard: hostname resolved to a non-public IP address',
        'SSRF_BLOCKED_URL',
        false
      );
    }
  }
  return parsed;
}

/**
 * Sanitizes custom webhook headers by rejecting control characters and stripping restricted
 * hop-by-hop, routing, and credential headers.
 */
export function sanitizeWebhookHeaders(rawHeaders: unknown): Record<string, string> {
  if (!rawHeaders || typeof rawHeaders !== 'object' || Array.isArray(rawHeaders)) {
    return {};
  }
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (typeof value !== 'string') continue;
    const trimmedKey = key.trim();
    const lowerKey = trimmedKey.toLowerCase();
    if (!trimmedKey || /[\r\n\x00-\x1f\x7f:\s]/.test(trimmedKey)) continue;
    if (/[\r\n\x00-\x1f\x7f]/.test(value)) continue;
    if (
      RESTRICTED_HEADER_NAMES.has(lowerKey) ||
      RESTRICTED_HEADER_PREFIXES.some((prefix) => lowerKey.startsWith(prefix))
    ) {
      continue;
    }
    clean[trimmedKey] = value.trim();
  }
  return clean;
}
