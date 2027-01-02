import {
  splitLinearAttributionMinor,
  type AttributionModel,
  type SupportedCurrency,
} from '@intellivia/shared';
import {
  aggregateCurrencySafeSpend,
  computeMessagingSpendMinor,
} from './attribution.helpers.js';
import type {
  AttributionAdCampaignRecord,
  AttributionAdMetricRecord,
  AttributionChannelBreakdownItem,
  AttributionConversionRecord,
  AttributionMessagingLedgerRecord,
  AttributionSummaryResult,
  StoredAttributionTouchpoint,
} from './attribution.types.js';

interface AttributedShare {
  channel: string;
  isPaid: boolean;
  adCampaignId?: string;
  revenueMinor: number;
  convWeight: number;
}

function buildMatchedTouchpoints(
  conv: AttributionConversionRecord,
  sortedTouchpoints: StoredAttributionTouchpoint[]
): StoredAttributionTouchpoint[] {
  const convEndOfSecondMs = conv.eventTimeUnix * 1000 + 999;
  return sortedTouchpoints.filter((tp) => {
    if (tp.conversionEventId && tp.conversionEventId !== conv.id) {
      return false;
    }
    if (tp.conversionEventId === conv.id) {
      return true;
    }
    return Boolean(
      conv.contactId &&
        tp.contactId === conv.contactId &&
        tp.occurredAt.getTime() <= convEndOfSecondMs
    );
  });
}

function attributeConversion(
  conv: AttributionConversionRecord,
  model: AttributionModel,
  sortedTouchpoints: StoredAttributionTouchpoint[],
  campaignById: Map<string, AttributionAdCampaignRecord>
): AttributedShare[] {
  const valueMinor = conv.valueMinor ?? 0;
  const matched = buildMatchedTouchpoints(conv, sortedTouchpoints);

  if (matched.length === 0) {
    if (conv.adCampaignId) {
      const camp = campaignById.get(conv.adCampaignId);
      return [
        {
          channel: camp?.platform ?? 'paid_ads',
          isPaid: true,
          adCampaignId: conv.adCampaignId,
          revenueMinor: valueMinor,
          convWeight: 1,
        },
      ];
    }
    return [
      {
        channel: 'direct',
        isPaid: false,
        revenueMinor: valueMinor,
        convWeight: 1,
      },
    ];
  }

  if (model === 'first_touch') {
    const first = matched[0];
    return [
      {
        channel: first.channel,
        isPaid: first.isPaid,
        adCampaignId: first.adCampaignId,
        revenueMinor: valueMinor,
        convWeight: 1,
      },
    ];
  }

  if (model === 'last_touch') {
    const last = matched[matched.length - 1];
    return [
      {
        channel: last.channel,
        isPaid: last.isPaid,
        adCampaignId: last.adCampaignId,
        revenueMinor: valueMinor,
        convWeight: 1,
      },
    ];
  }

  const shares = splitLinearAttributionMinor(valueMinor, matched.length);
  const convWeight = 1 / matched.length;
  return matched.map((tp, idx) => ({
    channel: tp.channel,
    isPaid: tp.isPaid,
    adCampaignId: tp.adCampaignId,
    revenueMinor: shares[idx],
    convWeight,
  }));
}

/**
 * Pure BI calculator computing Multi-Touch Attribution (`first_touch`, `last_touch`, `linear`),
 * Paid vs Organic pipeline split, spend aggregation, CPL, CAC, ROAS, and per-channel ROI.
 */
