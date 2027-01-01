import { executeProviderRequest, type FetchLike } from './http-client.js';

export interface HashedUserData {
  em?: string;
  ph?: string;
  fn?: string;
  ln?: string;
  country?: string;
}

export interface ConversionPayload {
  idempotencyKey: string;
  eventName: string;
  eventTimeUnix: number;
  valueMinor?: number;
  currency?: string;
  fbp?: string;
  fbc?: string;
  gclid?: string;
  eventSourceUrl?: string;
  hashedUserData: HashedUserData;
}

/**
 * Meta Conversions API (CAPI) client transmitting ONLY pre-hashed SHA-256 PII (`em`, `ph`, `fn`, `ln`).
 */
export class MetaCapiAdapter {
  private readonly fetchImpl?: FetchLike;
  private readonly baseUrl: string;

  constructor(options: { fetchImpl?: FetchLike; baseUrl?: string } = {}) {
    this.fetchImpl = options.fetchImpl;
    this.baseUrl = (options.baseUrl ?? 'https://graph.facebook.com/v21.0').replace(/\/+$/, '');
  }

  async sendConversion(input: {
    conversion: ConversionPayload;
    credentials: Record<string, string>;
  }): Promise<{ traceId?: string }> {
    const pixelId = input.credentials.pixelId?.trim() || input.credentials.metaPixelId?.trim();
    const accessToken =
      input.credentials.capiAccessToken?.trim() || input.credentials.accessToken?.trim();
    if (!pixelId || !accessToken) {
      throw new Error('Meta CAPI requires pixelId (or metaPixelId) and capiAccessToken/accessToken');
    }

    const userData: Record<string, unknown> = {
      ...(input.conversion.hashedUserData.em ? { em: [input.conversion.hashedUserData.em] } : {}),
      ...(input.conversion.hashedUserData.ph ? { ph: [input.conversion.hashedUserData.ph] } : {}),
      ...(input.conversion.hashedUserData.fn ? { fn: [input.conversion.hashedUserData.fn] } : {}),
      ...(input.conversion.hashedUserData.ln ? { ln: [input.conversion.hashedUserData.ln] } : {}),
      ...(input.conversion.fbp ? { fbp: input.conversion.fbp } : {}),
      ...(input.conversion.fbc ? { fbc: input.conversion.fbc } : {}),
    };

    const res = await executeProviderRequest<{ events_received?: number; fbtrace_id?: string }>({
      provider: 'meta_capi',
      url: `${this.baseUrl}/${encodeURIComponent(pixelId)}/events`,
      headers: { Authorization: `Bearer ${accessToken}` },
      body: {
        data: [
          {
            event_name: input.conversion.eventName,
            event_time: input.conversion.eventTimeUnix,
            event_id: input.conversion.idempotencyKey,
            action_source: 'website',
            ...(input.conversion.eventSourceUrl ? { event_source_url: input.conversion.eventSourceUrl } : {}),
            user_data: userData,
            ...(input.conversion.valueMinor !== undefined && input.conversion.currency
              ? {
                  custom_data: {
                    currency: input.conversion.currency,
                    value: Number((input.conversion.valueMinor / 100).toFixed(2)),
                  },
                }
              : {}),
          },
        ],
      },
      fetchImpl: this.fetchImpl,
    });

    if (!res.data.events_received || res.data.events_received < 1) {
      throw new Error('Meta CAPI rejected conversion payload (events_received < 1)');
    }
    return { traceId: res.data.fbtrace_id };
  }
}

function formatGoogleAdsDateTime(eventTimeUnix: number): string {
  const iso = new Date(eventTimeUnix * 1000).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)}+00:00`;
}

/**
 * Google Ads Enhanced Conversions adapter transmitting ONLY SHA-256 hashed identifiers and click IDs.
 */
export class GoogleEnhancedConversionsAdapter {
  private readonly fetchImpl?: FetchLike;
  private readonly baseUrl: string;

  constructor(options: { fetchImpl?: FetchLike; baseUrl?: string } = {}) {
    this.fetchImpl = options.fetchImpl;
    this.baseUrl = (options.baseUrl ?? 'https://googleads.googleapis.com/v18').replace(/\/+$/, '');
  }

  private async resolveBearerToken(creds: Record<string, string>): Promise<string> {
    const direct = creds.accessToken?.trim();
    if (direct) return direct;
    const refreshToken = creds.refreshToken?.trim();
    const clientId = creds.clientId?.trim();
    const clientSecret = creds.clientSecret?.trim();
    if (!refreshToken || !clientId || !clientSecret) {
      throw new Error(
        'Google Enhanced Conversions requires accessToken (or refreshToken with clientId and clientSecret)'
      );
    }
    const tokenRes = await executeProviderRequest<{ access_token?: string }>({
      provider: 'google_oauth',
      url: 'https://oauth2.googleapis.com/token',
      isFormUrlEncoded: true,
      body: {
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: clientId,
        client_secret: clientSecret,
      },
      fetchImpl: this.fetchImpl,
    });
    const minted = tokenRes.data.access_token?.trim();
    if (!minted) {
      throw new Error('Google OAuth token exchange did not return an access_token');
    }
    return minted;
  }

  async sendConversion(input: {
    conversion: ConversionPayload;
    credentials: Record<string, string>;
  }): Promise<{ uploaded: boolean }> {
    const developerToken = input.credentials.developerToken?.trim();
    const rawCustomerId = input.credentials.customerId?.trim();
    const conversionActionId =
      input.credentials.conversionActionId?.trim() || input.credentials.conversionAction?.trim();
    if (!developerToken || !rawCustomerId || !conversionActionId) {
      throw new Error(
        'Google Enhanced Conversions requires developerToken, customerId, conversionActionId'
      );
    }
    const accessToken = await this.resolveBearerToken(input.credentials);
    const customerId = rawCustomerId.replace(/[^0-9]/g, '');

    const userIdentifiers: Array<Record<string, string>> = [];
    if (input.conversion.hashedUserData.em) {
      userIdentifiers.push({ hashedEmail: input.conversion.hashedUserData.em });
    }
    if (input.conversion.hashedUserData.ph) {
      userIdentifiers.push({ hashedPhoneNumber: input.conversion.hashedUserData.ph });
    }

    const conversionAction = conversionActionId.includes('/')
      ? conversionActionId
      : `customers/${customerId}/conversionActions/${conversionActionId}`;

    await executeProviderRequest({
      provider: 'google_enhanced',
      url: `${this.baseUrl}/customers/${customerId}:uploadClickConversions`,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'developer-token': developerToken,
      },
      body: {
        conversions: [
          {
            conversionAction,
            conversionDateTime: formatGoogleAdsDateTime(input.conversion.eventTimeUnix),
            orderId: input.conversion.idempotencyKey,
            ...(input.conversion.gclid ? { gclid: input.conversion.gclid } : {}),
            ...(userIdentifiers.length > 0 ? { userIdentifiers } : {}),
            ...(input.conversion.valueMinor !== undefined && input.conversion.currency
              ? {
                  conversionValue: Number((input.conversion.valueMinor / 100).toFixed(2)),
                  currencyCode: input.conversion.currency,
                }
              : {}),
          },
        ],
        partialFailure: true,
      },
      fetchImpl: this.fetchImpl,
    });

    return { uploaded: true };
  }
}
