import type { CreditCategory, SupportedCurrency } from '@intellivia/shared';
import { AdCampaignModel } from '../../models/ad-campaign.model.js';
import { AdMetricsDailyModel } from '../../models/ad-metrics-daily.model.js';
import {
  AttributionTouchpointModel,
  type AttributionTouchpointDoc,
} from '../../models/attribution-touchpoint.model.js';
import { ConversionEventModel } from '../../models/conversion-event.model.js';
import { CreditLedgerModel } from '../../models/credit-ledger.model.js';
import { WorkspaceModel } from '../../models/workspace.model.js';
import { isValidObjectIdValue } from '../../plugins/tenant-plugin.js';
import {
  AttributionError,
  type AttributionAdCampaignRecord,
  type AttributionAdMetricRecord,
  type AttributionConversionRecord,
  type AttributionDateFilter,
  type AttributionMessagingLedgerRecord,
  type AttributionStore,
  type CreateAttributionTouchpointRecord,
  type PublicAttributionTouchpoint,
  type StoredAttributionTouchpoint,
} from './attribution.types.js';

const MESSAGING_CATEGORIES: CreditCategory[] = [
  'email_send',
  'sms_send',
  'whatsapp_send',
  'rcs_send',
];

type LeanTouchpoint = AttributionTouchpointDoc & { _id: { toHexString(): string } };

function isDuplicateKeyError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const e = err as { code?: unknown; cause?: { code?: unknown } };
  return e.code === 11000 || e.cause?.code === 11000;
}

export function toPublicAttributionTouchpoint(
  tp: StoredAttributionTouchpoint
): PublicAttributionTouchpoint {
  const { createdByUserId: _actor, ...rest } = tp;
  return {
    ...rest,
    ...(rest.metadata ? { metadata: { ...rest.metadata } } : {}),
  };
}

