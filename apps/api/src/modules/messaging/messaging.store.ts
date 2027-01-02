import mongoose from 'mongoose';
import type { DirectChannel } from '@intellivia/shared';
import { ContactModel } from '../../models/contact.model.js';
import {
  DeliveryReceiptModel,
  type DeliveryReceiptDoc,
  type DeliveryReceiptStatus,
} from '../../models/delivery-receipt.model.js';
import { WebPushSubscriptionModel } from '../../models/web-push-subscription.model.js';
import { WorkspaceModel } from '../../models/workspace.model.js';
import { WorkspaceIntegrationModel } from '../../models/workspace-integration.model.js';
import { isValidObjectIdValue } from '../../plugins/tenant-plugin.js';
import {
  ContactComplianceState,
  WorkspaceComplianceConfig,
} from '../compliance/preflight.service.js';
import { buildIntegrationVaultAad } from '../integrations/integrations.service.js';
import { decryptSecrets } from '../integrations/vault-crypto.js';

const VAULT_KEY_HEX_REGEX = /^[0-9a-fA-F]{64}$/;

export class MessagingError extends Error {
  public readonly statusCode: number;
  public readonly code?: string;

  constructor(statusCode: number, message: string, code?: string) {
    super(message);
    this.name = 'MessagingError';
    this.statusCode = statusCode;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface ContactMessagingTarget extends ContactComplianceState {
  id: string;
  email?: string;
  phone?: string;
}

export interface WebPushSubscriptionTarget {
  id: string;
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  expirationTime?: number | null;
}

export interface StoredDeliveryReceipt {
  id: string;
  workspaceId: string;
  organizationId: string;
  contactId: string;
  channel: DirectChannel;
  provider: string;
  idempotencyKey: string;
  status: DeliveryReceiptStatus;
  externalMessageId?: string;
  errorMessage?: string;
  errorCode?: string;
  dltTemplateId?: string;
  replyToToken?: string;
  deferUntilUtc?: Date;
  sentAt?: Date;
  creditReservationKey?: string;
  byokBypass: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export type DeliveryReceiptUpdatePatch = Partial<
  Pick<
    StoredDeliveryReceipt,
    'status' | 'errorCode' | 'errorMessage' | 'externalMessageId' | 'sentAt'
  >
>;

export interface MessagingStore {
  findContact(workspaceId: string, contactId: string): Promise<ContactMessagingTarget | null>;
  findActiveWebPushSubscription?(
    workspaceId: string,
    contactId: string
  ): Promise<WebPushSubscriptionTarget | null>;
  getWorkspaceComplianceConfig(workspaceId: string): Promise<WorkspaceComplianceConfig | null>;
  findReceiptByIdempotencyKey(
    workspaceId: string,
    idempotencyKey: string
  ): Promise<StoredDeliveryReceipt | null>;
  createDeliveryReceipt(
    input: Omit<StoredDeliveryReceipt, 'id' | 'createdAt' | 'updatedAt'>
  ): Promise<StoredDeliveryReceipt>;
  updateReceipt(
    workspaceId: string,
    receiptId: string,
    patch: DeliveryReceiptUpdatePatch
  ): Promise<StoredDeliveryReceipt | null>;
}

function isMongoDuplicateKeyError(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      'code' in err &&
      (err as { code?: unknown }).code === 11000
  );
}

type LeanReceipt = DeliveryReceiptDoc & { _id: { toHexString(): string } };

function mapMongoReceipt(doc: LeanReceipt): StoredDeliveryReceipt {
  return {
    id: doc._id.toHexString(),
    workspaceId: doc.workspaceId.toHexString(),
    organizationId: doc.organizationId.toHexString(),
    contactId: doc.contactId,
    channel: doc.channel,
    provider: doc.provider,
    idempotencyKey: doc.idempotencyKey,
    status: doc.status,
    externalMessageId: doc.externalMessageId,
    errorMessage: doc.errorMessage,
    errorCode: doc.errorCode,
    dltTemplateId: doc.dltTemplateId,
    replyToToken: doc.replyToToken,
    deferUntilUtc: doc.deferUntilUtc,
    sentAt: doc.sentAt,
    creditReservationKey: doc.creditReservationKey,
    byokBypass: doc.byokBypass,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export interface MongoMessagingStoreOptions {
  vaultMasterKey?: string;
  rawEnv?: Record<string, string | undefined>;
}

export class MongoMessagingStore implements MessagingStore {
  private readonly vaultMasterKey?: string;
  private readonly rawEnv: Record<string, string | undefined>;

  constructor(options: MongoMessagingStoreOptions = {}) {
    this.vaultMasterKey = options.vaultMasterKey;
    this.rawEnv = options.rawEnv ?? process.env;
  }

  async findContact(workspaceId: string, contactId: string): Promise<ContactMessagingTarget | null> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(contactId)) return null;
    const doc = await ContactModel.findOne({ workspaceId, _id: contactId }).lean();
    if (!doc) return null;
    return {
      id: doc._id.toHexString(),
      email: doc.email,
      phone: doc.phone,
      country: doc.country,
      timezone: doc.timezone,
      smsOptIn: doc.smsOptIn,
      emailOptIn: doc.emailOptIn,
      whatsappOptIn: doc.whatsappOptIn,
      rcsOptIn: doc.rcsOptIn,
      webPushOptIn: doc.webPushOptIn,
      suppressedChannels: [...(doc.suppressedChannels ?? [])],
      caslConsentType: doc.caslConsentType,
      caslConsentedAt: doc.caslConsentedAt,
      isErased: doc.isErased,
    };
  }

  async findActiveWebPushSubscription(
    workspaceId: string,
    contactId: string
  ): Promise<WebPushSubscriptionTarget | null> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(contactId)) return null;
    const doc = await WebPushSubscriptionModel.findOne({
      workspaceId,
      contactId,
      status: 'ACTIVE',
      consentGranted: true,
    })
      .sort({ updatedAt: -1 })
      .lean();
    if (!doc) return null;
    return {
      id: doc._id.toHexString(),
      endpoint: doc.endpoint,
      keys: { p256dh: doc.keys.p256dh, auth: doc.keys.auth },
      expirationTime: doc.expirationTime ?? null,
    };
  }

