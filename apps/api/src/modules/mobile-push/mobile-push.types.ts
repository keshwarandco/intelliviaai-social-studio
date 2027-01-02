import type {
  MobileAlertCategory,
  MobilePlatform,
  SupportedCurrency,
  WorkspaceRole,
} from '@intellivia/shared';
import type { MobileDeviceTokenStatus } from '../../models/mobile-device-token.model.js';

export class MobilePushError extends Error {
  public readonly statusCode: number;
  public readonly code?: string;

  constructor(statusCode: number, message: string, code?: string) {
    super(message);
    this.name = 'MobilePushError';
    this.statusCode = statusCode;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface StoredMobileDeviceToken {
  id: string;
  workspaceId: string;
  organizationId: string;
  userId: string;
  role: WorkspaceRole;
  expoPushToken: string;
  platform: MobilePlatform;
  deviceId?: string;
  deviceName?: string;
  appVersion?: string;
  alertCategories: MobileAlertCategory[];
  status: MobileDeviceTokenStatus;
  lastPushedAt?: Date;
  lastError?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface PublicMobileDeviceToken {
  id: string;
  workspaceId: string;
  organizationId: string;
  userId: string;
  role: WorkspaceRole;
  expoPushToken: string;
  platform: MobilePlatform;
  deviceId?: string;
  deviceName?: string;
  appVersion?: string;
  alertCategories: MobileAlertCategory[];
  status: MobileDeviceTokenStatus;
  lastPushedAt?: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export function toPublicMobileDeviceToken(doc: StoredMobileDeviceToken): PublicMobileDeviceToken {
  return {
    id: doc.id,
    workspaceId: doc.workspaceId,
    organizationId: doc.organizationId,
    userId: doc.userId,
    role: doc.role,
    expoPushToken: doc.expoPushToken,
    platform: doc.platform,
    ...(doc.deviceId ? { deviceId: doc.deviceId } : {}),
    ...(doc.deviceName ? { deviceName: doc.deviceName } : {}),
    ...(doc.appVersion ? { appVersion: doc.appVersion } : {}),
    alertCategories: [...doc.alertCategories],
    status: doc.status,
    ...(doc.lastPushedAt ? { lastPushedAt: doc.lastPushedAt.toISOString() } : {}),
    ...(doc.lastError ? { lastError: doc.lastError } : {}),
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

export interface UpsertMobileDeviceInput {
  workspaceId: string;
  organizationId: string;
  userId: string;
  role: WorkspaceRole;
  expoPushToken: string;
  platform: MobilePlatform;
  deviceId?: string;
  deviceName?: string;
  appVersion?: string;
  alertCategories: MobileAlertCategory[];
}

export interface DispatchTargetFilter {
  category: MobileAlertCategory;
  targetUserIds?: string[];
  targetRoles?: WorkspaceRole[];
}

export interface TokenOutcomeUpdate {
  tokenId: string;
  status?: MobileDeviceTokenStatus;
  lastPushedAt?: Date;
  lastError?: string | null;
}

export interface MobileDeviceTokenStore {
  registerOrReactivate(
    input: UpsertMobileDeviceInput
  ): Promise<{ token: StoredMobileDeviceToken; created: boolean }>;
  findById(workspaceId: string, tokenId: string): Promise<StoredMobileDeviceToken | null>;
  listActiveForDispatch(
    workspaceId: string,
    filter: DispatchTargetFilter
  ): Promise<StoredMobileDeviceToken[]>;
  revokeById(workspaceId: string, tokenId: string): Promise<StoredMobileDeviceToken | null>;
  markPushOutcomes(workspaceId: string, updates: TokenOutcomeUpdate[]): Promise<void>;
}

export interface ExpoPushMessage {
  to: string;
  title: string;
  body: string;
  sound?: 'default' | null;
  channelId?: string;
  data?: Record<string, string>;
}

export interface ExpoPushTicketResult {
  token: string;
  status: 'ok' | 'error';
  ticketId?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface MobilePushDispatchSummary {
  attemptedCount: number;
  deliveredCount: number;
  deviceNotRegisteredCount: number;
  failedCount: number;
  tickets: ExpoPushTicketResult[];
}

export interface CurrencySpendSummary {
  currency: SupportedCurrency;
  spendMinor: number;
  revenueMinor: number;
  roas: number;
  activeCampaignCount: number;
}

export interface HomeCommandMetricsSnapshot {
  pendingApprovalsCount: number;
  inboxSlaBreachedCount: number;
  inboxOpenCount: number;
  activeCampaignCount: number;
  autoPausedCpaCount: number;
  activeDailyBudgetMinor: number;
  activeSpendMinor: number;
  activeRevenueMinor: number;
  currencies: SupportedCurrency[];
  currencyBreakdown: CurrencySpendSummary[];
}

export interface HomeCommandReader {
  readWorkspaceMetrics(workspaceId: string, now: Date): Promise<HomeCommandMetricsSnapshot>;
}

export interface MobileHomeCommandSummary {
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
    currencyBreakdown: CurrencySpendSummary[];
  };
  dailyAiBriefing: {
    available: boolean;
    priority: 'urgent' | 'normal' | 'clear';
    headline: string;
    priorityItems: string[];
  };
}
