import type {
  PaymentGatewayType,
  SupportedCurrency,
  TargetCountry,
} from '@intellivia/shared';
import {
  BillingEventModel,
  type BillingEventDoc,
  type BillingEventStatus,
  type SubscriptionStatus,
} from '../../models/billing-event.model.js';
import { OrganizationModel, type OrganizationStatus } from '../../models/organization.model.js';
import { isValidObjectIdValue } from '../../plugins/tenant-plugin.js';
import { BillingError } from './gst-invoice.js';
import { ONE_TIME_PACK_CODES, getPlanDefinition } from './billing.providers.js';

export interface BillingOrganizationRecord {
  id: string;
  billingCountry: TargetCountry;
  primaryCurrency: SupportedCurrency;
  status: OrganizationStatus;
}

export interface StoredBillingEvent {
  organizationId: string;
  workspaceId?: string;
  provider: PaymentGatewayType;
  providerEventId: string;
  eventType: string;
  status: BillingEventStatus;
  amountMinor?: number;
  currency?: SupportedCurrency;
  creditsGranted: number;
  planCode?: string;
  subscriptionStatus?: SubscriptionStatus;
  gstin?: string;
  sacCode?: string;
  gstAmountPaise?: number;
  totalPaise?: number;
  metadata?: Record<string, string>;
  processedAt: Date;
}

export interface BillingStore {
  findOrganization(organizationId: string): Promise<BillingOrganizationRecord | null>;
  findLatestSubscriptionEvent(organizationId: string): Promise<StoredBillingEvent | null>;
  recordEventOnce(
    event: StoredBillingEvent
  ): Promise<{ inserted: boolean; event: StoredBillingEvent }>;
  findEventByProviderEventId(providerEventId: string): Promise<StoredBillingEvent | null>;
  deleteEventByProviderEventId(providerEventId: string): Promise<void>;
}

function isDuplicateKeyError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 11000;
}

type MappableBillingEventDoc = Omit<BillingEventDoc, 'metadata'> & {
  metadata?: Map<string, string> | Record<string, string>;
};

function mapMongoBillingEvent(doc: MappableBillingEventDoc): StoredBillingEvent {
  let metadata: Record<string, string> | undefined;
  if (doc.metadata) {
    metadata = {};
    const entries =
      doc.metadata instanceof Map ? doc.metadata.entries() : Object.entries(doc.metadata);
    for (const [key, value] of entries) {
      if (typeof value === 'string') {
        metadata[key] = value;
      }
    }
  }

  return {
    organizationId: doc.organizationId.toHexString(),
    workspaceId: doc.workspaceId?.toHexString(),
    provider: doc.provider,
    providerEventId: doc.providerEventId,
    eventType: doc.eventType,
    status: doc.status,
    amountMinor: doc.amountMinor,
    currency: doc.currency,
    creditsGranted: doc.creditsGranted,
    planCode: doc.planCode,
    subscriptionStatus: doc.subscriptionStatus,
    gstin: doc.gstin,
    sacCode: doc.sacCode,
    gstAmountPaise: doc.gstAmountPaise,
    totalPaise: doc.totalPaise,
    metadata,
    processedAt: doc.processedAt ?? doc.createdAt,
  };
}

/**
 * In-memory billing store for deterministic unit and Fastify route tests.
 */
export class InMemoryBillingStore implements BillingStore {
  private readonly organizations = new Map<string, BillingOrganizationRecord>();
  private readonly eventsByProviderId = new Map<string, StoredBillingEvent>();
  private readonly eventOrder: string[] = [];

  constructor(
    initialOrgs: Record<
      string,
      { billingCountry: TargetCountry; primaryCurrency: SupportedCurrency; status?: OrganizationStatus }
    > = {}
  ) {
    for (const [id, org] of Object.entries(initialOrgs)) {
      this.organizations.set(id, {
        id,
        billingCountry: org.billingCountry,
        primaryCurrency: org.primaryCurrency,
        status: org.status ?? 'active',
      });
    }
  }

  async findOrganization(organizationId: string): Promise<BillingOrganizationRecord | null> {
    const org = this.organizations.get(organizationId);
    return org ? { ...org } : null;
  }

  async findLatestSubscriptionEvent(organizationId: string): Promise<StoredBillingEvent | null> {
    for (let i = this.eventOrder.length - 1; i >= 0; i--) {
      const event = this.eventsByProviderId.get(this.eventOrder[i]);
      if (
        event &&
        event.organizationId === organizationId &&
        event.status === 'processed' &&
        (!event.planCode || !getPlanDefinition(event.planCode)?.isOneTimeCreditPack) &&
        (event.subscriptionStatus !== undefined || event.planCode !== undefined)
      ) {
        return { ...event };
      }
    }
    return null;
  }

