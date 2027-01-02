import { randomUUID } from 'node:crypto';
import { Worker, type ConnectionOptions, type Job } from 'bullmq';
import type { DirectChannel, TargetCountry } from '@intellivia/shared';

export const OMNICHANNEL_DISPATCH_QUEUE = 'omnichannel-dispatch';

export type DeliveryReceiptStatus = 'QUEUED' | 'DEFERRED' | 'SENT' | 'FAILED';

export interface DirectMessageJobData {
  receiptId?: string;
  workspaceId: string;
  organizationId: string;
  channel: DirectChannel;
  provider?: string;
  contactId: string;
  country?: TargetCountry;
  to?: string;
  from?: string;
  senderHeader?: string;
  subject?: string;
  body?: string;
  templateName?: string;
  dltTemplateId?: string;
  dltEntityId?: string;
  replyToToken?: string;
  idempotencyKey?: string;
  creditReservationKey?: string;
  credentials?: Record<string, string>;
  webPushSubscription?: {
    endpoint: string;
    keys: {
      p256dh: string;
      auth: string;
    };
  };
}

export interface ComplianceDecisionLike {
  allowed: boolean;
  code?: string;
  reason?: string;
  deferUntilUtc?: Date;
}

export interface DeliveryReceiptRecord {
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

export interface DirectMessageSendResult {
  externalMessageId: string;
  provider?: string;
}

export type PreflightFn = (
  job: DirectMessageJobData
) => ComplianceDecisionLike | Promise<ComplianceDecisionLike>;

export type DirectMessageSenderFn = (
  job: DirectMessageJobData
) => Promise<DirectMessageSendResult>;

export interface CreditLedgerLike {
  refundReservation(
    idempotencyKey: string,
    reason: string,
    organizationId?: string
  ): Promise<void>;
  settleReservation?(idempotencyKey: string, organizationId?: string): Promise<void>;
}

export interface WebPushStatusUpdate {
  workspaceId: string;
  endpoint: string;
  status: 'ACTIVE' | 'EXPIRED';
  lastPushedAt?: Date;
  lastError?: string | null;
}

export interface DirectMessageDepsObject {
  preflight: PreflightFn;
  send: DirectMessageSenderFn;
  refundCredit?: (
    reservationKey: string,
    reason: string,
    organizationId?: string
  ) => Promise<void>;
  settleCredit?: (reservationKey: string, organizationId?: string) => Promise<void>;
  saveReceipt?: (receipt: DeliveryReceiptRecord) => Promise<void>;
  updateWebPushStatus?: (update: WebPushStatusUpdate) => Promise<void>;
}

function defaultProviderForChannel(channel: DirectChannel): string {
  switch (channel) {
    case 'whatsapp':
      return 'meta_whatsapp_cloud';
    case 'email':
      return 'resend_email';
    case 'sms':
      return 'twilio_sms';
    case 'rcs':
      return 'gupshup_rcs';
    case 'web_push':
      return 'web_push';
  }
}

interface NormalizedDeps {
  preflight: PreflightFn;
  send: DirectMessageSenderFn;
  refundCredit?: (reservationKey: string, reason: string, organizationId?: string) => Promise<void>;
  settleCredit?: (reservationKey: string, organizationId?: string) => Promise<void>;
  saveReceipt?: (receipt: DeliveryReceiptRecord) => Promise<void>;
  updateWebPushStatus?: (update: WebPushStatusUpdate) => Promise<void>;
}

function normalizeDirectMessageArgs(
  arg1: DirectMessageDepsObject | PreflightFn,
  arg2?: CreditLedgerLike,
  arg3?: DirectMessageSenderFn,
  arg4?: (receipt: DeliveryReceiptRecord) => Promise<void>
): NormalizedDeps {
  if (typeof arg1 === 'function') {
    if (!arg2 || typeof arg3 !== 'function') {
      throw new Error(
        'executeDirectMessageJob(jobData, preflight, creditLedger, sender) requires preflight, creditLedger, and sender'
      );
    }
    return {
      preflight: arg1,
      refundCredit: (key, reason, orgId) => arg2.refundReservation(key, reason, orgId),
      settleCredit: arg2.settleReservation
        ? (key, orgId) => arg2.settleReservation!(key, orgId)
        : undefined,
      send: arg3,
      saveReceipt: arg4,
    };
  }
  return arg1;
}

/**
 * Dispatches a direct message after re-checking compliance preflight, recording a truthful
 * DeliveryReceipt (SENT | DEFERRED | FAILED) and refunding reserved credits on block or failure.
 */
export async function executeDirectMessageJob(
  jobData: DirectMessageJobData,
  deps: DirectMessageDepsObject
): Promise<DeliveryReceiptRecord>;
export async function executeDirectMessageJob(
  jobData: DirectMessageJobData,
  preflight: PreflightFn,
  creditLedger: CreditLedgerLike,
  sender: DirectMessageSenderFn,
  saveReceipt?: (receipt: DeliveryReceiptRecord) => Promise<void>
): Promise<DeliveryReceiptRecord>;
export async function executeDirectMessageJob(
  jobData: DirectMessageJobData,
  depsOrPreflight: DirectMessageDepsObject | PreflightFn,
  creditLedger?: CreditLedgerLike,
  sender?: DirectMessageSenderFn,
  saveReceiptArg?: (receipt: DeliveryReceiptRecord) => Promise<void>
): Promise<DeliveryReceiptRecord> {
  const deps = normalizeDirectMessageArgs(
    depsOrPreflight,
    creditLedger,
    sender,
    saveReceiptArg
  );

  const idempotencyKey =
    jobData.idempotencyKey?.trim() ||
    `msg:${jobData.workspaceId}:${jobData.contactId}:${jobData.channel}:${randomUUID().slice(0, 8)}`;
  const reservationKey = jobData.creditReservationKey?.trim() || idempotencyKey;
  const provider = jobData.provider?.trim() || defaultProviderForChannel(jobData.channel);

  let refunded = false;
  const refundOnce = async (reason: string): Promise<void> => {
    if (refunded || !deps.refundCredit) return;
    refunded = true;
    await deps.refundCredit(reservationKey, reason, jobData.organizationId);
  };

  const baseReceipt = {
    ...(jobData.receiptId ? { receiptId: jobData.receiptId } : {}),
    workspaceId: jobData.workspaceId,
    organizationId: jobData.organizationId,
    contactId: jobData.contactId,
    channel: jobData.channel,
    provider,
    idempotencyKey,
    ...(jobData.dltTemplateId ? { dltTemplateId: jobData.dltTemplateId } : {}),
    ...(jobData.replyToToken ? { replyToToken: jobData.replyToToken } : {}),
  };

  const decision = await deps.preflight(jobData);
  if (!decision.allowed) {
    const status: DeliveryReceiptStatus =
      decision.code === 'QUIET_HOURS_DEFERRED' ? 'DEFERRED' : 'FAILED';
    const reason = decision.reason ?? decision.code ?? 'Compliance preflight blocked send';
    await refundOnce(reason);

    const receipt: DeliveryReceiptRecord = {
      ...baseReceipt,
      status,
      errorCode: decision.code ?? 'COMPLIANCE_BLOCKED',
      errorMessage: reason,
      ...(decision.deferUntilUtc ? { deferUntilUtc: decision.deferUntilUtc } : {}),
    };
    await deps.saveReceipt?.(receipt);
    return receipt;
  }

  let sendResult: DirectMessageSendResult;
  const webPushEndpoint =
    jobData.channel === 'web_push'
      ? (jobData.webPushSubscription?.endpoint ?? jobData.to)?.trim() || ''
      : '';
  try {
    sendResult = await deps.send(jobData);
  } catch (err) {
    const errorMessage = (err instanceof Error ? err.message : String(err)).slice(0, 1900);
    const statusCode =
      err && typeof err === 'object' && 'statusCode' in err && typeof err.statusCode === 'number'
        ? err.statusCode
        : undefined;
    const isExpiredWebPush =
      jobData.channel === 'web_push' && (statusCode === 410 || statusCode === 404);
    const errorCode = isExpiredWebPush
      ? 'SUBSCRIPTION_EXPIRED'
      : err && typeof err === 'object' && 'code' in err && typeof err.code === 'string'
        ? err.code
        : 'PROVIDER_SEND_FAILED';
    if (isExpiredWebPush && webPushEndpoint && deps.updateWebPushStatus) {
      await deps
        .updateWebPushStatus({
          workspaceId: jobData.workspaceId,
          endpoint: webPushEndpoint,
          status: 'EXPIRED',
          lastError: errorMessage.slice(0, 1000),
        })
        .catch(() => undefined);
    }
    await refundOnce(errorMessage);

    const failedReceipt: DeliveryReceiptRecord = {
      ...baseReceipt,
      status: 'FAILED',
      errorCode,
      errorMessage,
    };
    await deps.saveReceipt?.(failedReceipt);
    return failedReceipt;
  }

  const externalMessageId =
    typeof sendResult?.externalMessageId === 'string'
      ? sendResult.externalMessageId.trim()
      : '';

  if (!externalMessageId) {
    const errorMessage = 'Provider did not return a non-empty externalMessageId';
    await refundOnce(errorMessage);
    const failedReceipt: DeliveryReceiptRecord = {
      ...baseReceipt,
      status: 'FAILED',
      errorCode: 'MISSING_EXTERNAL_MESSAGE_ID',
      errorMessage,
    };
    await deps.saveReceipt?.(failedReceipt);
    return failedReceipt;
  }

  if (deps.settleCredit) {
    try {
      await deps.settleCredit(reservationKey, jobData.organizationId);
    } catch (err) {
      console.error(
        JSON.stringify({
          level: 'error',
          event: 'omnichannel_dispatch.post_send_settle_failed',
          workspaceId: jobData.workspaceId,
          organizationId: jobData.organizationId,
          receiptId: jobData.receiptId,
          reservationKey,
          externalMessageId,
          error: err instanceof Error ? err.message : String(err),
        })
      );
    }
  }

  const sentReceipt: DeliveryReceiptRecord = {
    ...baseReceipt,
    provider: sendResult.provider?.trim() || provider,
    status: 'SENT',
    externalMessageId,
    sentAt: new Date(),
  };

  if (deps.saveReceipt) {
    try {
      await deps.saveReceipt(sentReceipt);
    } catch (err) {
      console.error(
        JSON.stringify({
          level: 'error',
          event: 'omnichannel_dispatch.post_send_save_receipt_failed',
          workspaceId: jobData.workspaceId,
          organizationId: jobData.organizationId,
          receiptId: jobData.receiptId,
          externalMessageId,
          error: err instanceof Error ? err.message : String(err),
        })
      );
    }
  }

  if (jobData.channel === 'web_push' && webPushEndpoint && deps.updateWebPushStatus) {
    try {
      await deps.updateWebPushStatus({
        workspaceId: jobData.workspaceId,
        endpoint: webPushEndpoint,
        status: 'ACTIVE',
        lastPushedAt: sentReceipt.sentAt,
        lastError: null,
      });
    } catch (err) {
      console.error(
        JSON.stringify({
          level: 'error',
          event: 'omnichannel_dispatch.post_send_update_webpush_failed',
          workspaceId: jobData.workspaceId,
          endpoint: webPushEndpoint,
          error: err instanceof Error ? err.message : String(err),
        })
      );
    }
  }

  return sentReceipt;
}

export function createOmnichannelDispatchWorker(options: {
  connection: ConnectionOptions;
  concurrency: number;
  prefix: string;
  deps: DirectMessageDepsObject;
}): Worker<DirectMessageJobData, DeliveryReceiptRecord> {
  return new Worker<DirectMessageJobData, DeliveryReceiptRecord>(
    OMNICHANNEL_DISPATCH_QUEUE,
    async (job: Job<DirectMessageJobData>) => executeDirectMessageJob(job.data, options.deps),
    {
      connection: options.connection,
      concurrency: options.concurrency,
      prefix: options.prefix,
    }
  );
}
