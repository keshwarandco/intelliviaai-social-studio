import {
  MobilePushDispatchSchema,
  MobilePushRegisterSchema,
  roleHasPermission,
  type WorkspaceRole,
} from '@intellivia/shared';
import type { AdCampaignStore } from '../ads/ads.store.js';
import { isThreadSlaBreached } from '../inbox/inbox.helpers.js';
import type { InboxStore, TeamInboxPushAlert } from '../inbox/inbox.service.js';
import type { SocialPostStore } from '../social/social-post.store.js';
import { ExpoPushClient } from './mobile-push.client.js';
import { InMemoryMobilePushStore } from './mobile-push.memory-store.js';
import {
  MongoHomeCommandReader,
  MongoMobilePushStore,
  aggregatePaidAdsMetrics,
} from './mobile-push.store.js';
import {
  MobilePushError,
  toPublicMobileDeviceToken,
  type ExpoPushMessage,
  type HomeCommandReader,
  type MobileDeviceTokenStore,
  type MobileHomeCommandSummary,
  type MobilePushDispatchSummary,
  type PublicMobileDeviceToken,
  type StoredMobileDeviceToken,
  type TokenOutcomeUpdate,
} from './mobile-push.types.js';

export { InMemoryMobilePushStore, MobilePushError, MongoHomeCommandReader, MongoMobilePushStore };
export type {
  HomeCommandReader,
  MobileDeviceTokenStore,
  MobileHomeCommandSummary,
  MobilePushDispatchSummary,
  PublicMobileDeviceToken,
  StoredMobileDeviceToken,
};

export interface MobileActorContext {
  workspaceId: string;
  organizationId: string;
  userId: string;
  role: WorkspaceRole;
}

export interface MobilePushServiceOptions {
  store?: MobileDeviceTokenStore;
  client?: ExpoPushClient;
  homeCommandReader?: HomeCommandReader;
  now?: () => Date;
}

/**
 * Builds a HomeCommandReader backed by SocialPostStore, InboxStore, and AdCampaignStore
 * for in-memory test suites and composition tests without requiring a live Mongo connection.
 */
export function createStoreBackedHomeCommandReader(deps: {
  socialPostStore: Pick<SocialPostStore, 'listByWorkspace'>;
  inboxStore: Pick<InboxStore, 'listThreads'>;
  adsStore: Pick<AdCampaignStore, 'listByWorkspace' | 'listDailyMetrics'>;
}): HomeCommandReader {
  return {
    async readWorkspaceMetrics(workspaceId: string, now: Date) {
      const [posts, openThreads, campaigns] = await Promise.all([
        deps.socialPostStore.listByWorkspace(workspaceId),
        deps.inboxStore.listThreads(workspaceId, { status: 'OPEN', limit: 200 }),
        deps.adsStore.listByWorkspace(workspaceId),
      ]);

      const pendingApprovalsCount = posts.filter((p) => p.state === 'PENDING_APPROVAL').length;
      const inboxOpenCount = openThreads.length;
      const inboxSlaBreachedCount = openThreads.filter((t) => isThreadSlaBreached(t, now)).length;

      const dailyTotals = new Map<string, { spendMinor: number; revenueMinor: number }>();
      const zeroLatestActive = campaigns.filter(
        (c) =>
          c.status === 'ACTIVE' &&
          c.latestMetrics.spendMinor === 0 &&
          c.latestMetrics.revenueMinor === 0
      );
      if (zeroLatestActive.length > 0) {
        await Promise.all(
          zeroLatestActive.map(async (c) => {
            const rows = await deps.adsStore.listDailyMetrics(workspaceId, c.id);
            if (rows.length > 0) {
              dailyTotals.set(
                c.id,
                rows.reduce(
                  (acc, row) => ({
                    spendMinor: acc.spendMinor + row.spendMinor,
                    revenueMinor: acc.revenueMinor + row.revenueMinor,
                  }),
                  { spendMinor: 0, revenueMinor: 0 }
                )
              );
            }
          })
        );
      }

      const adsSummary = aggregatePaidAdsMetrics(campaigns, dailyTotals);
      return {
        pendingApprovalsCount,
        inboxSlaBreachedCount,
        inboxOpenCount,
        ...adsSummary,
      };
    },
  };
}

