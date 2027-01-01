import {
  computeDerivedAdMetrics,
  type AdLaunchRequest,
  type AdLaunchResult,
  type AdMetricsFetchRequest,
  type AdPlatformAdapter,
  type AdStatusUpdateRequest,
  type ComputedAdMetrics,
} from './ads-adapter.types.js';
import { executeProviderRequest, requireNonEmptyExternalId, type FetchLike } from './http-client.js';

/**
 * LinkedIn Marketing API adapter for B2B campaign creation, status changes, and analytics sync.
 */
export class LinkedInAdsAdapter implements AdPlatformAdapter {
  public readonly platform = 'linkedin_ads' as const;
  private readonly fetchImpl?: FetchLike;
  private readonly baseUrl: string;

  constructor(options: { fetchImpl?: FetchLike; baseUrl?: string } = {}) {
    this.fetchImpl = options.fetchImpl;
    this.baseUrl = (options.baseUrl ?? 'https://api.linkedin.com/rest').replace(/\/+$/, '');
  }

  private buildHeaders(accessToken: string): Record<string, string> {
    return {
      Authorization: `Bearer ${accessToken}`,
      'LinkedIn-Version': '202401',
      'X-Restli-Protocol-Version': '2.0.0',
    };
  }

  async launchCampaign(input: AdLaunchRequest): Promise<AdLaunchResult> {
    const accessToken = input.credentials.accessToken?.trim();
    const accountUrn =
      input.credentials.sponsoredAccountUrn?.trim() || input.credentials.adAccountId?.trim();
    if (!accessToken || !accountUrn) {
      throw new Error('LinkedIn Ads requires accessToken and sponsoredAccountUrn');
    }
    const res = await executeProviderRequest<{ id?: string | number }>({
      provider: 'linkedin_ads',
      url: `${this.baseUrl}/adAccounts/${encodeURIComponent(accountUrn)}/adCampaigns`,
      headers: this.buildHeaders(accessToken),
      body: {
        name: input.name,
        objectiveType: input.objective,
        status: 'ACTIVE',
        dailyBudget: {
          amount: (input.dailyBudgetMinor / 100).toFixed(2),
          currencyCode: input.currency,
        },
      },
      fetchImpl: this.fetchImpl,
    });

    const rawId = res.data.id !== undefined ? String(res.data.id) : res.headers.get('x-restli-id');
    return {
      externalCampaignId: requireNonEmptyExternalId('linkedin_ads', rawId),
      status: 'ACTIVE',
    };
  }

  async updateStatus(input: AdStatusUpdateRequest): Promise<{ status: 'ACTIVE' | 'PAUSED' }> {
    const accessToken = input.credentials.accessToken?.trim();
    const accountUrn =
      input.credentials.sponsoredAccountUrn?.trim() || input.credentials.adAccountId?.trim();
    if (!accessToken || !accountUrn || !input.externalCampaignId.trim()) {
      throw new Error('LinkedIn Ads status update requires accessToken, sponsoredAccountUrn, and externalCampaignId');
    }
    await executeProviderRequest({
      provider: 'linkedin_ads',
      url: `${this.baseUrl}/adAccounts/${encodeURIComponent(accountUrn)}/adCampaigns/${encodeURIComponent(input.externalCampaignId.trim())}`,
      headers: {
        ...this.buildHeaders(accessToken),
        'X-RestLi-Method': 'PARTIAL_UPDATE',
      },
      body: { patch: { $set: { status: input.status } } },
      fetchImpl: this.fetchImpl,
    });
    return { status: input.status };
  }

  async fetchDailyMetrics(input: AdMetricsFetchRequest): Promise<ComputedAdMetrics> {
    const accessToken = input.credentials.accessToken?.trim();
    if (!accessToken || !input.externalCampaignId.trim()) {
      throw new Error('LinkedIn Ads analytics requires accessToken and externalCampaignId');
    }
    const res = await executeProviderRequest<{
      elements?: Array<{
        costInLocalCurrency?: string;
        impressions?: number;
        clicks?: number;
        externalWebsiteConversions?: number;
        conversionValueInLocalCurrency?: string;
      }>;
    }>({
      provider: 'linkedin_ads',
      method: 'GET',
      url: `${this.baseUrl}/adAnalytics?q=analytics&campaigns=List(${encodeURIComponent(input.externalCampaignId.trim())})`,
      headers: this.buildHeaders(accessToken),
      fetchImpl: this.fetchImpl,
    });

    const el = res.data.elements?.[0];
    return computeDerivedAdMetrics({
      spendMinor: Math.round(Number(el?.costInLocalCurrency ?? 0) * 100),
      impressions: Number(el?.impressions ?? 0),
      clicks: Number(el?.clicks ?? 0),
      conversions: Number(el?.externalWebsiteConversions ?? 0),
      revenueMinor: Math.round(Number(el?.conversionValueInLocalCurrency ?? 0) * 100),
    });
  }
}
