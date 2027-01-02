import { z } from 'zod';
import {
  ConversionEventCreateSchema,
  type SupportedCurrency,
} from '@intellivia/shared';
import {
  enqueueOutboxEvent,
  type EnqueueOutboxEventInput,
} from '../../models/outbox-event.model.js';
import { WorkspaceModel } from '../../models/workspace.model.js';
import { isValidObjectIdValue } from '../../plugins/tenant-plugin.js';
import { extractHashedUserData, hashPiiForCapi } from './conversions.hasher.js';
import {
  ConversionsError,
  InMemoryConversionEventStore,
  MongoConversionEventStore,
  toPublicConversionEvent,
  type ConversionEventStore,
  type PublicConversionEvent,
} from './conversions.store.js';
import {
  resolveCapiTargets,
  type ConversionsIntegrationsPort,
  type ResolvedCapiTarget,
} from './conversions.targets.js';

export { ConversionsError, InMemoryConversionEventStore, MongoConversionEventStore };
export type {
  ConversionEventStore,
  ConversionsIntegrationsPort,
  PublicConversionEvent,
  ResolvedCapiTarget,
};

export interface ConversionsActorContext {
  workspaceId: string;
  organizationId: string;
  userId?: string;
}

export interface RecordConversionResult {
  deduped: boolean;
  conversion: PublicConversionEvent;
}

export interface ConversionAttributionTouchpointInput {
  workspaceId: string;
  organizationId: string;
  touchpointType: 'conversion';
  channel?: string;
  occurredAt: Date;
  contactId?: string;
  adCampaignId?: string;
  shortCode?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmTerm?: string;
  utmContent?: string;
  conversionEventId: string;
  valueMinor?: number;
  currency?: SupportedCurrency;
  idempotencyKey?: string;
  createdByUserId?: string;
}

const ConversionAttributionFieldsSchema = ConversionEventCreateSchema.extend({
  utmSource: z.string().trim().max(100).optional(),
  utmMedium: z.string().trim().max(100).optional(),
  utmCampaign: z.string().trim().max(120).optional(),
  utmTerm: z.string().trim().max(120).optional(),
  utmContent: z.string().trim().max(120).optional(),
  shortLinkCode: z.string().trim().max(64).optional(),
  shortCode: z.string().trim().max(64).optional(),
  skipAttributionTouchpoint: z.boolean().optional(),
});

export interface ConversionsServiceOptions {
  store?: ConversionEventStore;
  integrationsService: ConversionsIntegrationsPort;
  getWorkspaceCurrency?: (workspaceId: string) => Promise<SupportedCurrency | undefined>;
  enqueueOutbox?: (input: EnqueueOutboxEventInput) => Promise<unknown>;
  recordAttributionTouchpoint?: (input: ConversionAttributionTouchpointInput) => Promise<unknown>;
  now?: () => Date;
}

async function defaultGetWorkspaceCurrency(
  workspaceId: string
): Promise<SupportedCurrency | undefined> {
  if (!isValidObjectIdValue(workspaceId)) return undefined;
  const ws = await WorkspaceModel.findById(workspaceId).select({ currency: 1 }).lean();
  return ws?.currency;
}

/**
 * Closed-loop Conversions API service supporting SHA-256 PII normalization/hashing,
 * atomic per-workspace idempotency deduplication, currency fallback resolution,
 * and `conversion.dispatch.requested` outbox emission for Meta CAPI & Google Enhanced Conversions.
 */
export class ConversionsService {
  private readonly store: ConversionEventStore;
  private readonly integrationsService: ConversionsIntegrationsPort;
  private readonly getWorkspaceCurrency: (
    workspaceId: string
  ) => Promise<SupportedCurrency | undefined>;
  private readonly enqueueOutbox: (input: EnqueueOutboxEventInput) => Promise<unknown>;
  private readonly recordAttributionTouchpoint?: (
    input: ConversionAttributionTouchpointInput
  ) => Promise<unknown>;
  private readonly now: () => Date;

