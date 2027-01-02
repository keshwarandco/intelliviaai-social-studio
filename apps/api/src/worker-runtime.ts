import mongoose from 'mongoose';
import type { DirectChannel, PublicationState, TargetCountry } from '@intellivia/shared';
import { createEnvPlatformCredentials } from './config/server-wiring.js';
import { ContactModel } from './models/contact.model.js';
import { DeliveryReceiptModel, type DeliveryReceiptStatus } from './models/delivery-receipt.model.js';
import { OutboxEventModel, type OutboxEventStatus } from './models/outbox-event.model.js';
import { SocialPostModel, type SocialTargetStatus } from './models/social-post.model.js';
import { INTEGRATION_PROVIDERS, type IntegrationProvider } from './models/workspace-integration.model.js';
import { CreditLedgerService } from './modules/billing/credit-ledger.service.js';
import { checkRecipientCompliance, type ComplianceDecision } from './modules/compliance/preflight.service.js';
import { IntegrationError, IntegrationsService } from './modules/integrations/integrations.service.js';
import { MongoMessagingStore } from './modules/messaging/messaging.store.js';
import { isValidObjectIdValue, runWithSystemTenantBypass } from './plugins/tenant-plugin.js';
import {
  createAdsWorkerRuntimeDeps,
  type WorkerAdsRepo,
  type WorkerConversionsRepo,
} from './worker-ads-runtime.js';
import { createPhase3WorkerRuntimeDeps, type WorkerJourneysRepo } from './worker-phase3-runtime.js';
import { createPhase4WorkerRuntimeDeps, type WorkerMailboxRepo } from './worker-phase4-runtime.js';

export * from './worker-phase3-runtime.js';
export * from './worker-phase4-runtime.js';

export interface WorkerOutboxRecord {
  id: string;
  workspaceId: string;
  organizationId?: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  status: OutboxEventStatus;
  attempts: number;
  lastError?: string;
  nextAttemptAt?: Date;
  dispatchedAt?: Date;
}

export interface WorkerOutboxStore {
  findDuePending(now: Date, limit: number): Promise<WorkerOutboxRecord[]>;
  markDispatched(id: string, workspaceId: string, dispatchedAt: Date): Promise<void>;
  markRetryOrFailed(id: string, workspaceId: string, update: { attempts: number; status: 'pending' | 'failed'; lastError: string; nextAttemptAt?: Date }): Promise<void>;
  markFailed(id: string, workspaceId: string, errorMessage: string, maxAttempts?: number): Promise<void>;
}

export interface WorkerSocialDispatchOutcome {
  postId: string;
  workspaceId: string;
  leaseToken: string;
  nextState: Extract<PublicationState, 'PUBLISHED' | 'PARTIAL' | 'DELIVERY_UNKNOWN' | 'FAILED'>;
  reconciliationRequired: boolean;
  targetResults: Array<{ provider: string; integrationId: string; status: 'PUBLISHED' | 'FAILED' | 'DELIVERY_UNKNOWN'; externalPostId?: string; error?: string }>;
}

export interface WorkerSocialPublishRepo {
  getPostSnapshot(workspaceId: string, postId: string): Promise<{
    state?: PublicationState;
    reconciliationRequired?: boolean;
    targets?: Array<{ provider: string; integrationId: string; status: SocialTargetStatus; externalPostId?: string; reconciliationRequired?: boolean }>;
  } | null>;
  markDispatching(workspaceId: string, postId: string, leaseToken: string): Promise<void>;
  saveOutcome(workspaceId: string, postId: string, outcome: WorkerSocialDispatchOutcome): Promise<void>;
  resolveTargetCredentials(workspaceId: string, integrationId: string, provider: string): Promise<Record<string, string> | null>;
}

export interface WorkerDirectMessageJob {
  receiptId?: string;
  workspaceId: string;
  organizationId: string;
  channel: DirectChannel;
  provider?: string;
  contactId: string;
  country?: TargetCountry;
  to?: string;
  subject?: string;
  dltTemplateId?: string;
  dltEntityId?: string;
}

export interface WorkerDeliveryReceiptRecord {
  receiptId?: string;
  workspaceId: string;
  organizationId: string;
  contactId: string;
  channel: DirectChannel;
  provider: string;
  idempotencyKey: string;
  status: DeliveryReceiptStatus;
  externalMessageId?: string;
  errorCode?: string;
  errorMessage?: string;
  dltTemplateId?: string;
  replyToToken?: string;
  deferUntilUtc?: Date;
  sentAt?: Date;
}

export interface CreateMongoWorkerRuntimeDepsOptions {
  mongodbUri: string;
  vaultMasterKey: string;
  rawEnv?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}

