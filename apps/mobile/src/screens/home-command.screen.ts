import { ExpoPushTokenSchema, MobilePushRegisterSchema, type MobileAlertCategory, type MobilePlatform, type SupportedCurrency } from '@intellivia/shared';
import { MobileApiError } from '../lib/mobile-api.js';
import type { MobileSessionController } from '../lib/mobile-state.js';

export interface MobileHomeCommandView {
  workspaceId: string;
  generatedAt: string;
  pendingApprovalsCount: number;
  inboxSlaBreachedCount: number;
  inboxOpenCount: number;
  paidAdsSummary: {
    activeCampaignCount: number;
    autoPausedCpaCount: number;
    activeDailyBudgetMinor: number;
    totalSpendMinor: number;
    totalRevenueMinor: number;
    blendedRoas: number;
    currencies: SupportedCurrency[];
  };
  dailyAiBriefing: {
    available: boolean;
    priority: 'urgent' | 'normal' | 'clear';
    headline: string;
    priorityItems: string[];
  };
}

export interface MobileRegisteredDeviceView {
  id: string;
  expoPushToken: string;
  platform: MobilePlatform;
  status: string;
}

/**
 * Screen 1: Home Command & Live Alerts controller (SLA breaches, pending approvals,
 * spend/ROAS pacing, daily AI briefing, and expo_push device registration).
 */
export class HomeCommandScreen {
  private summary: MobileHomeCommandView | null = null;
  private registeredDevice: MobileRegisteredDeviceView | null = null;

  constructor(private readonly session: MobileSessionController) {}

  getSnapshot(): {
    summary: MobileHomeCommandView | null;
    registeredDevice: MobileRegisteredDeviceView | null;
  } {
    return { summary: this.summary, registeredDevice: this.registeredDevice };
  }

  async load(): Promise<MobileHomeCommandView> {
    this.session.requirePermission('workspace:read', 'viewing mobile home command');
    const outcome = await this.session.runWorkspaceScoped((signal) =>
      this.session.client.request<MobileHomeCommandView>('/api/v1/mobile/home-command', { signal })
    );
    if (outcome.stale) {
      return (
        this.summary ?? {
          workspaceId: this.session.getWorkspace().workspaceId,
          generatedAt: new Date(0).toISOString(),
          pendingApprovalsCount: 0,
          inboxSlaBreachedCount: 0,
          inboxOpenCount: 0,
          paidAdsSummary: {
            activeCampaignCount: 0,
            autoPausedCpaCount: 0,
            activeDailyBudgetMinor: 0,
            totalSpendMinor: 0,
            totalRevenueMinor: 0,
            blendedRoas: 0,
            currencies: [],
          },
          dailyAiBriefing: { available: false, priority: 'clear', headline: '', priorityItems: [] },
        }
      );
    }
    this.summary = outcome.data;
    return outcome.data;
  }

  async registerDevice(input: {
    expoPushToken: string;
    platform: MobilePlatform;
    deviceName?: string;
    appVersion?: string;
    alertCategories?: MobileAlertCategory[];
  }): Promise<{ device: MobileRegisteredDeviceView; created: boolean }> {
    this.session.requirePermission('workspace:read', 'registering team push notifications');
    const parsedToken = ExpoPushTokenSchema.safeParse(input.expoPushToken);
    if (!parsedToken.success) {
      throw new MobileApiError(
        400,
        parsedToken.error.issues[0]?.message ?? 'Invalid Expo push token',
        'INVALID_EXPO_TOKEN'
      );
    }
    const payload = MobilePushRegisterSchema.parse(input);
    const res = await this.session.client.request<{
      device: MobileRegisteredDeviceView;
      created: boolean;
    }>('/api/v1/mobile/devices/register', {
      method: 'POST',
      body: payload,
    });
    this.registeredDevice = res.device;
    return res;
  }

  async revokeDevice(deviceId: string): Promise<MobileRegisteredDeviceView> {
    this.session.requirePermission('workspace:read', 'revoking team push device');
    const res = await this.session.client.request<{ device: MobileRegisteredDeviceView }>(
      `/api/v1/mobile/devices/${encodeURIComponent(deviceId)}`,
      { method: 'DELETE' }
    );
    this.registeredDevice = res.device;
    return res.device;
  }
}
