import { AttributionQuerySchema, type SupportedCurrency } from '@intellivia/shared';
import { isValidObjectIdValue } from '../../plugins/tenant-plugin.js';
import { computeAttributionSummary } from './attribution.calculator.js';
import {
  isPaidTouchpoint,
  resolveTouchpointChannel,
} from './attribution.helpers.js';
import { InMemoryAttributionStore } from './attribution.memory-store.js';
import { MongoAttributionStore, toPublicAttributionTouchpoint } from './attribution.store.js';
import {
  AttributionError,
  AttributionTouchpointCreateSchema,
  type AttributionStore,
  type AttributionSummaryResult,
  type PublicAttributionTouchpoint,
  type RecordTouchpointInput,
} from './attribution.types.js';

export { AttributionError, AttributionTouchpointCreateSchema, InMemoryAttributionStore, MongoAttributionStore };
export type {
  AttributionStore,
  AttributionSummaryResult,
  PublicAttributionTouchpoint,
  RecordTouchpointInput,
};

export interface AttributionActorContext {
  workspaceId: string;
  organizationId: string;
  userId?: string;
}

export interface AttributionServiceOptions {
  store?: AttributionStore;
  now?: () => Date;
}

/**
 * Multi-Touch Attribution BI Engine service supporting touchpoint ingestion,
 * First-Touch / Last-Touch / Linear minor-unit attribution, Paid vs Organic pipeline
 * separation, ad + messaging spend aggregation, and CPL/CAC/ROAS/ROI KPIs.
 */
export class AttributionService {
  private readonly store: AttributionStore;
  private readonly now: () => Date;

  constructor(options: AttributionServiceOptions = {}) {
    this.store = options.store ?? new MongoAttributionStore();
    this.now = options.now ?? (() => new Date());
  }

  private async persistTouchpoint(
    ctx: AttributionActorContext,
    rawInput: unknown
  ): Promise<{ deduped: boolean; touchpoint: PublicAttributionTouchpoint }> {
    const parsed = AttributionTouchpointCreateSchema.parse(rawInput);

    const optionalObjectIds: Array<[string, string | undefined]> = [
      ['contactId', parsed.contactId],
      ['funnelId', parsed.funnelId],
      ['shortLinkId', parsed.shortLinkId],
      ['adCampaignId', parsed.adCampaignId],
      ['conversionEventId', parsed.conversionEventId],
    ];
    for (const [field, value] of optionalObjectIds) {
      if (value !== undefined && !isValidObjectIdValue(value)) {
        throw new AttributionError(400, `Invalid ${field}`, 'VALIDATION_ERROR');
      }
    }

    const shortCode = parsed.shortCode?.trim() || parsed.shortLinkCode?.trim() || undefined;
    const channel = resolveTouchpointChannel({
      channel: parsed.channel,
      utmSource: parsed.utmSource,
      utmMedium: parsed.utmMedium,
      adCampaignId: parsed.adCampaignId,
      shortCode,
    });
    const isPaid = isPaidTouchpoint({
      isPaid: parsed.isPaid,
      touchpointType: parsed.touchpointType,
      channel,
      utmMedium: parsed.utmMedium,
      adCampaignId: parsed.adCampaignId,
    });

    let currency: SupportedCurrency | undefined = parsed.currency;
    if (parsed.valueMinor !== undefined && !currency) {
      currency = await this.store.getWorkspaceCurrency(ctx.workspaceId);
      if (!currency) {
        throw new AttributionError(
          400,
          'currency is required when valueMinor is provided',
          'CURRENCY_REQUIRED'
        );
      }
    }

    const occurredAt =
      parsed.occurredAt instanceof Date
        ? parsed.occurredAt
        : parsed.occurredAt
          ? new Date(parsed.occurredAt)
          : this.now();

    const { inserted, touchpoint } = await this.store.createTouchpoint({
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      touchpointType: parsed.touchpointType,
      channel,
      isPaid,
      occurredAt,
      ...(parsed.contactId ? { contactId: parsed.contactId } : {}),
      ...(parsed.anonymousId ? { anonymousId: parsed.anonymousId } : {}),
      ...(parsed.funnelId ? { funnelId: parsed.funnelId } : {}),
      ...(parsed.shortLinkId ? { shortLinkId: parsed.shortLinkId } : {}),
      ...(shortCode ? { shortCode } : {}),
      ...(parsed.adCampaignId ? { adCampaignId: parsed.adCampaignId } : {}),
      ...(parsed.conversionEventId ? { conversionEventId: parsed.conversionEventId } : {}),
      ...(parsed.utmSource ? { utmSource: parsed.utmSource } : {}),
      ...(parsed.utmMedium ? { utmMedium: parsed.utmMedium } : {}),
      ...(parsed.utmCampaign ? { utmCampaign: parsed.utmCampaign } : {}),
      ...(parsed.utmTerm ? { utmTerm: parsed.utmTerm } : {}),
      ...(parsed.utmContent ? { utmContent: parsed.utmContent } : {}),
      ...(parsed.valueMinor !== undefined ? { valueMinor: parsed.valueMinor } : {}),
      ...(currency ? { currency } : {}),
      ...(parsed.idempotencyKey ? { idempotencyKey: parsed.idempotencyKey } : {}),
      ...(parsed.metadata ? { metadata: parsed.metadata } : {}),
      ...(ctx.userId ? { createdByUserId: ctx.userId } : {}),
    });

    return {
      deduped: !inserted,
      touchpoint: toPublicAttributionTouchpoint(touchpoint),
    };
  }

