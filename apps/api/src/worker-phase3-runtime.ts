import { ZodError } from 'zod';
import type { DirectChannel, JourneyEdgeInput, JourneyExitGoal, JourneyNodeInput, JourneyStatus } from '@intellivia/shared';
import { ContactModel } from './models/contact.model.js';
import { JourneyEnrollmentModel, type JourneyEnrollmentStatus } from './models/journey-enrollment.model.js';
import { JourneyModel } from './models/journey.model.js';
import { LegacyNotificationModel } from './models/legacy-records.model.js';
import { enqueueOutboxEvent } from './models/outbox-event.model.js';
import { WebPushSubscriptionModel } from './models/web-push-subscription.model.js';
import { CreditLedgerError, type CreditLedgerService } from './modules/billing/credit-ledger.service.js';
import { checkRecipientCompliance, type ComplianceDecision } from './modules/compliance/preflight.service.js';
import { IntegrationError, type IntegrationsService } from './modules/integrations/integrations.service.js';
import {
  assertSafePublicUrlWithDns,
  sanitizeWebhookHeaders,
  type DnsLookupFn,
  type JourneyEvaluationContact,
} from './modules/journeys/journeys.evaluator.js';
import { MessagingService, resolveMessagingProvider } from './modules/messaging/messaging.service.js';
import { MessagingError, type MessagingStore } from './modules/messaging/messaging.store.js';
import { isValidObjectIdValue } from './plugins/tenant-plugin.js';

export * from './modules/journeys/journeys.evaluator.js';

export interface WorkerJourneyRecord {
  id: string;
  workspaceId: string;
  status: JourneyStatus;
  nodes: JourneyNodeInput[];
  edges: JourneyEdgeInput[];
  exitGoals: JourneyExitGoal[];
}

export interface WorkerJourneyEnrollmentRecord {
  id: string;
  workspaceId: string;
  organizationId: string;
  journeyId: string;
  contactId: string;
  status: JourneyEnrollmentStatus;
  currentNodeId?: string;
  stepsExecuted: number;
  visitedNodeIds: string[];
  context: Record<string, unknown>;
}

export interface WorkerJourneysRepo {
  loadJourney: (workspaceId: string, journeyId: string) => Promise<WorkerJourneyRecord | null>;
  loadEnrollment: (
    workspaceId: string,
    enrollmentId: string
  ) => Promise<WorkerJourneyEnrollmentRecord | null>;
  loadContact: (workspaceId: string, contactId: string) => Promise<JourneyEvaluationContact | null>;
  checkCompliance: (input: {
    workspaceId: string;
    contact: JourneyEvaluationContact;
    channel: DirectChannel;
    dltTemplateId?: string;
    nowUtc: Date;
  }) => Promise<ComplianceDecision>;
  sendMessage: (input: {
    workspaceId: string;
    organizationId: string;
    contact: JourneyEvaluationContact;
    channel: DirectChannel;
    config: Record<string, unknown>;
    nodeId: string;
    idempotencyKey: string;
  }) => Promise<{
    status: 'QUEUED' | 'SENT' | 'DEFERRED' | 'FAILED';
    deferUntilUtc?: Date;
    errorCode?: string;
    errorMessage?: string;
    retryable?: boolean;
  }>;
  callWebhook: (input: {
    url: string;
    method: 'POST' | 'PUT';
    headers?: Record<string, string>;
    body: Record<string, unknown>;
    timeoutMs: number;
  }) => Promise<void>;
  createTask: (input: {
    workspaceId: string;
    organizationId: string;
    contactId: string;
    nodeId: string;
    config: Record<string, unknown>;
  }) => Promise<void>;
  saveEnrollmentState: (
    workspaceId: string,
    enrollmentId: string,
    update: {
      status: JourneyEnrollmentStatus;
      currentNodeId?: string | null;
      nextRunAt?: Date | null;
      stepsExecuted: number;
      visitedNodeIds: string[];
      context: Record<string, unknown>;
      exitGoal?: JourneyExitGoal;
      exitReason?: string;
      lastError?: string | null;
      completedAt?: Date;
      exitedAt?: Date;
    }
  ) => Promise<void>;
  scheduleNextStep: (input: {
    workspaceId: string;
    organizationId: string;
    journeyId: string;
    enrollmentId: string;
    contactId: string;
    nodeId: string;
    nextAttemptAt: Date;
    idempotencyKey: string;
  }) => Promise<void>;
}

/**
 * Builds workspace-scoped MongoDB repositories and real MessagingService / Webhook / Task
 * executors for Phase 3 Journey Step BullMQ workers.
 */