function buildDailyAiBriefing(metrics: {
  pendingApprovalsCount: number;
  inboxSlaBreachedCount: number;
  inboxOpenCount: number;
  activeCampaignCount: number;
  autoPausedCpaCount: number;
}): MobileHomeCommandSummary['dailyAiBriefing'] {
  const priorityItems: string[] = [];
  if (metrics.inboxSlaBreachedCount > 0) {
    priorityItems.push(`${metrics.inboxSlaBreachedCount} inbox thread(s) breached SLA`);
  }
  if (metrics.autoPausedCpaCount > 0) {
    priorityItems.push(`${metrics.autoPausedCpaCount} ad campaign(s) auto-paused by CPA guardrail`);
  }
  if (metrics.pendingApprovalsCount > 0) {
    priorityItems.push(`${metrics.pendingApprovalsCount} social post(s) awaiting approval`);
  }
  if (metrics.activeCampaignCount > 0) {
    priorityItems.push(`${metrics.activeCampaignCount} active paid campaign(s) running`);
  }

  const available = priorityItems.length > 0 || metrics.inboxOpenCount > 0;
  const priority: 'urgent' | 'normal' | 'clear' =
    metrics.inboxSlaBreachedCount > 0 || metrics.autoPausedCpaCount > 0
      ? 'urgent'
      : available
        ? 'normal'
        : 'clear';

  const headline =
    priorityItems.length > 0
      ? priorityItems.join(' • ')
      : metrics.inboxOpenCount > 0
        ? `${metrics.inboxOpenCount} open inbox conversation(s)`
        : 'All clear across approvals, inbox SLA, and paid ads';

  return { available, priority, headline, priorityItems };
}

/**
 * Manages internal team Expo push device registrations, real Expo Push API dispatch
 * with DeviceNotRegistered lifecycle cleanup, Inbox webhook alerts, and Mobile Home Command.
 */
export class MobilePushService {
  private readonly store: MobileDeviceTokenStore;
  private readonly client: ExpoPushClient;
  private readonly homeCommandReader: HomeCommandReader;
  private readonly now: () => Date;

  constructor(options: MobilePushServiceOptions = {}) {
    this.store = options.store ?? new MongoMobilePushStore();
    this.client = options.client ?? new ExpoPushClient();
    this.homeCommandReader = options.homeCommandReader ?? new MongoHomeCommandReader();
    this.now = options.now ?? (() => new Date());
  }

  async registerDevice(
    ctx: MobileActorContext,
    rawInput: unknown
  ): Promise<{ device: PublicMobileDeviceToken; created: boolean }> {
    const parsed = MobilePushRegisterSchema.parse(rawInput);
    const result = await this.store.registerOrReactivate({
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      userId: ctx.userId,
      role: ctx.role,
      expoPushToken: parsed.expoPushToken,
      platform: parsed.platform,
      deviceId: parsed.deviceId,
      deviceName: parsed.deviceName,
      appVersion: parsed.appVersion,
      alertCategories: parsed.alertCategories,
    });
    return {
      device: toPublicMobileDeviceToken(result.token),
      created: result.created,
    };
  }

  async revokeDevice(
    ctx: Pick<MobileActorContext, 'workspaceId' | 'userId' | 'role'>,
    deviceId: string
  ): Promise<PublicMobileDeviceToken> {
    const existing = await this.store.findById(ctx.workspaceId, deviceId);
    if (!existing) {
      throw new MobilePushError(404, 'Mobile device token not found', 'DEVICE_NOT_FOUND');
    }
    if (existing.userId !== ctx.userId && !roleHasPermission(ctx.role, 'workspace:manage')) {
      throw new MobilePushError(
        403,
        'Forbidden: cannot revoke another user mobile device token',
        'FORBIDDEN_DEVICE_ACCESS'
      );
    }
    const revoked = await this.store.revokeById(ctx.workspaceId, deviceId);
    if (!revoked) {
      throw new MobilePushError(404, 'Mobile device token not found', 'DEVICE_NOT_FOUND');
    }
    return toPublicMobileDeviceToken(revoked);
  }