  /**
   * Internal helper used by FunnelsService and ConversionsService to record attribution touchpoints.
   */
  async recordTouchpoint(input: RecordTouchpointInput): Promise<PublicAttributionTouchpoint> {
    const { workspaceId, organizationId, createdByUserId, ...payload } = input;
    const { touchpoint } = await this.persistTouchpoint(
      { workspaceId, organizationId, userId: createdByUserId },
      payload
    );
    return touchpoint;
  }

  async createTouchpointFromRequest(
    ctx: AttributionActorContext,
    rawInput: unknown
  ): Promise<{ deduped: boolean; touchpoint: PublicAttributionTouchpoint }> {
    return this.persistTouchpoint(ctx, rawInput);
  }

  async getSummary(
    workspaceId: string,
    rawQuery: unknown = {}
  ): Promise<AttributionSummaryResult> {
    const query = AttributionQuerySchema.parse(rawQuery ?? {});

    const from = query.from ? new Date(query.from) : undefined;
    const to = query.to ? new Date(query.to) : undefined;
    if (from && to && from.getTime() > to.getTime()) {
      throw new AttributionError(
        400,
        '`from` must be earlier than or equal to `to`',
        'INVALID_DATE_RANGE'
      );
    }
    if (query.campaignId !== undefined && !isValidObjectIdValue(query.campaignId)) {
      throw new AttributionError(400, 'Invalid campaignId', 'VALIDATION_ERROR');
    }

    const currency = (await this.store.getWorkspaceCurrency(workspaceId)) ?? 'GBP';
    const filter = { ...(from ? { from } : {}), ...(to ? { to } : {}) };

    const [touchpoints, conversions, adMetrics, adCampaigns, messagingEntries] = await Promise.all([
      this.store.listTouchpoints(workspaceId, filter),
      this.store.listConversions(workspaceId, filter),
      this.store.listAdMetrics(workspaceId, filter),
      this.store.listAdCampaigns(workspaceId),
      this.store.listMessagingLedgerEntries(workspaceId, filter),
    ]);

    return computeAttributionSummary({
      model: query.model,
      currency,
      touchpoints,
      conversions,
      adMetrics,
      adCampaigns,
      messagingEntries,
      campaignId: query.campaignId,
      channel: query.channel,
    });
  }
}
