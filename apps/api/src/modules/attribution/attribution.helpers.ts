import type { CreditCategory, SupportedCurrency } from '@intellivia/shared';
import { PLAN_CATALOG } from '../billing/billing.providers.js';
import type {
  AttributionAdCampaignRecord,
  AttributionAdMetricRecord,
  AttributionMessagingLedgerRecord,
} from './attribution.types.js';

const PAID_UTM_MEDIUMS = new Set([
  'cpc',
  'ppc',
  'paid',
  'paid_social',
  'paidsocial',
  'paid_search',
  'display',
  'cpm',
  'cpv',
  'retargeting',
  'sponsored',
]);

const PAID_CHANNELS = new Set([
  'meta_ads',
  'google_ads',
  'linkedin_ads',
  'tiktok_ads',
  'paid_ads',
  'paid_social',
  'paid_search',
  'display_ads',
  'retargeting',
]);

const MESSAGING_CATEGORY_TO_CHANNEL: Partial<Record<CreditCategory, string>> = {
  email_send: 'email',
  sms_send: 'sms',
  whatsapp_send: 'whatsapp',
  rcs_send: 'rcs',
};

/**
 * Normalizes a touchpoint channel from explicit channel, UTMs, or campaign metadata.
 */
export function resolveTouchpointChannel(input: {
  channel?: string;
  utmSource?: string;
  utmMedium?: string;
  adCampaignId?: string;
  shortCode?: string;
}): string {
  const explicit = input.channel?.trim().toLowerCase();
  if (explicit) return explicit;
  const utmSource = input.utmSource?.trim().toLowerCase();
  if (utmSource) return utmSource;
  if (input.adCampaignId) return 'paid_ads';
  if (input.shortCode) return 'short_link';
  const utmMedium = input.utmMedium?.trim().toLowerCase();
  if (utmMedium) return utmMedium;
  return 'direct';
}

/**
 * Classifies whether a touchpoint represents paid media vs organic/owned/direct traffic.
 */
export function isPaidTouchpoint(input: {
  isPaid?: boolean;
  touchpointType?: string;
  channel: string;
  utmMedium?: string;
  adCampaignId?: string;
}): boolean {
  if (typeof input.isPaid === 'boolean') {
    return input.isPaid;
  }
  if (input.adCampaignId && input.adCampaignId.trim().length > 0) {
    return true;
  }
  if (input.touchpointType === 'ad_click') {
    return true;
  }
  const medium = input.utmMedium?.trim().toLowerCase();
  if (medium && PAID_UTM_MEDIUMS.has(medium)) {
    return true;
  }
  const normalizedChannel = input.channel.trim().toLowerCase();
  return PAID_CHANNELS.has(normalizedChannel) || normalizedChannel.endsWith('_ads');
}

/**
 * Converts non-BYOK settled/reserved messaging credits into integer minor currency units
 * using the canonical `credit_pack_1000` rate for the workspace currency.
 */
export function computeMessagingSpendMinor(
  credits: number,
  currency: SupportedCurrency
): number {
  if (!Number.isFinite(credits) || credits <= 0) {
    return 0;
  }
  const pack = PLAN_CATALOG.credit_pack_1000;
  const packMinor = pack.monthlyAmountMinor[currency];
  return Math.round((credits * packMinor) / pack.creditsPerMonth);
}

/**
 * Aggregates paid ad spend and non-BYOK messaging credit spend strictly within `currency`.
 */
export function aggregateCurrencySafeSpend(params: {
  currency: SupportedCurrency;
  adMetrics: AttributionAdMetricRecord[];
  campaignById: Map<string, AttributionAdCampaignRecord>;
  messagingEntries: AttributionMessagingLedgerRecord[];
  campaignFilter?: string;
  channelFilter?: string;
}): {
  totalAdSpendMinor: number;
  totalMessagingSpendMinor: number;
  adSpendByChannel: Map<string, number>;
  messagingCreditsByChannel: Map<string, number>;
} {
  const { currency, campaignById, campaignFilter, channelFilter } = params;
  let totalAdSpendMinor = 0;
  const adSpendByChannel = new Map<string, number>();

  for (const metric of params.adMetrics) {
    if (campaignFilter && metric.adCampaignId !== campaignFilter) continue;
    if (channelFilter && metric.platform !== channelFilter) continue;

    const metricCurrency =
      metric.currency ??
      (metric.adCampaignId ? campaignById.get(metric.adCampaignId)?.currency : undefined);
    if (metricCurrency && metricCurrency !== currency) continue;

    totalAdSpendMinor += metric.spendMinor;
    adSpendByChannel.set(
      metric.platform,
      (adSpendByChannel.get(metric.platform) ?? 0) + metric.spendMinor
    );
  }

  let totalMessagingCredits = 0;
  const messagingCreditsByChannel = new Map<string, number>();
  for (const entry of params.messagingEntries) {
    if (entry.byokBypass || (entry.status !== 'settled' && entry.status !== 'reserved')) continue;
    const mappedChannel = MESSAGING_CATEGORY_TO_CHANNEL[entry.category];
    if (!mappedChannel) continue;
    if (channelFilter && mappedChannel !== channelFilter) continue;

    totalMessagingCredits += entry.amount;
    messagingCreditsByChannel.set(
      mappedChannel,
      (messagingCreditsByChannel.get(mappedChannel) ?? 0) + entry.amount
    );
  }

  return {
    totalAdSpendMinor,
    totalMessagingSpendMinor: campaignFilter
      ? 0
      : computeMessagingSpendMinor(totalMessagingCredits, currency),
    adSpendByChannel,
    messagingCreditsByChannel,
  };
}
