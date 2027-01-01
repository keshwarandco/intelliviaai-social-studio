import mongoose from 'mongoose';
import type { CapiDestination, ConversionSource, SupportedCurrency } from '@intellivia/shared';
import {
  ConversionEventModel,
  type ConversionDispatchStatus,
  type ConversionEventDoc,
  type HashedUserDataDoc,
} from '../../models/conversion-event.model.js';
import { isValidObjectIdValue } from '../../plugins/tenant-plugin.js';

export class ConversionsError extends Error {
  public readonly statusCode: number;
  public readonly code?: string;

  constructor(statusCode: number, message: string, code?: string) {
    super(message);
    this.name = 'ConversionsError';
    this.statusCode = statusCode;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface StoredConversionEvent {
  id: string;
  workspaceId: string;
  organizationId: string;
  idempotencyKey: string;
  source: ConversionSource;
  eventName: string;
  eventTimeUnix: number;
  valueMinor?: number;
  currency?: SupportedCurrency;
  contactId?: string;
  adCampaignId?: string;
  hashedUserData: HashedUserDataDoc;
  fbp?: string;
  fbc?: string;
  gclid?: string;
  eventSourceUrl?: string;
  destinations: CapiDestination[];
  dispatchStatus: ConversionDispatchStatus;
  createdByUserId?: string;
  createdAt: Date;
  updatedAt: Date;
}

export type PublicConversionEvent = Omit<StoredConversionEvent, 'createdByUserId'>;

export type CreateConversionEventRecord = Omit<
  StoredConversionEvent,
  'id' | 'createdAt' | 'updatedAt'
>;

export interface ConversionEventStore {
  createOnce(
    input: CreateConversionEventRecord
  ): Promise<{ inserted: boolean; event: StoredConversionEvent }>;
  listByWorkspace(workspaceId: string, limit?: number): Promise<StoredConversionEvent[]>;
  updateDispatchStatus(
    workspaceId: string,
    conversionId: string,
    dispatchStatus: ConversionDispatchStatus
  ): Promise<StoredConversionEvent | null>;
}

type LeanConversion = ConversionEventDoc & { _id: { toHexString(): string } };

function isDuplicateKeyError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const e = err as { code?: unknown; cause?: { code?: unknown } };
  return e.code === 11000 || e.cause?.code === 11000;
}

function cloneEvent(event: StoredConversionEvent): StoredConversionEvent {
  return {
    ...event,
    hashedUserData: { ...event.hashedUserData },
    destinations: [...event.destinations],
  };
}

export function toPublicConversionEvent(event: StoredConversionEvent): PublicConversionEvent {
  const { createdByUserId: _actor, ...rest } = event;
  return cloneEvent(rest) as PublicConversionEvent;
}

function mapMongoConversion(doc: LeanConversion): StoredConversionEvent {
  return {
    id: doc._id.toHexString(),
    workspaceId: doc.workspaceId.toHexString(),
    organizationId: doc.organizationId.toHexString(),
    idempotencyKey: doc.idempotencyKey,
    source: doc.source,
    eventName: doc.eventName,
    eventTimeUnix: doc.eventTimeUnix,
    valueMinor: doc.valueMinor,
    currency: doc.currency,
    contactId: doc.contactId?.toHexString(),
    adCampaignId: doc.adCampaignId?.toHexString(),
    hashedUserData: { ...(doc.hashedUserData ?? {}) },
    fbp: doc.fbp,
    fbc: doc.fbc,
    gclid: doc.gclid,
    eventSourceUrl: doc.eventSourceUrl,
    destinations: [...(doc.destinations ?? [])],
    dispatchStatus: doc.dispatchStatus,
    createdByUserId: doc.createdByUserId?.toHexString(),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export class MongoConversionEventStore implements ConversionEventStore {
  async createOnce(
    input: CreateConversionEventRecord
  ): Promise<{ inserted: boolean; event: StoredConversionEvent }> {
    if (!isValidObjectIdValue(input.workspaceId)) {
      throw new ConversionsError(400, 'Invalid workspaceId', 'VALIDATION_ERROR');
    }
    if (!isValidObjectIdValue(input.organizationId)) {
      throw new ConversionsError(400, 'Invalid organizationId', 'VALIDATION_ERROR');
    }
    if (input.contactId !== undefined && !isValidObjectIdValue(input.contactId)) {
      throw new ConversionsError(400, 'Invalid contactId', 'VALIDATION_ERROR');
    }
    if (input.adCampaignId !== undefined && !isValidObjectIdValue(input.adCampaignId)) {
      throw new ConversionsError(400, 'Invalid adCampaignId', 'VALIDATION_ERROR');
    }
    if (input.createdByUserId !== undefined && !isValidObjectIdValue(input.createdByUserId)) {
      throw new ConversionsError(400, 'Invalid createdByUserId', 'VALIDATION_ERROR');
    }

    try {
      const created = await ConversionEventModel.create({
        ...input,
        ...(input.contactId ? { contactId: input.contactId } : {}),
        ...(input.adCampaignId ? { adCampaignId: input.adCampaignId } : {}),
        ...(input.createdByUserId ? { createdByUserId: input.createdByUserId } : {}),
      });
      return {
        inserted: true,
        event: mapMongoConversion(created.toObject() as LeanConversion),
      };
    } catch (err) {
      if (!isDuplicateKeyError(err)) {
        throw err;
      }
      const existing = await ConversionEventModel.findOne({
        workspaceId: input.workspaceId,
        idempotencyKey: input.idempotencyKey,
      }).lean();
      if (!existing) {
        throw err;
      }
      return {
        inserted: false,
        event: mapMongoConversion(existing),
      };
    }
  }

  async listByWorkspace(workspaceId: string, limit = 100): Promise<StoredConversionEvent[]> {
    if (!isValidObjectIdValue(workspaceId)) return [];
    const safeLimit = Math.max(1, Math.min(limit, 500));
    const docs = await ConversionEventModel.find({ workspaceId })
      .sort({ createdAt: -1 })
      .limit(safeLimit)
      .lean();
    return docs.map((doc) => mapMongoConversion(doc));
  }

  async updateDispatchStatus(
    workspaceId: string,
    conversionId: string,
    dispatchStatus: ConversionDispatchStatus
  ): Promise<StoredConversionEvent | null> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(conversionId)) return null;
    const updated = await ConversionEventModel.findOneAndUpdate(
      { workspaceId, _id: conversionId },
      { $set: { dispatchStatus } },
      { new: true }
    ).lean();
    return updated ? mapMongoConversion(updated) : null;
  }
}

export class InMemoryConversionEventStore implements ConversionEventStore {
  private readonly items = new Map<string, StoredConversionEvent>();
  private readonly dedupIndex = new Map<string, string>();

