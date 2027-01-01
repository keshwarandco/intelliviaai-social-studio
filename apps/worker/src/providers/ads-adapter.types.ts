import type { AdPlatform, CampaignObjective, SupportedCurrency, TargetCountry } from '@intellivia/shared';

export interface AdLaunchRequest {
  name: string;
  objective: CampaignObjective;
  currency: SupportedCurrency;
  dailyBudgetMinor: number;
  targetCountries: TargetCountry[];
  credentials: Record<string, string>;
}

export interface AdLaunchResult {
  externalCampaignId: string;
  externalAdSetId?: string;
  externalAdId?: string;
  status: 'ACTIVE';
}

export interface AdStatusUpdateRequest {
  externalCampaignId: string;
  status: 'ACTIVE' | 'PAUSED';
  credentials: Record<string, string>;
}

export interface AdMetricsFetchRequest {
  externalCampaignId: string;
  dateKey: string;
  credentials: Record<string, string>;
}

export interface ComputedAdMetrics {
  spendMinor: number;
  impressions: number;
  clicks: number;
  conversions: number;
  revenueMinor: number;
  cpcMinor: number;
  cpmMinor: number;
  ctrPercent: number;
  cplMinor: number;
  roas: number;
}

export interface AdPlatformAdapter {
  readonly platform: AdPlatform;
  launchCampaign(input: AdLaunchRequest): Promise<AdLaunchResult>;
  updateStatus(input: AdStatusUpdateRequest): Promise<{ status: 'ACTIVE' | 'PAUSED' }>;
  fetchDailyMetrics(input: AdMetricsFetchRequest): Promise<ComputedAdMetrics>;
}

/**
 * Derives integer minor-unit CPC/CPM/CPL and rounded CTR/ROAS metrics without division-by-zero.
 */
export function computeDerivedAdMetrics(raw: {
  spendMinor: number;
  impressions: number;
  clicks: number;
  conversions: number;
  revenueMinor: number;
}): ComputedAdMetrics {
  const spendMinor = Math.max(0, Math.round(raw.spendMinor));
  const impressions = Math.max(0, Math.round(raw.impressions));
  const clicks = Math.max(0, Math.round(raw.clicks));
  const conversions = Math.max(0, Math.round(raw.conversions));
  const revenueMinor = Math.max(0, Math.round(raw.revenueMinor));

  return {
    spendMinor,
    impressions,
    clicks,
    conversions,
    revenueMinor,
    cpcMinor: clicks > 0 ? Math.round(spendMinor / clicks) : 0,
    cpmMinor: impressions > 0 ? Math.round((spendMinor * 1000) / impressions) : 0,
    ctrPercent: impressions > 0 ? Number(((clicks * 100) / impressions).toFixed(4)) : 0,
    cplMinor: conversions > 0 ? Math.round(spendMinor / conversions) : 0,
    roas: spendMinor > 0 ? Number((revenueMinor / spendMinor).toFixed(4)) : 0,
  };
}