  async getWorkspaceComplianceConfig(workspaceId: string): Promise<WorkspaceComplianceConfig | null> {
    if (!isValidObjectIdValue(workspaceId)) return null;
    const ws = await WorkspaceModel.findById(workspaceId).lean();
    if (!ws) return null;

    const integrations = await WorkspaceIntegrationModel.find({
      workspaceId,
      status: 'active',
    })
      .select('provider authMode metadata +encryptedSecrets')
      .lean();

    let dltEntityId: string | undefined;
    let a2p10dlcApproved = false;
    let emailDkimVerified = false;
    let physicalAddress: string | undefined;

    const effectiveVaultKey = this.vaultMasterKey ?? this.rawEnv.VAULT_MASTER_KEY;
    const canDecrypt = typeof effectiveVaultKey === 'string' && VAULT_KEY_HEX_REGEX.test(effectiveVaultKey);

    for (const item of integrations) {
      const meta =
        item.metadata instanceof Map
          ? Object.fromEntries(item.metadata.entries())
          : (item.metadata as Record<string, string> | undefined);
      if (meta) {
        if (!dltEntityId && typeof meta.dltEntityId === 'string' && meta.dltEntityId.trim()) {
          dltEntityId = meta.dltEntityId.trim();
        }
        if (meta.a2p10dlcApproved === 'true') {
          a2p10dlcApproved = true;
        }
        if (meta.emailDkimVerified === 'true') {
          emailDkimVerified = true;
        }
        if (!physicalAddress && typeof meta.physicalAddress === 'string' && meta.physicalAddress.trim()) {
          physicalAddress = meta.physicalAddress.trim();
        }
      }

      const isDltProvider = item.provider === 'smsgatewayhub_dlt' || item.provider === 'msg91_dlt';
      const isEmailProvider = item.provider === 'resend_email' || item.provider === 'aws_ses';

      if (canDecrypt && item.encryptedSecrets && ((!dltEntityId && isDltProvider) || (!physicalAddress && isEmailProvider))) {
        try {
          const aad = buildIntegrationVaultAad(
            item.encryptedSecrets.keyVersion,
            workspaceId,
            item.provider
          );
          const secrets = decryptSecrets(item.encryptedSecrets, effectiveVaultKey, aad);
          if (!dltEntityId && isDltProvider && typeof secrets.dltEntityId === 'string' && secrets.dltEntityId.trim()) {
            dltEntityId = secrets.dltEntityId.trim();
          }
          if (!physicalAddress && isEmailProvider && typeof secrets.physicalAddress === 'string' && secrets.physicalAddress.trim()) {
            physicalAddress = secrets.physicalAddress.trim();
          }
        } catch {
          // Ignore malformed/unreadable encrypted blob during metadata scan
        }
      }

      if (!dltEntityId && isDltProvider && item.authMode === 'platform_managed') {
        const envDlt = this.rawEnv.DLT_ENTITY_ID?.trim();
        if (envDlt) {
          dltEntityId = envDlt;
        }
      }
    }

    return {
      country: ws.country,
      dltEntityId,
      a2p10dlcApproved,
      emailDkimVerified,
      physicalAddress,
    };
  }

  async findReceiptByIdempotencyKey(
    workspaceId: string,
    idempotencyKey: string
  ): Promise<StoredDeliveryReceipt | null> {
    if (!isValidObjectIdValue(workspaceId)) return null;
    const doc = await DeliveryReceiptModel.findOne({ workspaceId, idempotencyKey }).lean();
    return doc ? mapMongoReceipt(doc as LeanReceipt) : null;
  }

  async createDeliveryReceipt(
    input: Omit<StoredDeliveryReceipt, 'id' | 'createdAt' | 'updatedAt'>
  ): Promise<StoredDeliveryReceipt> {
    try {
      const created = await DeliveryReceiptModel.create(input);
      return mapMongoReceipt(created.toObject() as LeanReceipt);
    } catch (err) {
      if (isMongoDuplicateKeyError(err)) {
        throw new MessagingError(
          409,
          'Duplicate delivery receipt idempotencyKey',
          'DUPLICATE_IDEMPOTENCY_KEY'
        );
      }
      throw err;
    }
  }

  async updateReceipt(
    workspaceId: string,
    receiptId: string,
    patch: DeliveryReceiptUpdatePatch
  ): Promise<StoredDeliveryReceipt | null> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(receiptId)) return null;
    const updated = await DeliveryReceiptModel.findOneAndUpdate(
      { workspaceId, _id: receiptId },
      { $set: patch },
      { new: true }
    ).lean();
    return updated ? mapMongoReceipt(updated as LeanReceipt) : null;
  }
}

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