  async createOnce(
    input: CreateConversionEventRecord
  ): Promise<{ inserted: boolean; event: StoredConversionEvent }> {
    const dedupKey = `${input.workspaceId}:${input.idempotencyKey}`;
    const existingId = this.dedupIndex.get(dedupKey);
    if (existingId) {
      const existing = this.items.get(existingId);
      if (existing) {
        return { inserted: false, event: cloneEvent(existing) };
      }
    }

    const id = new mongoose.Types.ObjectId().toHexString();
    const now = new Date();
    const stored: StoredConversionEvent = cloneEvent({
      ...input,
      id,
      createdAt: now,
      updatedAt: now,
    });
    this.items.set(id, stored);
    this.dedupIndex.set(dedupKey, id);
    return { inserted: true, event: cloneEvent(stored) };
  }

  async listByWorkspace(workspaceId: string, limit = 100): Promise<StoredConversionEvent[]> {
    const safeLimit = Math.max(1, Math.min(limit, 500));
    return [...this.items.values()]
      .filter((item) => item.workspaceId === workspaceId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, safeLimit)
      .map(cloneEvent);
  }

  async updateDispatchStatus(
    workspaceId: string,
    conversionId: string,
    dispatchStatus: ConversionDispatchStatus
  ): Promise<StoredConversionEvent | null> {
    const found = this.items.get(conversionId);
    if (!found || found.workspaceId !== workspaceId) return null;
    found.dispatchStatus = dispatchStatus;
    found.updatedAt = new Date();
    return cloneEvent(found);
  }
}