export interface MongoWorkerRuntimeDeps {
  outboxStore: WorkerOutboxStore;
  socialRepo: WorkerSocialPublishRepo;
  adsRepo: WorkerAdsRepo;
  conversionsRepo: WorkerConversionsRepo;
  journeysRepo: WorkerJourneysRepo;
  mailboxRepo: WorkerMailboxRepo;
  resolveMessagingCredentials: (workspaceId: string, provider: string) => Promise<Record<string, string> | null>;
  messagingPreflight: (job: WorkerDirectMessageJob) => Promise<ComplianceDecision>;
  creditLedger: CreditLedgerService;
  saveDeliveryReceipt: (receipt: WorkerDeliveryReceiptRecord) => Promise<void>;
  updateWebPushStatus: (update: { workspaceId: string; endpoint: string; status: 'ACTIVE' | 'EXPIRED'; lastPushedAt?: Date; lastError?: string | null }) => Promise<void>;
  disconnect: () => Promise<void>;
}

const DEFAULT_LEASE_TTL_MS = 120_000;
const BASE_OUTBOX_BACKOFF_MS = 1_000;
const MAX_OUTBOX_BACKOFF_MS = 300_000;

function mapSocialTargetProvider(provider: string): IntegrationProvider | null {
  if (provider === 'meta_fb' || provider === 'meta_ig' || provider === 'meta_threads') return 'meta';
  return (INTEGRATION_PROVIDERS as readonly string[]).includes(provider) ? (provider as IntegrationProvider) : null;
}

function createMongoOutboxStore(): WorkerOutboxStore {
  const store: WorkerOutboxStore = {
    async findDuePending(now, limit) {
      return runWithSystemTenantBypass('worker:outbox-poll', async () => {
        const docs = await OutboxEventModel.find({
          status: 'pending',
          $or: [{ nextAttemptAt: { $lte: now } }, { nextAttemptAt: { $exists: false } }, { nextAttemptAt: null }],
        })
          .sort({ nextAttemptAt: 1, createdAt: 1 })
          .limit(limit)
          .lean();
        return docs.map((doc) => ({
          id: doc._id.toHexString(),
          workspaceId: doc.workspaceId.toHexString(),
          ...(doc.organizationId ? { organizationId: doc.organizationId.toHexString() } : {}),
          eventType: doc.eventType,
          aggregateType: doc.aggregateType,
          aggregateId: doc.aggregateId,
          idempotencyKey: doc.idempotencyKey,
          payload: (doc.payload ?? {}) as Record<string, unknown>,
          status: doc.status,
          attempts: doc.attempts,
          lastError: doc.lastError,
          nextAttemptAt: doc.nextAttemptAt,
          dispatchedAt: doc.dispatchedAt,
        }));
      });
    },
    async markDispatched(id, workspaceId, dispatchedAt) {
      if (!isValidObjectIdValue(id) || !isValidObjectIdValue(workspaceId)) return;
      await OutboxEventModel.updateOne(
        { _id: id, workspaceId },
        { $set: { status: 'dispatched', dispatchedAt }, $unset: { lastError: 1 } }
      );
    },
    async markRetryOrFailed(id, workspaceId, update) {
      if (!isValidObjectIdValue(id) || !isValidObjectIdValue(workspaceId)) return;
      const set = { attempts: update.attempts, status: update.status, lastError: update.lastError.slice(0, 2000), ...(update.nextAttemptAt && { nextAttemptAt: update.nextAttemptAt }) };
      await OutboxEventModel.updateOne({ _id: id, workspaceId }, { $set: set, ...(update.nextAttemptAt ? {} : { $unset: { nextAttemptAt: 1 } }) });
    },
    async markFailed(id, workspaceId, errorMessage, maxAttempts = 5) {
      if (!isValidObjectIdValue(id) || !isValidObjectIdValue(workspaceId)) return;
      const existing = await OutboxEventModel.findOne({ _id: id, workspaceId }).select('attempts').lean();
      if (!existing) return;
      const nextAttempts = existing.attempts + 1;
      const terminal = nextAttempts >= maxAttempts;
      const backoffMs = Math.min(MAX_OUTBOX_BACKOFF_MS, BASE_OUTBOX_BACKOFF_MS * 2 ** (nextAttempts - 1));
      await store.markRetryOrFailed(id, workspaceId, {
        attempts: nextAttempts,
        status: terminal ? 'failed' : 'pending',
        lastError: errorMessage,
        ...(terminal ? {} : { nextAttemptAt: new Date(Date.now() + backoffMs) }),
      });
    },
  };
  return store;
}