  async dispatchWorkspaceAlert(
    workspaceId: string,
    rawInput: unknown
  ): Promise<MobilePushDispatchSummary> {
    const parsed = MobilePushDispatchSchema.parse(rawInput);
    const targets = await this.store.listActiveForDispatch(workspaceId, {
      category: parsed.category,
      targetUserIds: parsed.targetUserIds,
      targetRoles: parsed.targetRoles,
    });

    if (targets.length === 0) {
      return {
        attemptedCount: 0,
        deliveredCount: 0,
        deviceNotRegisteredCount: 0,
        failedCount: 0,
        tickets: [],
      };
    }

    const messages: ExpoPushMessage[] = targets.map((target) => ({
      to: target.expoPushToken,
      title: parsed.title,
      body: parsed.body,
      sound: 'default',
      channelId: parsed.category,
      data: {
        category: parsed.category,
        ...(parsed.deepLinkPath ? { deepLinkPath: parsed.deepLinkPath } : {}),
        ...(parsed.data ?? {}),
      },
    }));

    const tickets = await this.client.sendMessages(messages);
    const now = this.now();
    const updates: TokenOutcomeUpdate[] = [];
    let deliveredCount = 0;
    let deviceNotRegisteredCount = 0;
    let failedCount = 0;

    tickets.forEach((ticket, index) => {
      const target = targets[index];
      if (!target) return;

      if (ticket.status === 'ok') {
        deliveredCount += 1;
        updates.push({ tokenId: target.id, lastPushedAt: now, lastError: null });
        return;
      }

      if (ticket.errorCode === 'DeviceNotRegistered') {
        deviceNotRegisteredCount += 1;
        updates.push({
          tokenId: target.id,
          status: 'DEVICE_NOT_REGISTERED',
          lastError: ticket.errorMessage ?? 'DeviceNotRegistered',
        });
        return;
      }

      failedCount += 1;
      updates.push({
        tokenId: target.id,
        lastError: ticket.errorMessage ?? ticket.errorCode ?? 'Expo push delivery error',
      });
    });

    await this.store.markPushOutcomes(workspaceId, updates);

    return {
      attemptedCount: targets.length,
      deliveredCount,
      deviceNotRegisteredCount,
      failedCount,
      tickets,
    };
  }

  async notifyInboxTeamAlert(alert: TeamInboxPushAlert): Promise<void> {
    const preview = alert.preview.trim() || 'New customer message received';
    const summary = await this.dispatchWorkspaceAlert(alert.workspaceId, {
      category: 'inbox_message',
      title: `New ${alert.channel} message`,
      body: preview.slice(0, 500),
      deepLinkPath: `/inbox/${alert.threadId}`,
      data: {
        threadId: alert.threadId,
        channel: alert.channel,
      },
    });
    if (summary.attemptedCount > 0 && summary.deliveredCount === 0 && summary.failedCount > 0) {
      throw new MobilePushError(
        502,
        'Expo push delivery failed for all subscribed devices',
        'EXPO_DISPATCH_FAILED'
      );
    }
  }

  async getMobileHomeCommand(workspaceId: string): Promise<MobileHomeCommandSummary> {
    const now = this.now();
    const metrics = await this.homeCommandReader.readWorkspaceMetrics(workspaceId, now);
    const blendedRoas =
      metrics.activeSpendMinor > 0
        ? Number((metrics.activeRevenueMinor / metrics.activeSpendMinor).toFixed(2))
        : 0;

    return {
      workspaceId,
      generatedAt: now.toISOString(),
      pendingApprovalsCount: metrics.pendingApprovalsCount,
      inboxSlaBreachedCount: metrics.inboxSlaBreachedCount,
      inboxOpenCount: metrics.inboxOpenCount,
      paidAdsSummary: {
        activeCampaignCount: metrics.activeCampaignCount,
        autoPausedCpaCount: metrics.autoPausedCpaCount,
        activeDailyBudgetMinor: metrics.activeDailyBudgetMinor,
        totalSpendMinor: metrics.activeSpendMinor,
        totalRevenueMinor: metrics.activeRevenueMinor,
        blendedRoas,
        currencies: metrics.currencies,
        currencyBreakdown: metrics.currencyBreakdown,
      },
      dailyAiBriefing: buildDailyAiBriefing(metrics),
    };
  }
}