function mapMongoTouchpoint(doc: LeanTouchpoint): StoredAttributionTouchpoint {
  return {
    id: doc._id.toHexString(),
    workspaceId: doc.workspaceId.toHexString(),
    organizationId: doc.organizationId.toHexString(),
    touchpointType: doc.touchpointType,
    channel: doc.channel,
    isPaid: doc.isPaid,
    occurredAt: doc.occurredAt,
    contactId: doc.contactId?.toHexString(),
    anonymousId: doc.anonymousId,
    funnelId: doc.funnelId?.toHexString(),
    shortLinkId: doc.shortLinkId?.toHexString(),
    shortCode: doc.shortCode,
    adCampaignId: doc.adCampaignId?.toHexString(),
    conversionEventId: doc.conversionEventId?.toHexString(),
    utmSource: doc.utmSource,
    utmMedium: doc.utmMedium,
    utmCampaign: doc.utmCampaign,
    utmTerm: doc.utmTerm,
    utmContent: doc.utmContent,
    valueMinor: doc.valueMinor,
    currency: doc.currency,
    idempotencyKey: doc.idempotencyKey,
    metadata: doc.metadata ? { ...doc.metadata } : undefined,
    createdByUserId: doc.createdByUserId?.toHexString(),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function buildDateRangeQuery(filter?: AttributionDateFilter): Record<string, Date> | undefined {
  if (!filter?.from && !filter?.to) return undefined;
  const range: Record<string, Date> = {};
  if (filter.from) range.$gte = filter.from;
  if (filter.to) range.$lte = filter.to;
  return range;
}

/**
 * MongoDB-backed store for Multi-Touch Attribution BI aggregation.
 * Every tenant-owned query is strictly scoped by `workspaceId`.
 */
export class MongoAttributionStore implements AttributionStore {
  async createTouchpoint(
    input: CreateAttributionTouchpointRecord
  ): Promise<{ inserted: boolean; touchpoint: StoredAttributionTouchpoint }> {
    const objectIdFields: Array<[string, string | undefined]> = [
      ['workspaceId', input.workspaceId],
      ['organizationId', input.organizationId],
      ['contactId', input.contactId],
      ['funnelId', input.funnelId],
      ['shortLinkId', input.shortLinkId],
      ['adCampaignId', input.adCampaignId],
      ['conversionEventId', input.conversionEventId],
      ['createdByUserId', input.createdByUserId],
    ];
    for (const [field, value] of objectIdFields) {
      if (value !== undefined && !isValidObjectIdValue(value)) {
        throw new AttributionError(400, `Invalid ${field}`, 'VALIDATION_ERROR');
      }
    }

    try {
      const created = await AttributionTouchpointModel.create(input);
      return {
        inserted: true,
        touchpoint: mapMongoTouchpoint(created.toObject() as LeanTouchpoint),
      };
    } catch (err) {
      if (!isDuplicateKeyError(err) || !input.idempotencyKey) {
        throw err;
      }
      const existing = await AttributionTouchpointModel.findOne({
        workspaceId: input.workspaceId,
        idempotencyKey: input.idempotencyKey,
      }).lean();
      if (!existing) throw err;
      return {
        inserted: false,
        touchpoint: mapMongoTouchpoint(existing),
      };
    }
  }

  async listTouchpoints(
    workspaceId: string,
    filter?: AttributionDateFilter
  ): Promise<StoredAttributionTouchpoint[]> {
    if (!isValidObjectIdValue(workspaceId)) return [];
    const occurredAt = buildDateRangeQuery(filter);
    const docs = await AttributionTouchpointModel.find({
      workspaceId,
      ...(occurredAt ? { occurredAt } : {}),
    })
      .sort({ occurredAt: 1, createdAt: 1 })
      .lean();
    return docs.map((d) => mapMongoTouchpoint(d));
  }

  async listConversions(
    workspaceId: string,
    filter?: AttributionDateFilter
  ): Promise<AttributionConversionRecord[]> {
    if (!isValidObjectIdValue(workspaceId)) return [];
    const eventTimeUnix: Record<string, number> = {};
    if (filter?.from) eventTimeUnix.$gte = Math.floor(filter.from.getTime() / 1000);
    if (filter?.to) eventTimeUnix.$lte = Math.floor(filter.to.getTime() / 1000);

    const docs = await ConversionEventModel.find({
      workspaceId,
      ...(Object.keys(eventTimeUnix).length > 0 ? { eventTimeUnix } : {}),
    })
      .select({
        workspaceId: 1,
        eventName: 1,
        source: 1,
        eventTimeUnix: 1,
        valueMinor: 1,
        currency: 1,
        contactId: 1,
        adCampaignId: 1,
      })
      .lean();

    return docs.map((doc) => ({
      id: doc._id.toHexString(),
      workspaceId: doc.workspaceId.toHexString(),
      eventName: doc.eventName,
      source: doc.source,
      eventTimeUnix: doc.eventTimeUnix,
      valueMinor: doc.valueMinor,
      currency: doc.currency,
      contactId: doc.contactId?.toHexString(),
      adCampaignId: doc.adCampaignId?.toHexString(),
    }));
  }

  async listAdMetrics(
    workspaceId: string,
    filter?: AttributionDateFilter
  ): Promise<AttributionAdMetricRecord[]> {
    if (!isValidObjectIdValue(workspaceId)) return [];
    const dateKey: Record<string, string> = {};
    if (filter?.from) dateKey.$gte = filter.from.toISOString().slice(0, 10);
    if (filter?.to) dateKey.$lte = filter.to.toISOString().slice(0, 10);

    const docs = await AdMetricsDailyModel.find({
      workspaceId,
      ...(Object.keys(dateKey).length > 0 ? { dateKey } : {}),
    })
      .select({
        workspaceId: 1,
        adCampaignId: 1,
        platform: 1,
        dateKey: 1,
        currency: 1,
        spendMinor: 1,
        conversions: 1,
        revenueMinor: 1,
      })
      .lean();

    return docs.map((doc) => ({
      workspaceId: doc.workspaceId.toHexString(),
      adCampaignId: doc.adCampaignId?.toHexString(),
      platform: doc.platform,
      dateKey: doc.dateKey,
      currency: doc.currency,
      spendMinor: doc.spendMinor,
      conversions: doc.conversions,
      revenueMinor: doc.revenueMinor,
    }));
  }

  async listAdCampaigns(workspaceId: string): Promise<AttributionAdCampaignRecord[]> {
    if (!isValidObjectIdValue(workspaceId)) return [];
    const docs = await AdCampaignModel.find({ workspaceId })
      .select({ workspaceId: 1, platform: 1, currency: 1 })
      .lean();
    return docs.map((doc) => ({
      id: doc._id.toHexString(),
      workspaceId: doc.workspaceId.toHexString(),
      platform: doc.platform,
      currency: doc.currency,
    }));
  }

  async listMessagingLedgerEntries(
    workspaceId: string,
    filter?: AttributionDateFilter
  ): Promise<AttributionMessagingLedgerRecord[]> {
    if (!isValidObjectIdValue(workspaceId)) return [];
    const createdAt = buildDateRangeQuery(filter);
    const docs = await CreditLedgerModel.find({
      workspaceId,
      entryType: 'reservation',
      category: { $in: MESSAGING_CATEGORIES },
      status: { $in: ['settled', 'reserved'] },
      byokBypass: false,
      ...(createdAt ? { createdAt } : {}),
    })
      .select({
        workspaceId: 1,
        category: 1,
        amount: 1,
        byokBypass: 1,
        status: 1,
        createdAt: 1,
      })
      .lean();

    return docs
      .filter((doc) => doc.workspaceId && doc.category)
      .map((doc) => ({
        workspaceId: doc.workspaceId!.toHexString(),
        category: doc.category!,
        amount: doc.amount,
        byokBypass: doc.byokBypass,
        status: doc.status,
        createdAt: doc.createdAt,
      }));
  }

  async getWorkspaceCurrency(workspaceId: string): Promise<SupportedCurrency | undefined> {
    if (!isValidObjectIdValue(workspaceId)) return undefined;
    const ws = await WorkspaceModel.findById(workspaceId).select({ currency: 1 }).lean();
    return ws?.currency;
  }
}