/**
 * Connects Mongoose and wires workspace-scoped MongoDB stores, AES-256-GCM vault
 * credential resolvers, compliance preflight, credit ledger, and receipt persistence.
 */
export async function createMongoWorkerRuntimeDeps(
  options: CreateMongoWorkerRuntimeDepsOptions
): Promise<MongoWorkerRuntimeDeps> {
  const rawEnv = options.rawEnv ?? process.env;
  await mongoose.connect(options.mongodbUri);

  const integrationsService = new IntegrationsService({
    vaultMasterKey: options.vaultMasterKey,
    getPlatformCredentials: createEnvPlatformCredentials(rawEnv),
  });
  const messagingStore = new MongoMessagingStore({ vaultMasterKey: options.vaultMasterKey, rawEnv });
  const creditLedger = new CreditLedgerService();

  const resolveProviderSafe = async (workspaceId: string, provider: IntegrationProvider) => {
    try {
      return (await integrationsService.resolveProviderCredentials(workspaceId, provider)).secrets;
    } catch (err) {
      if (err instanceof IntegrationError && err.statusCode === 404) return null;
      throw err;
    }
  };

  const socialRepo: WorkerSocialPublishRepo = {
    async getPostSnapshot(workspaceId, postId) {
      if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(postId)) return null;
      const doc = await SocialPostModel.findOne({ workspaceId, _id: postId }).lean();
      if (!doc) return null;
      return {
        state: doc.state,
        reconciliationRequired: doc.reconciliationRequired,
        targets: (doc.targets ?? []).map((t) => ({
          provider: t.provider,
          integrationId: t.integrationId,
          status: t.status,
          ...(t.externalPostId !== undefined ? { externalPostId: t.externalPostId } : {}),
          reconciliationRequired: t.status === 'DELIVERY_UNKNOWN',
        })),
      };
    },
    async markDispatching(workspaceId, postId, leaseToken) {
      if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(postId)) return;
      await SocialPostModel.updateOne(
        { workspaceId, _id: postId },
        { $set: { state: 'DISPATCHING', leaseToken, leaseExpiresAt: new Date(Date.now() + DEFAULT_LEASE_TTL_MS) } }
      );
    },
    async saveOutcome(workspaceId, postId, outcome) {
      if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(postId)) return;
      const existing = await SocialPostModel.findOne({ workspaceId, _id: postId }).select('targets').lean();
      const resultMap = new Map(outcome.targetResults.map((r) => [`${r.provider}:${r.integrationId}`, r]));
      const mergedTargets = existing?.targets?.map((t) => {
        const matched = resultMap.get(`${t.provider}:${t.integrationId}`);
        return matched
          ? {
              provider: t.provider,
              integrationId: t.integrationId,
              status: matched.status,
              ...(matched.externalPostId !== undefined ? { externalPostId: matched.externalPostId } : {}),
              ...(matched.error !== undefined ? { error: matched.error } : {}),
            }
          : t;
      }) ?? outcome.targetResults;
      const firstError = outcome.targetResults.find((r) => r.error)?.error;
      await SocialPostModel.updateOne(
        { workspaceId, _id: postId },
        {
          $set: { state: outcome.nextState, reconciliationRequired: outcome.reconciliationRequired, targets: mergedTargets, ...(outcome.nextState === 'PUBLISHED' && { publishedAt: new Date() }), ...(firstError && { lastError: firstError.slice(0, 2000) }) },
          $unset: { leaseToken: 1, leaseExpiresAt: 1, ...(!firstError && { lastError: 1 }) },
        }
      );
    },
    async resolveTargetCredentials(workspaceId, integrationId, provider) {
      if (!isValidObjectIdValue(workspaceId)) return null;
      if (isValidObjectIdValue(integrationId)) {
        try {
          return (await integrationsService.resolveCredentialsByIntegrationId(workspaceId, integrationId)).secrets;
        } catch (err) {
          if (err instanceof IntegrationError && err.statusCode !== 404) throw err;
        }
      }
      const mapped = mapSocialTargetProvider(provider);
      return mapped ? resolveProviderSafe(workspaceId, mapped) : null;
    },
  };

  const resolveMessagingCredentials = async (workspaceId: string, provider: string) => {
    if (!isValidObjectIdValue(workspaceId) || !(INTEGRATION_PROVIDERS as readonly string[]).includes(provider)) {
      return null;
    }
    return resolveProviderSafe(workspaceId, provider as IntegrationProvider);
  };

  const messagingPreflight = async (job: WorkerDirectMessageJob): Promise<ComplianceDecision> => {
    if (!job.to?.trim()) {
      return { allowed: false, code: 'MISSING_RECIPIENT_ADDRESS', reason: `Recipient address is required for ${job.channel} dispatch` };
    }
    if (job.channel === 'email' && !job.subject?.trim()) {
      return { allowed: false, code: 'MISSING_EMAIL_SUBJECT', reason: 'Email subject is required for email dispatch' };
    }
    if (!isValidObjectIdValue(job.workspaceId) || !isValidObjectIdValue(job.contactId)) {
      return { allowed: false, code: 'INVALID_ID', reason: 'Invalid workspaceId or contactId' };
    }
    const [contact, wsConfig] = await Promise.all([
      ContactModel.findOne({ workspaceId: job.workspaceId, _id: job.contactId }).lean(),
      messagingStore.getWorkspaceComplianceConfig(job.workspaceId),
    ]);
    if (!contact) return { allowed: false, code: 'CONTACT_NOT_FOUND', reason: 'Contact not found' };
    if (!wsConfig) return { allowed: false, code: 'WORKSPACE_NOT_FOUND', reason: 'Workspace not found' };

    let effectiveWs = wsConfig;
    if (job.channel === 'sms' && !effectiveWs.dltEntityId?.trim()) {
      const dltProvider = job.provider === 'msg91_dlt' ? 'msg91_dlt' : 'smsgatewayhub_dlt';
      const dltSecrets = job.dltEntityId?.trim()
        ? { dltEntityId: job.dltEntityId.trim() }
        : await resolveMessagingCredentials(job.workspaceId, dltProvider).catch(() => null);
      if (dltSecrets?.dltEntityId?.trim()) effectiveWs = { ...effectiveWs, dltEntityId: dltSecrets.dltEntityId.trim() };
    }
    return checkRecipientCompliance({
      workspace: effectiveWs,
      contact,
      channel: job.channel,
      nowUtc: new Date(),
      dltTemplateId: job.dltTemplateId,
    });
  };

  const saveDeliveryReceipt = async (receipt: WorkerDeliveryReceiptRecord): Promise<void> => {
    if (!isValidObjectIdValue(receipt.workspaceId)) return;
    const setFields: Record<string, unknown> = { provider: receipt.provider, status: receipt.status };
    for (const k of ['externalMessageId', 'errorCode', 'dltTemplateId', 'replyToToken', 'deferUntilUtc', 'sentAt'] as const) {
      if (receipt[k] !== undefined) setFields[k] = receipt[k];
    }
    if (receipt.errorMessage !== undefined) setFields.errorMessage = receipt.errorMessage.slice(0, 2000);
    const updatePayload = {
      $set: setFields,
      ...(receipt.status === 'SENT' ? { $unset: { errorCode: 1, errorMessage: 1, deferUntilUtc: 1 } } : {}),
    };
    if (isValidObjectIdValue(receipt.receiptId)) {
      const updated = await DeliveryReceiptModel.findOneAndUpdate(
        { _id: receipt.receiptId, workspaceId: receipt.workspaceId },
        updatePayload,
        { upsert: false, new: true }
      );
      if (updated) return;
    }
    if (!receipt.idempotencyKey.trim()) return;
    const canUpsert = isValidObjectIdValue(receipt.organizationId);
    await DeliveryReceiptModel.findOneAndUpdate(
      { workspaceId: receipt.workspaceId, idempotencyKey: receipt.idempotencyKey },
      {
        ...updatePayload,
        ...(canUpsert && {
          $setOnInsert: {
            workspaceId: receipt.workspaceId,
            organizationId: receipt.organizationId,
            contactId: receipt.contactId,
            channel: receipt.channel,
            idempotencyKey: receipt.idempotencyKey,
            byokBypass: false,
          },
        }),
      },
      { upsert: canUpsert, new: true }
    );
  };

  const { adsRepo, conversionsRepo } = createAdsWorkerRuntimeDeps({ integrationsService, rawEnv });
  const { journeysRepo, updateWebPushStatus } = createPhase3WorkerRuntimeDeps({ integrationsService, messagingStore, creditLedger, fetchImpl: options.fetchImpl });
  const { mailboxRepo } = createPhase4WorkerRuntimeDeps({ vaultMasterKey: options.vaultMasterKey, rawEnv, fetchImpl: options.fetchImpl });

  return {
    outboxStore: createMongoOutboxStore(),
    socialRepo,
    adsRepo,
    conversionsRepo,
    journeysRepo,
    mailboxRepo,
    resolveMessagingCredentials,
    messagingPreflight,
    creditLedger,
    saveDeliveryReceipt,
    updateWebPushStatus,
    disconnect: () => mongoose.disconnect().then(() => undefined),
  };
}