export function createPhase3WorkerRuntimeDeps(options: {
  integrationsService: IntegrationsService;
  messagingStore: MessagingStore;
  creditLedger: CreditLedgerService;
  fetchImpl?: typeof fetch;
  dnsLookup?: DnsLookupFn;
}): {
  journeysRepo: WorkerJourneysRepo;
  updateWebPushStatus: (update: {
    workspaceId: string;
    endpoint: string;
    status: 'ACTIVE' | 'EXPIRED';
    lastPushedAt?: Date;
    lastError?: string | null;
  }) => Promise<void>;
} {
  const fetchImpl = options.fetchImpl ?? fetch;
  const messagingService = new MessagingService({
    store: options.messagingStore,
    creditLedger: options.creditLedger,
    integrationsService: options.integrationsService,
  });

  const journeysRepo: WorkerJourneysRepo = {
    async loadJourney(workspaceId, journeyId) {
      if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(journeyId)) return null;
      const doc = await JourneyModel.findOne({ _id: journeyId, workspaceId }).lean();
      if (!doc) return null;
      return {
        id: doc._id.toHexString(),
        workspaceId: doc.workspaceId.toHexString(),
        status: doc.status,
        nodes: (doc.nodes ?? []).map((n) => ({
          id: n.id,
          type: n.type,
          ...(n.label !== undefined ? { label: n.label } : {}),
          config: (n.config ?? {}) as Record<string, unknown>,
        })),
        edges: (doc.edges ?? []).map((e) => ({
          ...(e.id !== undefined ? { id: e.id } : {}),
          source: e.source,
          target: e.target,
          ...(e.conditionBranch !== undefined ? { conditionBranch: e.conditionBranch } : {}),
        })),
        exitGoals: [...(doc.exitGoals ?? [])],
      };
    },
    async loadEnrollment(workspaceId, enrollmentId) {
      if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(enrollmentId)) return null;
      const doc = await JourneyEnrollmentModel.findOne({ _id: enrollmentId, workspaceId }).lean();
      if (!doc) return null;
      return {
        id: doc._id.toHexString(),
        workspaceId: doc.workspaceId.toHexString(),
        organizationId: doc.organizationId.toHexString(),
        journeyId: doc.journeyId.toHexString(),
        contactId: doc.contactId,
        status: doc.status,
        ...(doc.currentNodeId !== undefined ? { currentNodeId: doc.currentNodeId } : {}),
        stepsExecuted: doc.stepsExecuted ?? 0,
        visitedNodeIds: [...(doc.visitedNodeIds ?? [])],
        context: (doc.context ?? {}) as Record<string, unknown>,
      };
    },
    async loadContact(workspaceId, contactId) {
      if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(contactId)) return null;
      const doc = await ContactModel.findOne({ _id: contactId, workspaceId }).lean();
      if (!doc) return null;
      return {
        id: doc._id.toHexString(),
        country: doc.country,
        timezone: doc.timezone,
        email: doc.email,
        phone: doc.phone,
        tags: doc.tags ?? [],
        smsOptIn: doc.smsOptIn,
        emailOptIn: doc.emailOptIn,
        whatsappOptIn: doc.whatsappOptIn,
        rcsOptIn: doc.rcsOptIn,
        webPushOptIn: doc.webPushOptIn,
        suppressedChannels: doc.suppressedChannels ?? [],
        caslConsentType: doc.caslConsentType,
        caslConsentedAt: doc.caslConsentedAt,
        isErased: doc.isErased,
      };
    },
    async checkCompliance({ workspaceId, contact, channel, dltTemplateId, nowUtc }) {
      const wsConfig = await options.messagingStore.getWorkspaceComplianceConfig(workspaceId);
      if (!wsConfig) return { allowed: false, code: 'WORKSPACE_NOT_FOUND', reason: 'Workspace not found' };
      let effectiveWs = wsConfig;
      const provider = resolveMessagingProvider(channel, contact.country);
      const isDlt = provider === 'smsgatewayhub_dlt' || provider === 'msg91_dlt';
      const needsDlt = isDlt && !wsConfig.dltEntityId?.trim();
      const needsAddress = channel === 'email' && !wsConfig.physicalAddress?.trim();
      if (needsDlt || needsAddress) {
        const creds = await options.integrationsService.resolveProviderCredentials(workspaceId, provider).catch(() => null);
        if (creds) {
          effectiveWs = {
            ...wsConfig,
            ...(needsDlt && creds.secrets.dltEntityId?.trim() ? { dltEntityId: creds.secrets.dltEntityId.trim() } : {}),
            ...(needsAddress && creds.secrets.physicalAddress?.trim() ? { physicalAddress: creds.secrets.physicalAddress.trim() } : {}),
          };
        }
      }
      return checkRecipientCompliance({ workspace: effectiveWs, contact, channel, nowUtc, dltTemplateId });
    },
    async sendMessage({ workspaceId, organizationId, contact, channel, config, idempotencyKey }) {
      const body = typeof config.body === 'string' && config.body.trim() ? config.body : '';
      if (!body) {
        return { status: 'FAILED', errorCode: 'MISSING_MESSAGE_BODY', errorMessage: 'Journey send_message node requires a non-empty body', retryable: false };
      }
      let result;
      try {
        result = await messagingService.sendDirectMessage({
          workspaceId,
          organizationId,
          rawInput: {
            contactId: contact.id,
            channel,
            ...(typeof config.provider === 'string' ? { provider: config.provider } : {}),
            ...(typeof config.subject === 'string' ? { subject: config.subject } : {}),
            body,
            ...(typeof config.templateName === 'string' ? { templateName: config.templateName } : {}),
            ...(typeof config.dltTemplateId === 'string' ? { dltTemplateId: config.dltTemplateId } : {}),
            idempotencyKey,
          },
        });
      } catch (err) {
        if (err instanceof MessagingError || err instanceof CreditLedgerError || err instanceof IntegrationError) {
          return {
            status: 'FAILED',
            errorCode: 'code' in err && typeof err.code === 'string' ? err.code : 'MESSAGING_ERROR',
            errorMessage: err.message,
            retryable: err.statusCode >= 500,
          };
        }
        if (err instanceof ZodError) {
          return { status: 'FAILED', errorCode: 'VALIDATION_ERROR', errorMessage: err.message, retryable: false };
        }
        throw err;
      }
      if (result.receipt.status === 'DEFERRED') {
        return { status: 'DEFERRED', deferUntilUtc: result.decision.deferUntilUtc, errorCode: result.decision.code, errorMessage: result.decision.reason };
      }
      if (result.receipt.status === 'FAILED') {
        return { status: 'FAILED', errorCode: result.receipt.errorCode, errorMessage: result.receipt.errorMessage, retryable: false };
      }
      return { status: result.receipt.status === 'SENT' ? 'SENT' : 'QUEUED' };
    },
    async callWebhook({ url, method, headers, body, timeoutMs }) {
      const parsed = await assertSafePublicUrlWithDns(url, options.dnsLookup);
      const safeHeaders = sanitizeWebhookHeaders(headers);
      const res = await fetchImpl(parsed.toString(), {
        method,
        headers: { ...safeHeaders, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        throw new Error(`Journey webhook HTTP ${res.status}`);
      }
    },
    async createTask({ workspaceId, organizationId, contactId, nodeId, config }) {
      if (!isValidObjectIdValue(workspaceId)) {
        throw new Error('Invalid workspaceId for journey task');
      }
      const title =
        typeof config.title === 'string' && config.title.trim()
          ? config.title.trim()
          : 'Journey Follow-up Task';
      const message =
        typeof config.description === 'string' ? config.description.trim() : `Step ${nodeId}`;
      await LegacyNotificationModel.create({
        workspaceId,
        ...(isValidObjectIdValue(organizationId) ? { organizationId } : {}),
        id: `journey-task:${contactId}:${nodeId}:${Date.now()}`,
        title,
        message,
        type: 'journey_task',
        read: false,
        leadId: contactId,
      });
    },
    async saveEnrollmentState(workspaceId, enrollmentId, update) {
      if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(enrollmentId)) return;
      const set: Record<string, unknown> = {
        status: update.status,
        stepsExecuted: update.stepsExecuted,
        visitedNodeIds: update.visitedNodeIds,
        context: update.context,
      };
      const unset: Record<string, 1> = {};
      if (update.currentNodeId === null) unset.currentNodeId = 1;
      else if (update.currentNodeId !== undefined) set.currentNodeId = update.currentNodeId;
      if (update.nextRunAt === null) unset.nextRunAt = 1;
      else if (update.nextRunAt !== undefined) set.nextRunAt = update.nextRunAt;
      if (update.lastError === null) unset.lastError = 1;
      else if (update.lastError !== undefined) set.lastError = update.lastError.slice(0, 2000);
      for (const k of ['exitGoal', 'exitReason', 'completedAt', 'exitedAt'] as const) {
        if (update[k] !== undefined) set[k] = update[k];
      }
      await JourneyEnrollmentModel.updateOne(
        { _id: enrollmentId, workspaceId },
        { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) }
      );
    },
    async scheduleNextStep(input) {
      await enqueueOutboxEvent({
        workspaceId: input.workspaceId,
        organizationId: input.organizationId,
        eventType: 'journey.step.due',
        aggregateType: 'JourneyEnrollment',
        aggregateId: input.enrollmentId,
        idempotencyKey: input.idempotencyKey,
        nextAttemptAt: input.nextAttemptAt,
        payload: {
          workspaceId: input.workspaceId,
          organizationId: input.organizationId,
          journeyId: input.journeyId,
          enrollmentId: input.enrollmentId,
          contactId: input.contactId,
          nodeId: input.nodeId,
        },
      });
    },
  };

  const updateWebPushStatus = async (input: {
    workspaceId: string;
    endpoint: string;
    status: 'ACTIVE' | 'EXPIRED';
    lastPushedAt?: Date;
    lastError?: string | null;
  }): Promise<void> => {
    if (!isValidObjectIdValue(input.workspaceId) || !input.endpoint.trim()) return;
    const set: Record<string, unknown> = { status: input.status };
    const unset: Record<string, 1> = {};
    if (input.lastPushedAt) set.lastPushedAt = input.lastPushedAt;
    if (input.lastError === null) unset.lastError = 1;
    else if (input.lastError !== undefined) set.lastError = input.lastError.slice(0, 1000);
    await WebPushSubscriptionModel.updateOne(
      { workspaceId: input.workspaceId, endpoint: input.endpoint.trim() },
      { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) }
    );
  };

  return { journeysRepo, updateWebPushStatus };
}
