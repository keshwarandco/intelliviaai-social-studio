import type { IntegrationProvider } from '../../models/workspace-integration.model.js';
import type { ProviderProbe } from './integrations.service.js';
import { redactSecretValues } from './vault-crypto.js';

const PROBE_TIMEOUT_MS = 3000;

interface HttpProbeTarget {
  requiredKeys: string[];
  buildRequest: (secrets: Record<string, string>) => { url: string; headers: Record<string, string> };
}

const REQUIRED_CREDENTIAL_KEYS: Partial<Record<IntegrationProvider, string[]>> = {
  smsgatewayhub_dlt: ['apiKey', 'senderHeader', 'dltEntityId'],
  msg91_dlt: ['apiKey', 'senderHeader', 'dltEntityId'],
  web_push: ['publicKey', 'privateKey'],
};

const HTTP_PROBE_TARGETS: Partial<Record<IntegrationProvider, HttpProbeTarget>> = {
  openai: {
    requiredKeys: ['apiKey'],
    buildRequest: (s) => ({
      url: 'https://api.openai.com/v1/models',
      headers: { Authorization: `Bearer ${s.apiKey}` },
    }),
  },
  anthropic: {
    requiredKeys: ['apiKey'],
    buildRequest: (s) => ({
      url: 'https://api.anthropic.com/v1/models',
      headers: { 'x-api-key': s.apiKey, 'anthropic-version': '2023-06-01' },
    }),
  },
  google_gemini: {
    requiredKeys: ['apiKey'],
    buildRequest: (s) => ({
      url: 'https://generativelanguage.googleapis.com/v1beta/models',
      headers: { 'x-goog-api-key': s.apiKey },
    }),
  },
  resend_email: {
    requiredKeys: ['apiKey'],
    buildRequest: (s) => ({
      url: 'https://api.resend.com/domains',
      headers: { Authorization: `Bearer ${s.apiKey}` },
    }),
  },
  meta: {
    requiredKeys: ['accessToken'],
    buildRequest: (s) => ({
      url: 'https://graph.facebook.com/v21.0/me?fields=id',
      headers: { Authorization: `Bearer ${s.accessToken}` },
    }),
  },
  meta_whatsapp_cloud: {
    requiredKeys: ['accessToken', 'phoneNumberId'],
    buildRequest: (s) => ({
      url: `https://graph.facebook.com/v21.0/${encodeURIComponent(s.phoneNumberId)}`,
      headers: { Authorization: `Bearer ${s.accessToken}` },
    }),
  },
  twilio_sms: {
    requiredKeys: ['accountSid', 'authToken'],
    buildRequest: (s) => ({
      url: `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(s.accountSid)}.json`,
      headers: {
        Authorization: `Basic ${Buffer.from(`${s.accountSid}:${s.authToken}`).toString('base64')}`,
      },
    }),
  },
  linkedin: {
    requiredKeys: ['accessToken'],
    buildRequest: (s) => ({
      url: 'https://api.linkedin.com/v2/userinfo',
      headers: { Authorization: `Bearer ${s.accessToken}` },
    }),
  },
  x_twitter: {
    requiredKeys: ['accessToken'],
    buildRequest: (s) => ({
      url: 'https://api.x.com/2/users/me',
      headers: { Authorization: `Bearer ${s.accessToken}` },
    }),
  },
  youtube: {
    requiredKeys: ['accessToken'],
    buildRequest: (s) => ({
      url: 'https://openidconnect.googleapis.com/v1/userinfo',
      headers: { Authorization: `Bearer ${s.accessToken}` },
    }),
  },
  google_business: {
    requiredKeys: ['accessToken', 'locationName'],
    buildRequest: (s) => ({
      url: 'https://openidconnect.googleapis.com/v1/userinfo',
      headers: { Authorization: `Bearer ${s.accessToken}` },
    }),
  },
  tiktok: {
    requiredKeys: ['accessToken'],
    buildRequest: (s) => ({
      url: 'https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name',
      headers: { Authorization: `Bearer ${s.accessToken}` },
    }),
  },
  pinterest: {
    requiredKeys: ['accessToken'],
    buildRequest: (s) => ({
      url: 'https://api.pinterest.com/v5/user_account',
      headers: { Authorization: `Bearer ${s.accessToken}` },
    }),
  },
  runway: {
    requiredKeys: ['apiKey'],
    buildRequest: (s) => ({
      url: 'https://api.runwayml.com/v1/organization',
      headers: {
        Authorization: `Bearer ${s.apiKey}`,
        'X-Runway-Version': '2024-11-06',
      },
    }),
  },
};

export function createLiveIntegrationProbe(fetchImpl: typeof fetch = fetch): ProviderProbe {
  return async (ctx) => {
    const httpTarget = HTTP_PROBE_TARGETS[ctx.provider];
    const requiredKeys = httpTarget?.requiredKeys ?? REQUIRED_CREDENTIAL_KEYS[ctx.provider];
    if (requiredKeys) {
      const missing = requiredKeys.filter((k) => !ctx.secrets[k]?.trim());
      if (missing.length > 0) {
        return { ok: false, error: `Missing required credential field(s): ${missing.join(', ')}` };
      }
    } else if (Object.keys(ctx.secrets).length === 0) {
      return { ok: false, error: 'Integration credentials are not configured' };
    }

    if (!httpTarget) {
      return { ok: true };
    }

    try {
      const req = httpTarget.buildRequest(ctx.secrets);
      const res = await fetchImpl(req.url, {
        method: 'GET',
        headers: req.headers,
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      if (!res.ok) {
        return { ok: false, error: `Provider ${ctx.provider} probe returned HTTP ${res.status}` };
      }
      return { ok: true };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Probe request failed';
      return { ok: false, error: redactSecretValues(message, ctx.secrets) };
    }
  };
}
