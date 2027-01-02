import { z } from 'zod';
import {
  SupportedCurrencySchema,
  type AdPlatform,
  type AttributionModel,
  type CreditCategory,
  type SupportedCurrency,
} from '@intellivia/shared';
import {
  ATTRIBUTION_TOUCHPOINT_TYPES,
  type AttributionTouchpointType,
} from '../../models/attribution-touchpoint.model.js';

export class AttributionError extends Error {
  public readonly statusCode: number;
  public readonly code?: string;

  constructor(statusCode: number, message: string, code?: string) {
    super(message);
    this.name = 'AttributionError';
    this.statusCode = statusCode;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export const AttributionTouchpointCreateSchema = z.object({
  touchpointType: z.enum(ATTRIBUTION_TOUCHPOINT_TYPES).default('other'),
  channel: z.string().trim().min(1).max(64).optional(),
  occurredAt: z.union([z.string().datetime({ offset: true }), z.date()]).optional(),
  contactId: z.string().trim().min(1).optional(),
  anonymousId: z.string().trim().min(1).max(160).optional(),
  funnelId: z.string().trim().min(1).optional(),
  shortLinkId: z.string().trim().min(1).optional(),
  shortCode: z.string().trim().max(64).optional(),
  shortLinkCode: z.string().trim().max(64).optional(),
  adCampaignId: z.string().trim().min(1).optional(),
  conversionEventId: z.string().trim().min(1).optional(),
  utmSource: z.string().trim().max(100).optional(),
  utmMedium: z.string().trim().max(100).optional(),
  utmCampaign: z.string().trim().max(120).optional(),
  utmTerm: z.string().trim().max(120).optional(),
  utmContent: z.string().trim().max(120).optional(),
  valueMinor: z.number().int().nonnegative().optional(),
  currency: SupportedCurrencySchema.optional(),
  isPaid: z.boolean().optional(),
  idempotencyKey: z.string().trim().min(1).max(256).optional(),
  metadata: z.record(z.unknown()).optional(),
});
export type AttributionTouchpointCreateInput = z.input<typeof AttributionTouchpointCreateSchema>;

export interface RecordTouchpointInput extends AttributionTouchpointCreateInput {
  workspaceId: string;
  organizationId: string;
  createdByUserId?: string;
}

export interface StoredAttributionTouchpoint {
  id: string;
  workspaceId: string;
  organizationId: string;
  touchpointType: AttributionTouchpointType;
  channel: string;
  isPaid: boolean;
  occurredAt: Date;
  contactId?: string;
  anonymousId?: string;
  funnelId?: string;
  shortLinkId?: string;
  shortCode?: string;
  adCampaignId?: string;
  conversionEventId?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmTerm?: string;
  utmContent?: string;
  valueMinor?: number;
  currency?: SupportedCurrency;
  idempotencyKey?: string;
  metadata?: Record<string, unknown>;
  createdByUserId?: string;
  createdAt: Date;
  updatedAt: Date;
}

export type PublicAttributionTouchpoint = Omit<StoredAttributionTouchpoint, 'createdByUserId'>;

export type CreateAttributionTouchpointRecord = Omit<
  StoredAttributionTouchpoint,
  'id' | 'createdAt' | 'updatedAt'
>;

export interface AttributionConversionRecord {
  id: string;
  workspaceId: string;
  eventName: string;
  source: string;
  eventTimeUnix: number;
  valueMinor?: number;
  currency?: SupportedCurrency;
  contactId?: string;
  adCampaignId?: string;
}

export interface AttributionAdMetricRecord {
  workspaceId: string;
  adCampaignId?: string;
  platform: AdPlatform;
  dateKey: string;
  currency?: SupportedCurrency;
  spendMinor: number;
  conversions: number;
  revenueMinor: number;
}

export interface AttributionAdCampaignRecord {
  id: string;
  workspaceId: string;
  platform: AdPlatform;
  currency: SupportedCurrency;
}

export interface AttributionMessagingLedgerRecord {
  workspaceId: string;
  category: CreditCategory;
  amount: number;
  byokBypass: boolean;
  status: string;
  createdAt: Date;
}

export interface AttributionDateFilter {
  from?: Date;
  to?: Date;
}

export interface AttributionChannelBreakdownItem {
  channel: string;
  touches: number;
  attributedConversions: number;
  attributedRevenueMinor: number;
  roi: number;
}

export interface AttributionSummaryResult {
  model: AttributionModel;
  currency: SupportedCurrency;
  totalAdSpendMinor: number;
  totalMessagingSpendMinor: number;
  totalRevenueMinor: number;
  conversionsCount: number;
  cplMinor: number;
  cacMinor: number;
  roas: number;
  organicPipelineMinor: number;
  paidPipelineMinor: number;
  channelBreakdown: AttributionChannelBreakdownItem[];
}

export interface AttributionStore {
  createTouchpoint(
    input: CreateAttributionTouchpointRecord
  ): Promise<{ inserted: boolean; touchpoint: StoredAttributionTouchpoint }>;
  listTouchpoints(
    workspaceId: string,
    filter?: AttributionDateFilter
  ): Promise<StoredAttributionTouchpoint[]>;
  listConversions(
    workspaceId: string,
    filter?: AttributionDateFilter
  ): Promise<AttributionConversionRecord[]>;
  listAdMetrics(
    workspaceId: string,
    filter?: AttributionDateFilter
  ): Promise<AttributionAdMetricRecord[]>;
  listAdCampaigns(workspaceId: string): Promise<AttributionAdCampaignRecord[]>;
  listMessagingLedgerEntries(
    workspaceId: string,
    filter?: AttributionDateFilter
  ): Promise<AttributionMessagingLedgerRecord[]>;
  getWorkspaceCurrency(workspaceId: string): Promise<SupportedCurrency | undefined>;
}
