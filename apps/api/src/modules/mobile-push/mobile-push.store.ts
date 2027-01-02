import type { SupportedCurrency } from '@intellivia/shared';
import { AdCampaignModel } from '../../models/ad-campaign.model.js';
import { AdMetricsDailyModel } from '../../models/ad-metrics-daily.model.js';
import { InboxThreadModel } from '../../models/inbox-thread.model.js';
import {
  MobileDeviceTokenModel,
  type MobileDeviceTokenDoc,
} from '../../models/mobile-device-token.model.js';
import { SocialPostModel } from '../../models/social-post.model.js';
import { isValidObjectIdValue, runWithSystemTenantBypass } from '../../plugins/tenant-plugin.js';
import {
  MobilePushError,
  type CurrencySpendSummary,
  type DispatchTargetFilter,
  type HomeCommandMetricsSnapshot,
  type HomeCommandReader,
  type MobileDeviceTokenStore,
  type StoredMobileDeviceToken,
  type TokenOutcomeUpdate,
  type UpsertMobileDeviceInput,
} from './mobile-push.types.js';

type LeanMobileDeviceToken = MobileDeviceTokenDoc & { _id: { toHexString(): string } };

function mapMongoToken(doc: LeanMobileDeviceToken): StoredMobileDeviceToken {
  return {
    id: doc._id.toHexString(),
    workspaceId: doc.workspaceId.toHexString(),
    organizationId: doc.organizationId.toHexString(),
    userId: doc.userId.toHexString(),
    role: doc.role,
    expoPushToken: doc.expoPushToken,
    platform: doc.platform,
    deviceId: doc.deviceId,
    deviceName: doc.deviceName,
    appVersion: doc.appVersion,
    alertCategories: [...(doc.alertCategories ?? [])],
    status: doc.status,
    lastPushedAt: doc.lastPushedAt,
    lastError: doc.lastError,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function isDuplicateKeyError(err: unknown): boolean {
  return Boolean(
    err && typeof err === 'object' && 'code' in err && (err as { code?: unknown }).code === 11000
  );
}

export interface PaidAdsCampaignSummaryInput {
  id: string;
  status: string;
  currency: SupportedCurrency;
  dailyBudgetMinor: number;
  latestMetrics?: {
    spendMinor?: number;
    revenueMinor?: number;
  };
}

/**
 * Aggregates active campaign spend, revenue, daily budget pacing, and currency breakdown
 * using campaign latestMetrics with AdMetricsDaily fallback when latestMetrics are zero.
 */
export function aggregatePaidAdsMetrics(
  campaigns: PaidAdsCampaignSummaryInput[],
  dailyTotalsByCampaignId: ReadonlyMap<string, { spendMinor: number; revenueMinor: number }>
) {
  let activeCampaignCount = 0;
  let autoPausedCpaCount = 0;
  let activeDailyBudgetMinor = 0;
  let activeSpendMinor = 0;
  let activeRevenueMinor = 0;
  const byCurrency = new Map<
    SupportedCurrency,
    { spendMinor: number; revenueMinor: number; activeCampaignCount: number }
  >();

  for (const campaign of campaigns) {
    if (campaign.status === 'AUTO_PAUSED_CPA') {
      autoPausedCpaCount += 1;
      continue;
    }
    if (campaign.status !== 'ACTIVE') continue;

    activeCampaignCount += 1;
    activeDailyBudgetMinor += campaign.dailyBudgetMinor ?? 0;

    const latestSpend = campaign.latestMetrics?.spendMinor ?? 0;
    const latestRevenue = campaign.latestMetrics?.revenueMinor ?? 0;
    const fallback = dailyTotalsByCampaignId.get(campaign.id);
    const spendMinor =
      latestSpend > 0 || latestRevenue > 0 ? latestSpend : (fallback?.spendMinor ?? 0);
    const revenueMinor =
      latestSpend > 0 || latestRevenue > 0 ? latestRevenue : (fallback?.revenueMinor ?? 0);

    activeSpendMinor += spendMinor;
    activeRevenueMinor += revenueMinor;

    const cur = byCurrency.get(campaign.currency) ?? {
      spendMinor: 0,
      revenueMinor: 0,
      activeCampaignCount: 0,
    };
    cur.spendMinor += spendMinor;
    cur.revenueMinor += revenueMinor;
    cur.activeCampaignCount += 1;
    byCurrency.set(campaign.currency, cur);
  }

  const currencies = [...byCurrency.keys()];
  const currencyBreakdown: CurrencySpendSummary[] = currencies.map((currency) => {
    const row = byCurrency.get(currency)!;
    return {
      currency,
      spendMinor: row.spendMinor,
      revenueMinor: row.revenueMinor,
      roas: row.spendMinor > 0 ? Number((row.revenueMinor / row.spendMinor).toFixed(2)) : 0,
      activeCampaignCount: row.activeCampaignCount,
    };
  });

  return {
    activeCampaignCount,
    autoPausedCpaCount,
    activeDailyBudgetMinor,
    activeSpendMinor,
    activeRevenueMinor,
    currencies,
    currencyBreakdown,
  };
}

export class MongoMobilePushStore implements MobileDeviceTokenStore {
  async registerOrReactivate(
    input: UpsertMobileDeviceInput
  ): Promise<{ token: StoredMobileDeviceToken; created: boolean }> {
    if (
      !isValidObjectIdValue(input.workspaceId) ||
      !isValidObjectIdValue(input.organizationId) ||
      !isValidObjectIdValue(input.userId)
    ) {
      throw new MobilePushError(400, 'Invalid workspace, organization, or user ID', 'VALIDATION_ERROR');
    }

    const existing = await runWithSystemTenantBypass('mobile-device-token-ownership-check', () =>
      MobileDeviceTokenModel.findOne({ expoPushToken: input.expoPushToken }).lean()
    );

    if (existing) {
      if (
        existing.workspaceId.toHexString() !== input.workspaceId ||
        existing.userId.toHexString() !== input.userId
      ) {
        throw new MobilePushError(
          409,
          'Expo push token is already bound to another user or workspace',
          'MOBILE_TOKEN_CONFLICT'
        );
      }

      const $set: Record<string, unknown> = {
        role: input.role,
        platform: input.platform,
        alertCategories: input.alertCategories,
        status: 'ACTIVE',
      };
      if (input.deviceId !== undefined) $set.deviceId = input.deviceId;
      if (input.deviceName !== undefined) $set.deviceName = input.deviceName;
      if (input.appVersion !== undefined) $set.appVersion = input.appVersion;

      const updated = await MobileDeviceTokenModel.findOneAndUpdate(
        { workspaceId: input.workspaceId, _id: existing._id, userId: input.userId },
        { $set, $unset: { lastError: 1 } },
        { new: true }
      ).lean();

      if (!updated) {
        throw new MobilePushError(409, 'Mobile device token conflict', 'MOBILE_TOKEN_CONFLICT');
      }
      return { token: mapMongoToken(updated as LeanMobileDeviceToken), created: false };
    }

    try {
      const created = await MobileDeviceTokenModel.create({
        workspaceId: input.workspaceId,
        organizationId: input.organizationId,
        userId: input.userId,
        role: input.role,
        expoPushToken: input.expoPushToken,
        platform: input.platform,
        deviceId: input.deviceId,
        deviceName: input.deviceName,
        appVersion: input.appVersion,
        alertCategories: input.alertCategories,
        status: 'ACTIVE',
      });
      return { token: mapMongoToken(created.toObject() as LeanMobileDeviceToken), created: true };
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new MobilePushError(
          409,
          'Expo push token is already bound to another user or workspace',
          'MOBILE_TOKEN_CONFLICT'
        );
      }
      throw err;
    }
  }

  async findById(workspaceId: string, tokenId: string): Promise<StoredMobileDeviceToken | null> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(tokenId)) return null;
    const doc = await MobileDeviceTokenModel.findOne({ workspaceId, _id: tokenId }).lean();
    return doc ? mapMongoToken(doc as LeanMobileDeviceToken) : null;
  }

  async listActiveForDispatch(
    workspaceId: string,
    filter: DispatchTargetFilter
  ): Promise<StoredMobileDeviceToken[]> {
    if (!isValidObjectIdValue(workspaceId)) return [];
    const query: Record<string, unknown> = {
      workspaceId,
      status: 'ACTIVE',
      alertCategories: filter.category,
    };

    if (filter.targetUserIds && filter.targetUserIds.length > 0) {
      const validIds = filter.targetUserIds.filter(isValidObjectIdValue);
      if (validIds.length === 0) return [];
      query.userId = { $in: validIds };
    }
    if (filter.targetRoles && filter.targetRoles.length > 0) {
      query.role = { $in: filter.targetRoles };
    }

    const docs = await MobileDeviceTokenModel.find(query).lean();
    return docs.map((d) => mapMongoToken(d as LeanMobileDeviceToken));
  }

  async revokeById(workspaceId: string, tokenId: string): Promise<StoredMobileDeviceToken | null> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(tokenId)) return null;
    const updated = await MobileDeviceTokenModel.findOneAndUpdate(
      { workspaceId, _id: tokenId },
      { $set: { status: 'REVOKED' } },
      { new: true }
    ).lean();
    return updated ? mapMongoToken(updated as LeanMobileDeviceToken) : null;
  }

  async markPushOutcomes(workspaceId: string, updates: TokenOutcomeUpdate[]): Promise<void> {
    if (!isValidObjectIdValue(workspaceId) || updates.length === 0) return;
    const ops = updates
      .filter((u) => isValidObjectIdValue(u.tokenId))
      .map((u) => {
        const $set: Record<string, unknown> = {};
        const $unset: Record<string, 1> = {};
        if (u.status) $set.status = u.status;
        if (u.lastPushedAt) $set.lastPushedAt = u.lastPushedAt;
        if (u.lastError === null) $unset.lastError = 1;
        else if (u.lastError !== undefined) $set.lastError = u.lastError;
        const update: Record<string, unknown> = {};
        if (Object.keys($set).length > 0) update.$set = $set;
        if (Object.keys($unset).length > 0) update.$unset = $unset;
        return {
          updateOne: {
            filter: { workspaceId, _id: u.tokenId },
            update,
          },
        };
      })
      .filter((op) => Object.keys(op.updateOne.update).length > 0);

    if (ops.length > 0) {
      await MobileDeviceTokenModel.bulkWrite(ops);
    }
  }
}

