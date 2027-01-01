import type { CustomDomainProvider } from '@intellivia/shared';
import type { CustomDomainStatus } from '../../models/custom-domain.model.js';
import {
  createCalendarBookingClient,
  type CalendarBookingClient,
  type CalendarBookingInput,
  type CalendarBookingResult,
} from './booking.client.js';
import {
  DomainProviderError,
  assertSafeCustomDomainHost,
  assertSafeShortLinkUrl,
  buildTrackedRedirectUrl,
  safeProviderFetch,
  verifyTurnstileToken,
} from './funnels.guards.js';

export {
  DomainProviderError,
  assertSafeCustomDomainHost,
  assertSafeShortLinkUrl,
  buildTrackedRedirectUrl,
  createCalendarBookingClient,
  verifyTurnstileToken,
};
export type { CalendarBookingClient, CalendarBookingInput, CalendarBookingResult };

export interface DomainProvisionResult {
  providerDomainId: string;
  status: CustomDomainStatus;
  cnameTarget: string;
  txtVerificationName?: string;
  txtVerificationValue?: string;
  sslStatus?: string;
}

export interface DomainProviderClient {
  provisionDomain(input: {
    hostname: string;
    provider: CustomDomainProvider;
  }): Promise<DomainProvisionResult>;
  verifyDomain(input: {
    hostname: string;
    provider: CustomDomainProvider;
    providerDomainId?: string;
  }): Promise<DomainProvisionResult>;
}

export interface CompositeDomainProviderOptions {
  cloudflareApiToken?: string;
  cloudflareZoneId?: string;
  cloudflareCnameTarget?: string;
  vercelToken?: string;
  vercelProjectId?: string;
  vercelTeamId?: string;
  vercelCnameTarget?: string;
  fetchImpl?: typeof fetch;
}

function mapCloudflareResult(
  result: {
    id?: string;
    status?: string;
    ssl?: { status?: string };
    ownership_verification?: { name?: string; value?: string };
  },
  cnameTarget: string,
  fallbackId: string
): DomainProvisionResult {
  const sslStatus = result.ssl?.status;
  const isActive =
    result.status === 'active' && (sslStatus === undefined || sslStatus === 'active');
  return {
    providerDomainId: result.id ?? fallbackId,
    status: isActive ? 'ACTIVE' : 'PENDING_DNS',
    cnameTarget,
    ...(result.ownership_verification?.name
      ? { txtVerificationName: result.ownership_verification.name }
      : {}),
    ...(result.ownership_verification?.value
      ? { txtVerificationValue: result.ownership_verification.value }
      : {}),
    ...(sslStatus ? { sslStatus } : {}),
  };
}

function mapVercelResult(
  json: {
    name?: string;
    verified?: boolean;
    verification?: Array<{ type?: string; domain?: string; value?: string }>;
  },
  cnameTarget: string,
  hostname: string
): DomainProvisionResult {
  const txt = json.verification?.find((item) => item.type?.toUpperCase() === 'TXT');
  return {
    providerDomainId: json.name ?? hostname,
    status: json.verified === true ? 'ACTIVE' : 'PENDING_DNS',
    cnameTarget,
    ...(txt?.domain ? { txtVerificationName: txt.domain } : {}),
    ...(txt?.value ? { txtVerificationValue: txt.value } : {}),
    sslStatus: json.verified === true ? 'active' : 'pending_validation',
  };
}

/**
 * Creates a real Cloudflare for SaaS + Vercel Domains API client using bounded fetch calls.
 * Never simulates success when credentials are missing or upstream APIs fail.
 */