  async recordEventOnce(
    event: StoredBillingEvent
  ): Promise<{ inserted: boolean; event: StoredBillingEvent }> {
    const existing = this.eventsByProviderId.get(event.providerEventId);
    if (existing) {
      return { inserted: false, event: { ...existing } };
    }
    const stored: StoredBillingEvent = {
      ...event,
      metadata: event.metadata ? { ...event.metadata } : undefined,
    };
    this.eventsByProviderId.set(event.providerEventId, stored);
    this.eventOrder.push(event.providerEventId);
    return { inserted: true, event: { ...stored } };
  }

  async findEventByProviderEventId(providerEventId: string): Promise<StoredBillingEvent | null> {
    const event = this.eventsByProviderId.get(providerEventId);
    return event ? { ...event } : null;
  }

  async deleteEventByProviderEventId(providerEventId: string): Promise<void> {
    this.eventsByProviderId.delete(providerEventId);
    const idx = this.eventOrder.indexOf(providerEventId);
    if (idx !== -1) {
      this.eventOrder.splice(idx, 1);
    }
  }
}

/**
 * MongoDB billing store querying Organization and BillingEvent explicitly by organizationId.
 */
export class MongoBillingStore implements BillingStore {
  async findOrganization(organizationId: string): Promise<BillingOrganizationRecord | null> {
    if (!isValidObjectIdValue(organizationId)) {
      return null;
    }
    const doc = await OrganizationModel.findById(organizationId)
      .select('billingCountry primaryCurrency status')
      .lean();
    if (!doc) {
      return null;
    }
    return {
      id: doc._id.toHexString(),
      billingCountry: doc.billingCountry,
      primaryCurrency: doc.primaryCurrency,
      status: doc.status,
    };
  }

  async findLatestSubscriptionEvent(organizationId: string): Promise<StoredBillingEvent | null> {
    if (!isValidObjectIdValue(organizationId)) {
      return null;
    }
    const doc = await BillingEventModel.findOne({
      organizationId,
      status: 'processed',
      planCode: { $nin: ONE_TIME_PACK_CODES },
      $or: [
        { subscriptionStatus: { $exists: true, $ne: null } },
        { planCode: { $exists: true, $ne: null } },
      ],
    })
      .sort({ processedAt: -1, createdAt: -1 })
      .lean();
    return doc ? mapMongoBillingEvent(doc) : null;
  }

  async recordEventOnce(
    event: StoredBillingEvent
  ): Promise<{ inserted: boolean; event: StoredBillingEvent }> {
    if (!isValidObjectIdValue(event.organizationId)) {
      throw new BillingError(400, 'Invalid organizationId', 'INVALID_ID');
    }
    if (event.workspaceId !== undefined && !isValidObjectIdValue(event.workspaceId)) {
      throw new BillingError(400, 'Invalid workspaceId', 'INVALID_ID');
    }

    try {
      const created = await BillingEventModel.create({
        organizationId: event.organizationId,
        workspaceId: event.workspaceId,
        provider: event.provider,
        providerEventId: event.providerEventId,
        eventType: event.eventType,
        status: event.status,
        amountMinor: event.amountMinor,
        currency: event.currency,
        creditsGranted: event.creditsGranted,
        planCode: event.planCode,
        subscriptionStatus: event.subscriptionStatus,
        gstin: event.gstin,
        sacCode: event.sacCode,
        gstAmountPaise: event.gstAmountPaise,
        totalPaise: event.totalPaise,
        metadata: event.metadata,
        processedAt: event.processedAt,
      });
      return { inserted: true, event: mapMongoBillingEvent(created) };
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        const existing = await BillingEventModel.findOne({
          providerEventId: event.providerEventId,
        }).lean();
        if (existing) {
          return { inserted: false, event: mapMongoBillingEvent(existing) };
        }
      }
      throw err;
    }
  }

  async findEventByProviderEventId(providerEventId: string): Promise<StoredBillingEvent | null> {
    const doc = await BillingEventModel.findOne({ providerEventId }).lean();
    return doc ? mapMongoBillingEvent(doc) : null;
  }

  async deleteEventByProviderEventId(providerEventId: string): Promise<void> {
    await BillingEventModel.deleteOne({ providerEventId });
  }
}
