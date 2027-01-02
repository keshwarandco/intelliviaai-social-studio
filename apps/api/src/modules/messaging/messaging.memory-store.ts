import mongoose from 'mongoose';
import type { WorkspaceComplianceConfig } from '../compliance/preflight.service.js';
import {
  MessagingError,
  type ContactMessagingTarget,
  type DeliveryReceiptUpdatePatch,
  type MessagingStore,
  type StoredDeliveryReceipt,
  type WebPushSubscriptionTarget,
} from './messaging.types.js';

export class InMemoryMessagingStore implements MessagingStore {
  private readonly contacts = new Map<string, ContactMessagingTarget & { workspaceId: string }>();
  private readonly webPushSubscriptions = new Map<string, WebPushSubscriptionTarget>();
  private readonly configs = new Map<string, WorkspaceComplianceConfig>();
  public readonly receipts: StoredDeliveryReceipt[] = [];

  seedContact(workspaceId: string, contact: ContactMessagingTarget): void {
    this.contacts.set(`${workspaceId}:${contact.id}`, { ...contact, workspaceId });
  }

  seedWebPushSubscription(
    workspaceId: string,
    contactId: string,
    sub: WebPushSubscriptionTarget
  ): void {
    this.webPushSubscriptions.set(`${workspaceId}:${contactId}`, {
      ...sub,
      keys: { ...sub.keys },
    });
  }

  seedWorkspaceConfig(workspaceId: string, config: WorkspaceComplianceConfig): void {
    this.configs.set(workspaceId, { ...config });
  }

  async findContact(workspaceId: string, contactId: string): Promise<ContactMessagingTarget | null> {
    const found = this.contacts.get(`${workspaceId}:${contactId}`);
    return found ? { ...found } : null;
  }

  async findActiveWebPushSubscription(
    workspaceId: string,
    contactId: string
  ): Promise<WebPushSubscriptionTarget | null> {
    const found = this.webPushSubscriptions.get(`${workspaceId}:${contactId}`);
    return found ? { ...found, keys: { ...found.keys } } : null;
  }

  async getWorkspaceComplianceConfig(workspaceId: string): Promise<WorkspaceComplianceConfig | null> {
    const found = this.configs.get(workspaceId);
    return found ? { ...found } : null;
  }

  async findReceiptByIdempotencyKey(
    workspaceId: string,
    idempotencyKey: string
  ): Promise<StoredDeliveryReceipt | null> {
    const found = this.receipts.find(
      (r) => r.workspaceId === workspaceId && r.idempotencyKey === idempotencyKey
    );
    return found ? { ...found } : null;
  }

  async createDeliveryReceipt(
    input: Omit<StoredDeliveryReceipt, 'id' | 'createdAt' | 'updatedAt'>
  ): Promise<StoredDeliveryReceipt> {
    const duplicate = this.receipts.find(
      (r) => r.workspaceId === input.workspaceId && r.idempotencyKey === input.idempotencyKey
    );
    if (duplicate) {
      throw new MessagingError(
        409,
        'Duplicate delivery receipt idempotencyKey',
        'DUPLICATE_IDEMPOTENCY_KEY'
      );
    }
    const now = new Date();
    const record: StoredDeliveryReceipt = {
      ...input,
      id: new mongoose.Types.ObjectId().toHexString(),
      createdAt: now,
      updatedAt: now,
    };
    this.receipts.push(record);
    return { ...record };
  }

  async updateReceipt(
    workspaceId: string,
    receiptId: string,
    patch: DeliveryReceiptUpdatePatch
  ): Promise<StoredDeliveryReceipt | null> {
    const idx = this.receipts.findIndex(
      (r) => r.workspaceId === workspaceId && r.id === receiptId
    );
    if (idx === -1) return null;
    const updated: StoredDeliveryReceipt = {
      ...this.receipts[idx],
      ...patch,
      updatedAt: new Date(),
    };
    this.receipts[idx] = updated;
    return { ...updated };
  }
}