  constructor(options: ConversionsServiceOptions) {
    this.store = options.store ?? new MongoConversionEventStore();
    this.integrationsService = options.integrationsService;
    this.getWorkspaceCurrency = options.getWorkspaceCurrency ?? defaultGetWorkspaceCurrency;
    this.enqueueOutbox = options.enqueueOutbox ?? ((input) => enqueueOutboxEvent(input));
    this.recordAttributionTouchpoint = options.recordAttributionTouchpoint;
    this.now = options.now ?? (() => new Date());
  }

  async listConversions(workspaceId: string, limit = 100): Promise<PublicConversionEvent[]> {
    const rows = await this.store.listByWorkspace(workspaceId, limit);
    return rows.map(toPublicConversionEvent);
  }

  async recordAndQueueConversion(
    ctx: ConversionsActorContext,
    rawInput: unknown,
    options?: { skipAttributionTouchpoint?: boolean }
  ): Promise<RecordConversionResult> {
    const parsed = ConversionAttributionFieldsSchema.parse(rawInput);

    if (parsed.contactId !== undefined && !isValidObjectIdValue(parsed.contactId)) {
      throw new ConversionsError(400, 'Invalid contactId', 'VALIDATION_ERROR');
    }
    if (parsed.adCampaignId !== undefined && !isValidObjectIdValue(parsed.adCampaignId)) {
      throw new ConversionsError(400, 'Invalid adCampaignId', 'VALIDATION_ERROR');
    }

    let currency = parsed.currency;
    if (parsed.valueMinor !== undefined && !currency) {
      currency = await this.getWorkspaceCurrency(ctx.workspaceId);
      if (!currency) {
        throw new ConversionsError(
          400,
          'currency is required when valueMinor is provided',
          'CURRENCY_REQUIRED'
        );
      }
    }

    const targets = await resolveCapiTargets(
      this.integrationsService,
      ctx.workspaceId,
      parsed.destinations
    );
    const destinations = targets.map((t) => t.destination);
    const eventTimeUnix = parsed.eventTimeUnix ?? Math.floor(this.now().getTime() / 1000);

    const hashed = hashPiiForCapi({
      email: parsed.email,
      phone: parsed.phone,
      firstName: parsed.firstName,
      lastName: parsed.lastName,
      country: parsed.country,
      fbp: parsed.fbp,
      fbc: parsed.fbc,
      gclid: parsed.gclid,
      eventSourceUrl: parsed.eventSourceUrl,
      valueMinor: parsed.valueMinor,
      currency,
      eventName: parsed.eventName,
      eventTimeUnix,
    });
    const hashedUserData = extractHashedUserData(hashed);

    const { inserted, event } = await this.store.createOnce({
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      idempotencyKey: parsed.idempotencyKey,
      source: parsed.source,
      eventName: hashed.eventName ?? parsed.eventName,
      eventTimeUnix,
      ...(hashed.valueMinor !== undefined ? { valueMinor: hashed.valueMinor } : {}),
      ...(hashed.currency !== undefined ? { currency: hashed.currency } : {}),
      ...(parsed.contactId ? { contactId: parsed.contactId } : {}),
      ...(parsed.adCampaignId ? { adCampaignId: parsed.adCampaignId } : {}),
      hashedUserData,
      ...(hashed.fbp ? { fbp: hashed.fbp } : {}),
      ...(hashed.fbc ? { fbc: hashed.fbc } : {}),
      ...(hashed.gclid ? { gclid: hashed.gclid } : {}),
      ...(hashed.eventSourceUrl ? { eventSourceUrl: hashed.eventSourceUrl } : {}),
      destinations,
      dispatchStatus: destinations.length > 0 ? 'queued' : 'skipped_no_destination',
      ...(ctx.userId ? { createdByUserId: ctx.userId } : {}),
    });

    if (!inserted) {
      return { deduped: true, conversion: toPublicConversionEvent(event) };
    }

    if (targets.length > 0) {
      try {
        await this.enqueueOutbox({
          workspaceId: ctx.workspaceId,
          organizationId: ctx.organizationId,
          eventType: 'conversion.dispatch.requested',
          aggregateType: 'ConversionEvent',
          aggregateId: event.id,
          idempotencyKey: `conversion.dispatch.requested:${event.id}`,
          payload: {
            conversionId: event.id,
            workspaceId: event.workspaceId,
            organizationId: event.organizationId,
            idempotencyKey: event.idempotencyKey,
            source: event.source,
            eventName: event.eventName,
            eventTimeUnix: event.eventTimeUnix,
            ...(event.valueMinor !== undefined ? { valueMinor: event.valueMinor } : {}),
            ...(event.currency !== undefined ? { currency: event.currency } : {}),
            ...(event.contactId ? { contactId: event.contactId } : {}),
            ...(event.adCampaignId ? { adCampaignId: event.adCampaignId } : {}),
            hashedUserData: event.hashedUserData,
            ...(event.fbp ? { fbp: event.fbp } : {}),
            ...(event.fbc ? { fbc: event.fbc } : {}),
            ...(event.gclid ? { gclid: event.gclid } : {}),
            ...(event.eventSourceUrl ? { eventSourceUrl: event.eventSourceUrl } : {}),
            destinations: event.destinations,
            destinationTargets: targets,
          },
        });
      } catch (err) {
        await this.store
          .updateDispatchStatus(ctx.workspaceId, event.id, 'failed')
          .catch(() => undefined);
        throw err;
      }
    }

    const shortCode = parsed.shortLinkCode?.trim() || parsed.shortCode?.trim() || undefined;
    const hasAttributionSignals = Boolean(
      parsed.utmSource ||
        parsed.utmMedium ||
        parsed.utmCampaign ||
        parsed.utmTerm ||
        parsed.utmContent ||
        parsed.adCampaignId ||
        shortCode
    );
    const shouldRecordTouchpoint =
      Boolean(this.recordAttributionTouchpoint) &&
      !options?.skipAttributionTouchpoint &&
      !parsed.skipAttributionTouchpoint &&
      hasAttributionSignals;

    if (shouldRecordTouchpoint) {
      await this.recordAttributionTouchpoint!({
        workspaceId: ctx.workspaceId,
        organizationId: ctx.organizationId,
        touchpointType: 'conversion',
        channel:
          parsed.utmSource ||
          (parsed.adCampaignId ? 'paid_ads' : shortCode ? 'short_link' : parsed.utmMedium || 'direct'),
        occurredAt: new Date(event.eventTimeUnix * 1000),
        ...(event.contactId ? { contactId: event.contactId } : {}),
        ...(event.adCampaignId ? { adCampaignId: event.adCampaignId } : {}),
        ...(shortCode ? { shortCode } : {}),
        ...(parsed.utmSource ? { utmSource: parsed.utmSource } : {}),
        ...(parsed.utmMedium ? { utmMedium: parsed.utmMedium } : {}),
        ...(parsed.utmCampaign ? { utmCampaign: parsed.utmCampaign } : {}),
        ...(parsed.utmTerm ? { utmTerm: parsed.utmTerm } : {}),
        ...(parsed.utmContent ? { utmContent: parsed.utmContent } : {}),
        conversionEventId: event.id,
        ...(event.valueMinor !== undefined ? { valueMinor: event.valueMinor } : {}),
        ...(event.currency !== undefined ? { currency: event.currency } : {}),
        idempotencyKey: `conversion:${event.id}`,
        ...(ctx.userId ? { createdByUserId: ctx.userId } : {}),
      });
    }

    return { deduped: false, conversion: toPublicConversionEvent(event) };
  }
}