export class MongoHomeCommandReader implements HomeCommandReader {
  async readWorkspaceMetrics(workspaceId: string, now: Date): Promise<HomeCommandMetricsSnapshot> {
    if (!isValidObjectIdValue(workspaceId)) {
      return {
        pendingApprovalsCount: 0,
        inboxSlaBreachedCount: 0,
        inboxOpenCount: 0,
        activeCampaignCount: 0,
        autoPausedCpaCount: 0,
        activeDailyBudgetMinor: 0,
        activeSpendMinor: 0,
        activeRevenueMinor: 0,
        currencies: [],
        currencyBreakdown: [],
      };
    }

    const [pendingApprovalsCount, inboxOpenCount, inboxSlaBreachedCount, campaigns] =
      await Promise.all([
        SocialPostModel.countDocuments({ workspaceId, state: 'PENDING_APPROVAL' }),
        InboxThreadModel.countDocuments({ workspaceId, status: 'OPEN' }),
        InboxThreadModel.countDocuments({
          workspaceId,
          status: 'OPEN',
          lastDirection: 'inbound',
          $or: [{ slaBreached: true }, { slaDueAt: { $lte: now } }],
        }),
        AdCampaignModel.find({ workspaceId })
          .select('status currency dailyBudgetMinor latestMetrics')
          .lean(),
      ]);

    const zeroLatestActiveIds = campaigns
      .filter(
        (c) =>
          c.status === 'ACTIVE' &&
          (c.latestMetrics?.spendMinor ?? 0) === 0 &&
          (c.latestMetrics?.revenueMinor ?? 0) === 0
      )
      .map((c) => c._id);

    const dailyTotals = new Map<string, { spendMinor: number; revenueMinor: number }>();
    if (zeroLatestActiveIds.length > 0) {
      const dailyRows = await AdMetricsDailyModel.find({
        workspaceId,
        adCampaignId: { $in: zeroLatestActiveIds },
      })
        .select('adCampaignId spendMinor revenueMinor')
        .lean();

      for (const row of dailyRows) {
        const key = row.adCampaignId?.toHexString();
        if (!key) continue;
        const acc = dailyTotals.get(key) ?? { spendMinor: 0, revenueMinor: 0 };
        acc.spendMinor += row.spendMinor ?? 0;
        acc.revenueMinor += row.revenueMinor ?? 0;
        dailyTotals.set(key, acc);
      }
    }

    const adsSummary = aggregatePaidAdsMetrics(
      campaigns.map((c) => ({
        id: c._id.toHexString(),
        status: c.status,
        currency: c.currency,
        dailyBudgetMinor: c.dailyBudgetMinor,
        latestMetrics: c.latestMetrics,
      })),
      dailyTotals
    );

    return {
      pendingApprovalsCount,
      inboxSlaBreachedCount,
      inboxOpenCount,
      ...adsSummary,
    };
  }
}
