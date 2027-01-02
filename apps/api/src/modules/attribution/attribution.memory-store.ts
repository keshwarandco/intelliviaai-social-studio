import mongoose from 'mongoose';
import type { SupportedCurrency } from '@intellivia/shared';
import type { ConversionEventStore } from '../conversions/conversions.store.js';
import type {
  AttributionAdCampaignRecord,
  AttributionAdMetricRecord,
  AttributionConversionRecord,
  AttributionDateFilter,
  AttributionMessagingLedgerRecord,
  AttributionStore,
  CreateAttributionTouchpointRecord,
  StoredAttributionTouchpoint,
} from './attribution.types.js';

export interface InMemoryAttributionStoreOptions {
  workspaceCurrencies?: Record<string, SupportedCurrency>;
  conversionStore?: Pick<ConversionEventStore, 'listByWorkspace'>;
}

/**
 * In-memory store for Attribution BI tests, supporting direct seeding and
 * optional live reads from `InMemoryConversionEventStore`.
 */
export class InMemoryAttributionStore implements AttributionStore {
  private readonly touchpoints = new Map<string, StoredAttributionTouchpoint>();
  private readonly dedupIndex = new Map<string, string>();
  private readonly conversions: AttributionConversionRecord[] = [];
  private readonly adMetrics: AttributionAdMetricRecord[] = [];
  private readonly adCampaigns: AttributionAdCampaignRecord[] = [];
  private readonly messagingEntries: AttributionMessagingLedgerRecord[] = [];
  private readonly workspaceCurrencies = new Map<string, SupportedCurrency>();
  private readonly conversionStore?: Pick<ConversionEventStore, 'listByWorkspace'>;

  constructor(options: InMemoryAttributionStoreOptions = {}) {
    this.conversionStore = options.conversionStore;
    for (const [wsId, curr] of Object.entries(options.workspaceCurrencies ?? {})) {
      this.workspaceCurrencies.set(wsId, curr);
    }
  }

  setWorkspaceCurrency(workspaceId: string, currency: SupportedCurrency): void {
    this.workspaceCurrencies.set(workspaceId, currency);
  }

  seedConversion(conv: AttributionConversionRecord): void {
    this.conversions.push({ ...conv });
  }

  seedAdMetric(metric: AttributionAdMetricRecord): void {
    this.adMetrics.push({ ...metric });
  }

  seedAdCampaign(campaign: AttributionAdCampaignRecord): void {
    this.adCampaigns.push({ ...campaign });
  }

  seedMessagingLedgerEntry(entry: AttributionMessagingLedgerRecord): void {
    this.messagingEntries.push({ ...entry });
  }

  async createTouchpoint(
    input: CreateAttributionTouchpointRecord
  ): Promise<{ inserted: boolean; touchpoint: StoredAttributionTouchpoint }> {
    if (input.idempotencyKey) {
      const dedupKey = `${input.workspaceId}:${input.idempotencyKey}`;
      const existingId = this.dedupIndex.get(dedupKey);
      if (existingId) {
        const existing = this.touchpoints.get(existingId);
        if (existing) {
          return { inserted: false, touchpoint: { ...existing } };
        }
      }
    }

    const id = new mongoose.Types.ObjectId().toHexString();
    const now = new Date();
    const stored: StoredAttributionTouchpoint = {
      ...input,
      ...(input.metadata ? { metadata: { ...input.metadata } } : {}),
      id,
      createdAt: now,
      updatedAt: now,
    };
    this.touchpoints.set(id, stored);
    if (input.idempotencyKey) {
      this.dedupIndex.set(`${input.workspaceId}:${input.idempotencyKey}`, id);
    }
    return { inserted: true, touchpoint: { ...stored } };
  }

  async listTouchpoints(
    workspaceId: string,
    filter?: AttributionDateFilter
  ): Promise<StoredAttributionTouchpoint[]> {
    const fromMs = filter?.from?.getTime();
    const toMs = filter?.to?.getTime();
    return [...this.touchpoints.values()]
      .filter((tp) => {
        if (tp.workspaceId !== workspaceId) return false;
        const ts = tp.occurredAt.getTime();
        if (fromMs !== undefined && ts < fromMs) return false;
        if (toMs !== undefined && ts > toMs) return false;
        return true;
      })
      .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())
      .map((tp) => ({ ...tp }));
  }

  async listConversions(
    workspaceId: string,
    filter?: AttributionDateFilter
  ): Promise<AttributionConversionRecord[]> {
    const fromSec = filter?.from ? Math.floor(filter.from.getTime() / 1000) : undefined;
    const toSec = filter?.to ? Math.floor(filter.to.getTime() / 1000) : undefined;
    const fromStore = this.conversionStore
      ? await this.conversionStore.listByWorkspace(workspaceId, 500)
      : [];

    const combined = new Map<string, AttributionConversionRecord>();
    for (const c of fromStore) {
      combined.set(c.id, {
        id: c.id,
        workspaceId: c.workspaceId,
        eventName: c.eventName,
        source: c.source,
        eventTimeUnix: c.eventTimeUnix,
        valueMinor: c.valueMinor,
        currency: c.currency,
        contactId: c.contactId,
        adCampaignId: c.adCampaignId,
      });
    }
    for (const c of this.conversions) {
      if (c.workspaceId === workspaceId) {
        combined.set(c.id, { ...c });
      }
    }

    return [...combined.values()].filter((c) => {
      if (fromSec !== undefined && c.eventTimeUnix < fromSec) return false;
      if (toSec !== undefined && c.eventTimeUnix > toSec) return false;
      return true;
    });
  }

  async listAdMetrics(
    workspaceId: string,
    filter?: AttributionDateFilter
  ): Promise<AttributionAdMetricRecord[]> {
    const fromKey = filter?.from?.toISOString().slice(0, 10);
    const toKey = filter?.to?.toISOString().slice(0, 10);
    return this.adMetrics
      .filter((m) => {
        if (m.workspaceId !== workspaceId) return false;
        if (fromKey && m.dateKey < fromKey) return false;
        if (toKey && m.dateKey > toKey) return false;
        return true;
      })
      .map((m) => ({ ...m }));
  }

  async listAdCampaigns(workspaceId: string): Promise<AttributionAdCampaignRecord[]> {
    return this.adCampaigns
      .filter((c) => c.workspaceId === workspaceId)
      .map((c) => ({ ...c }));
  }

  async listMessagingLedgerEntries(
    workspaceId: string,
    filter?: AttributionDateFilter
  ): Promise<AttributionMessagingLedgerRecord[]> {
    const fromMs = filter?.from?.getTime();
    const toMs = filter?.to?.getTime();
    return this.messagingEntries
      .filter((e) => {
        if (e.workspaceId !== workspaceId) return false;
        const ts = e.createdAt.getTime();
        if (fromMs !== undefined && ts < fromMs) return false;
        if (toMs !== undefined && ts > toMs) return false;
        return true;
      })
      .map((e) => ({ ...e }));
  }

  async getWorkspaceCurrency(workspaceId: string): Promise<SupportedCurrency | undefined> {
    return this.workspaceCurrencies.get(workspaceId);
  }
}
