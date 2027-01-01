import {
  httpsPublicUrlSchema,
  isPublicHostname,
  isValidCustomDomainHost,
} from '@intellivia/shared';

const PROVIDER_TIMEOUT_MS = 15_000;

export class DomainProviderError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, message: string, code: string) {
    super(message);
    this.name = 'DomainProviderError';
    this.statusCode = statusCode;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Validates custom CNAME hostnames against SSRF, host-header injection,
 * IP literals, internal domains, ports/paths, and intelliviaai.com spoofing.
 */
export function assertSafeCustomDomainHost(rawHost: unknown): string {
  if (typeof rawHost !== 'string') {
    throw new DomainProviderError(400, 'Hostname must be a non-empty string', 'INVALID_DOMAIN_HOST');
  }
  const normalized = rawHost.trim().toLowerCase();
  if (!isValidCustomDomainHost(normalized)) {
    throw new DomainProviderError(
      400,
      'Hostname must be a valid public CNAME domain (no IPs, ports, paths, internal hosts, or intelliviaai.com)',
      'INVALID_DOMAIN_HOST'
    );
  }
  return normalized;
}

/**
 * Validates short-link destination URLs strictly as public HTTPS URLs without
 * credentials, IP literals, internal hostnames, or control characters.
 */
export function assertSafeShortLinkUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== 'string' || /[\r\n\x00-\x1f\x7f]/.test(rawUrl)) {
    throw new DomainProviderError(
      400,
      'Short-link destination URL must be a valid public https URL',
      'UNSAFE_REDIRECT_URL'
    );
  }
  const parsedSchema = httpsPublicUrlSchema.safeParse(rawUrl);
  if (!parsedSchema.success) {
    throw new DomainProviderError(
      400,
      'Short-link destination URL must be a valid public https URL without credentials or internal hosts',
      'UNSAFE_REDIRECT_URL'
    );
  }
  const parsed = new URL(parsedSchema.data);
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    !isPublicHostname(parsed.hostname)
  ) {
    throw new DomainProviderError(
      400,
      'Short-link destination URL rejected by open-redirect/SSRF guard',
      'UNSAFE_REDIRECT_URL'
    );
  }
  return parsed.toString();
}

/**
 * Appends configured UTM tracking parameters if not already present on the destination URL
 * and re-validates safety before returning the redirect target.
 */
export function buildTrackedRedirectUrl(input: {
  destinationUrl: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
}): string {
  const safeBase = assertSafeShortLinkUrl(input.destinationUrl);
  const url = new URL(safeBase);
  if (input.utmSource && !url.searchParams.has('utm_source')) {
    url.searchParams.set('utm_source', input.utmSource);
  }
  if (input.utmMedium && !url.searchParams.has('utm_medium')) {
    url.searchParams.set('utm_medium', input.utmMedium);
  }
  if (input.utmCampaign && !url.searchParams.has('utm_campaign')) {
    url.searchParams.set('utm_campaign', input.utmCampaign);
  }
  return assertSafeShortLinkUrl(url.toString());
}

/**
 * Verifies a Cloudflare Turnstile response token via Cloudflare's siteverify endpoint.
 */
export async function verifyTurnstileToken(params: {
  secretKey: string;
  token: string;
  remoteIp?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ success: boolean; errorCodes?: string[] }> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const form = new URLSearchParams({
    secret: params.secretKey,
    response: params.token,
  });
  if (params.remoteIp) {
    form.set('remoteip', params.remoteIp);
  }
  const res = await fetchImpl('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new DomainProviderError(
      502,
      `Turnstile verification service returned ${res.status}`,
      'TURNSTILE_UPSTREAM_ERROR'
    );
  }
  const json = (await res.json()) as { success?: boolean; 'error-codes'?: string[] };
  return {
    success: json.success === true,
    errorCodes: json['error-codes'],
  };
}