export function computeAttributionSummary(params: {
  model: AttributionModel;
  currency: SupportedCurrency;
  touchpoints: StoredAttributionTouchpoint[];
  conversions: AttributionConversionRecord[];
  adMetrics: AttributionAdMetricRecord[];
  adCampaigns: AttributionAdCampaignRecord[];
  messagingEntries: AttributionMessagingLedgerRecord[];
  campaignId?: string;
  channel?: string;
}): AttributionSummaryResult {
  const { model, currency } = params;
  const campaignFilter = params.campaignId?.trim();
  const channelFilter = params.channel?.trim().toLowerCase();
  const campaignById = new Map(params.adCampaigns.map((c) => [c.id, c]));

  const sortedTouchpoints = [...params.touchpoints].sort((a, b) => {
    const occDiff = a.occurredAt.getTime() - b.occurredAt.getTime();
    if (occDiff !== 0) return occDiff;
    const createdDiff = a.createdAt.getTime() - b.createdAt.getTime();
    if (createdDiff !== 0) return createdDiff;
    return a.id.localeCompare(b.id);
  });

  const currencyConversions = params.conversions.filter(
    (c) => c.currency === undefined || c.currency === currency
  );

  const {
    totalAdSpendMinor,
    totalMessagingSpendMinor,
    adSpendByChannel,
    messagingCreditsByChannel,
  } = aggregateCurrencySafeSpend({
    currency,
    adMetrics: params.adMetrics,
    campaignById,
    messagingEntries: params.messagingEntries,
    campaignFilter,
    channelFilter,
  });

  const touchesByChannel = new Map<string, number>();
  for (const tp of sortedTouchpoints) {
    if (campaignFilter && tp.adCampaignId !== campaignFilter) continue;
    if (channelFilter && tp.channel !== channelFilter) continue;
    touchesByChannel.set(tp.channel, (touchesByChannel.get(tp.channel) ?? 0) + 1);
  }

  const revenueByChannel = new Map<string, number>();
  const convWeightByChannel = new Map<string, number>();
  let totalRevenueMinor = 0;
  let paidPipelineMinor = 0;
  let organicPipelineMinor = 0;
  let conversionsCount = 0;

  for (const conv of currencyConversions) {
    const rawShares = attributeConversion(conv, model, sortedTouchpoints, campaignById);
    const filteredShares = rawShares.filter((share) => {
      if (campaignFilter && share.adCampaignId !== campaignFilter) return false;
      if (channelFilter && share.channel !== channelFilter) return false;
      return true;
    });

    if (filteredShares.length === 0) continue;
    conversionsCount += 1;

    for (const share of filteredShares) {
      totalRevenueMinor += share.revenueMinor;
      if (share.isPaid) {
        paidPipelineMinor += share.revenueMinor;
      } else {
        organicPipelineMinor += share.revenueMinor;
      }
      revenueByChannel.set(
        share.channel,
        (revenueByChannel.get(share.channel) ?? 0) + share.revenueMinor
      );
      convWeightByChannel.set(
        share.channel,
        (convWeightByChannel.get(share.channel) ?? 0) + share.convWeight
      );
    }
  }

  const allChannels = new Set<string>([
    ...touchesByChannel.keys(),
    ...revenueByChannel.keys(),
    ...adSpendByChannel.keys(),
    ...(!campaignFilter ? messagingCreditsByChannel.keys() : []),
  ]);

  const channelBreakdown: AttributionChannelBreakdownItem[] = [...allChannels]
    .map((channel) => {
      const touches = touchesByChannel.get(channel) ?? 0;
      const attributedRevenueMinor = revenueByChannel.get(channel) ?? 0;
      const attributedConversions = Number((convWeightByChannel.get(channel) ?? 0).toFixed(4));
      const adSpend = adSpendByChannel.get(channel) ?? 0;
      const msgSpend = campaignFilter
        ? 0
        : computeMessagingSpendMinor(messagingCreditsByChannel.get(channel) ?? 0, currency);
      const channelSpend = adSpend + msgSpend;
      const roi =
        channelSpend > 0
          ? Number(((attributedRevenueMinor - channelSpend) / channelSpend).toFixed(4))
          : 0;

      return {
        channel,
        touches,
        attributedConversions,
        attributedRevenueMinor,
        roi,
      };
    })
    .sort((a, b) => {
      if (b.attributedRevenueMinor !== a.attributedRevenueMinor) {
        return b.attributedRevenueMinor - a.attributedRevenueMinor;
      }
      if (b.touches !== a.touches) {
        return b.touches - a.touches;
      }
      return a.channel.localeCompare(b.channel);
    });

  const leadTouchpointsCount = sortedTouchpoints.filter(
    (tp) =>
      (tp.touchpointType === 'funnel_submit' || tp.touchpointType === 'funnel_booking') &&
      (!campaignFilter || tp.adCampaignId === campaignFilter) &&
      (!channelFilter || tp.channel === channelFilter)
  ).length;
  const leadDenominator = Math.max(conversionsCount, leadTouchpointsCount);
  const cplMinor = leadDenominator > 0 ? Math.round(totalAdSpendMinor / leadDenominator) : 0;
  const totalSpendMinor = totalAdSpendMinor + totalMessagingSpendMinor;
  const cacMinor = conversionsCount > 0 ? Math.round(totalSpendMinor / conversionsCount) : 0;
  const roas =
    totalAdSpendMinor > 0 ? Number((totalRevenueMinor / totalAdSpendMinor).toFixed(4)) : 0;

  return {
    model,
    currency,
    totalAdSpendMinor,
    totalMessagingSpendMinor,
    totalRevenueMinor,
    conversionsCount,
    cplMinor,
    cacMinor,
    roas,
    organicPipelineMinor,
    paidPipelineMinor,
    channelBreakdown,
  };
}