export function createCompositeDomainProvider(
  options: CompositeDomainProviderOptions
): DomainProviderClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const cfTarget = options.cloudflareCnameTarget?.trim() || 'go.intelliviaai.com';
  const vercelTarget = options.vercelCnameTarget?.trim() || 'cname.vercel-dns.com';

  const requireCloudflare = () => {
    const token = options.cloudflareApiToken?.trim();
    const zoneId = options.cloudflareZoneId?.trim();
    if (!token || !zoneId) {
      throw new DomainProviderError(
        503,
        'Cloudflare for SaaS credentials are not configured',
        'DOMAIN_PROVIDER_UNCONFIGURED'
      );
    }
    return { token, zoneId };
  };

  const requireVercel = () => {
    const token = options.vercelToken?.trim();
    const projectId = options.vercelProjectId?.trim();
    if (!token || !projectId) {
      throw new DomainProviderError(
        503,
        'Vercel Domains credentials are not configured',
        'DOMAIN_PROVIDER_UNCONFIGURED'
      );
    }
    const teamQuery = options.vercelTeamId?.trim()
      ? `?teamId=${encodeURIComponent(options.vercelTeamId.trim())}`
      : '';
    return { token, projectId, teamQuery };
  };

  return {
    async provisionDomain({ hostname, provider }) {
      const safeHost = assertSafeCustomDomainHost(hostname);
      if (provider === 'cloudflare_saas') {
        const { token, zoneId } = requireCloudflare();
        const res = await safeProviderFetch(
          fetchImpl,
          `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zoneId)}/custom_hostnames`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              hostname: safeHost,
              ssl: { method: 'txt', type: 'dv', settings: { min_tls_version: '1.2' } },
            }),
          },
          'Cloudflare custom hostname provisioning',
          'DOMAIN_PROVIDER'
        );
        const json = (await res.json().catch(() => ({}))) as {
          success?: boolean;
          errors?: Array<{ message?: string }>;
          result?: {
            id?: string;
            status?: string;
            ssl?: { status?: string };
            ownership_verification?: { name?: string; value?: string };
          };
        };
        if (!res.ok || json.success === false || !json.result) {
          const msg = json.errors?.[0]?.message ?? `Cloudflare custom hostname error (${res.status})`;
          throw new DomainProviderError(502, msg, 'DOMAIN_PROVIDER_UPSTREAM_FAILED');
        }
        return mapCloudflareResult(json.result, cfTarget, safeHost);
      }

      const { token, projectId, teamQuery } = requireVercel();
      const res = await safeProviderFetch(
        fetchImpl,
        `https://api.vercel.com/v10/projects/${encodeURIComponent(projectId)}/domains${teamQuery}`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ name: safeHost }),
        },
        'Vercel domain provisioning',
        'DOMAIN_PROVIDER'
      );
      const json = (await res.json().catch(() => ({}))) as {
        name?: string;
        verified?: boolean;
        verification?: Array<{ type?: string; domain?: string; value?: string }>;
        error?: { message?: string };
      };
      if (!res.ok) {
        throw new DomainProviderError(
          502,
          json.error?.message ?? `Vercel domains API error (${res.status})`,
          'DOMAIN_PROVIDER_UPSTREAM_FAILED'
        );
      }
      return mapVercelResult(json, vercelTarget, safeHost);
    },

    async verifyDomain({ hostname, provider, providerDomainId }) {
      const safeHost = assertSafeCustomDomainHost(hostname);
      if (provider === 'cloudflare_saas') {
        const { token, zoneId } = requireCloudflare();
        const url = providerDomainId
          ? `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zoneId)}/custom_hostnames/${encodeURIComponent(providerDomainId)}`
          : `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zoneId)}/custom_hostnames?hostname=${encodeURIComponent(safeHost)}`;
        const res = await safeProviderFetch(
          fetchImpl,
          url,
          {
            method: 'GET',
            headers: { authorization: `Bearer ${token}` },
          },
          'Cloudflare custom hostname verification',
          'DOMAIN_VERIFY'
        );
        const json = (await res.json().catch(() => ({}))) as {
          success?: boolean;
          errors?: Array<{ message?: string }>;
          result?:
            | {
                id?: string;
                status?: string;
                ssl?: { status?: string };
                ownership_verification?: { name?: string; value?: string };
              }
            | Array<{
                id?: string;
                status?: string;
                ssl?: { status?: string };
                ownership_verification?: { name?: string; value?: string };
              }>;
        };
        const record = Array.isArray(json.result) ? json.result[0] : json.result;
        if (!res.ok || json.success === false || !record) {
          const msg = json.errors?.[0]?.message ?? `Cloudflare verify failed (${res.status})`;
          throw new DomainProviderError(502, msg, 'DOMAIN_VERIFY_UPSTREAM_FAILED');
        }
        return mapCloudflareResult(record, cfTarget, providerDomainId ?? safeHost);
      }

      const { token, projectId, teamQuery } = requireVercel();
      const res = await safeProviderFetch(
        fetchImpl,
        `https://api.vercel.com/v9/projects/${encodeURIComponent(projectId)}/domains/${encodeURIComponent(safeHost)}/verify${teamQuery}`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${token}` },
        },
        'Vercel domain verification',
        'DOMAIN_VERIFY'
      );
      const json = (await res.json().catch(() => ({}))) as {
        name?: string;
        verified?: boolean;
        verification?: Array<{ type?: string; domain?: string; value?: string }>;
        error?: { message?: string };
      };
      if (!res.ok) {
        throw new DomainProviderError(
          502,
          json.error?.message ?? `Vercel verify failed (${res.status})`,
          'DOMAIN_VERIFY_UPSTREAM_FAILED'
        );
      }
      return mapVercelResult(json, vercelTarget, safeHost);
    },
  };
}
