import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  DirectChannelSchema,
  type CreditCategory,
  type DirectChannel,
  type TargetCountry,
} from '@intellivia/shared';
import type { DeliveryReceiptStatus } from '../../models/delivery-receipt.model.js';
import {
  enqueueOutboxEvent,
  type EnqueueOutboxEventInput,
} from '../../models/outbox-event.model.js';
import type { IntegrationProvider } from '../../models/workspace-integration.model.js';
import { CreditLedgerError, CreditLedgerService } from '../billing/credit-ledger.service.js';
import {
  checkRecipientCompliance,
  type ComplianceDecision,
} from '../compliance/preflight.service.js';
import { IntegrationError, IntegrationsService } from '../integrations/integrations.service.js';
import {
  InMemoryMessagingStore,
  MessagingError,
  MongoMessagingStore,
  type ContactMessagingTarget,
  type MessagingStore,
  type StoredDeliveryReceipt,
} from './messaging.store.js';

export {
  InMemoryMessagingStore,
  MessagingError,
  MongoMessagingStore,
  type ContactMessagingTarget,
  type MessagingStore,
  type StoredDeliveryReceipt,
};

const MESSAGING_PROVIDERS = [
  'meta_whatsapp_cloud',
  'resend_email',
  'aws_ses',
  'twilio_sms',
  'smsgatewayhub_dlt',
  'msg91_dlt',
  'gupshup_rcs',
  'web_push',
] as const;

export const CHANNEL_ALLOWED_PROVIDERS: Record<
  DirectChannel,
  readonly (typeof MESSAGING_PROVIDERS)[number][]
> = {
  email: ['resend_email', 'aws_ses'],
  whatsapp: ['meta_whatsapp_cloud'],
  sms: ['twilio_sms', 'smsgatewayhub_dlt', 'msg91_dlt'],
  rcs: ['gupshup_rcs'],
  web_push: ['web_push'],
};

export const SendDirectMessageSchema = z.object({
  contactId: z.string().trim().min(1).max(128),
  channel: DirectChannelSchema,
  provider: z.enum(MESSAGING_PROVIDERS).optional(),
  subject: z.string().trim().min(1).max(300).optional(),
  body: z.string().trim().min(1).max(10000),
  from: z.string().trim().min(1).max(320).optional(),
  senderHeader: z.string().trim().min(1).max(32).optional(),
  templateName: z.string().trim().min(1).max(160).optional(),
  dltTemplateId: z.string().trim().min(1).max(128).optional(),
  replyToToken: z.string().trim().min(1).max(160).optional(),
  idempotencyKey: z.string().trim().min(1).max(256).optional(),
});
export type SendDirectMessageInput = z.input<typeof SendDirectMessageSchema>;

export interface PublicDeliveryReceipt {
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
  deferUntilUtc?: string;
  sentAt?: string;
  byokBypass: boolean;
  createdAt: string;
  updatedAt: string;
}

export function creditCategoryForChannel(channel: DirectChannel): CreditCategory {
  switch (channel) {
    case 'email':
      return 'email_send';
    case 'sms':
      return 'sms_send';
    case 'whatsapp':
      return 'whatsapp_send';
    case 'rcs':
      return 'rcs_send';
    case 'web_push':
      return 'email_send';
  }
}

export function validateChannelProvider(
  channel: DirectChannel,
  explicitProvider?: (typeof MESSAGING_PROVIDERS)[number]
): void {
  if (!explicitProvider) return;
  const allowed = CHANNEL_ALLOWED_PROVIDERS[channel];
  if (!allowed.includes(explicitProvider)) {
    throw new MessagingError(
      400,
      `Provider "${explicitProvider}" is not compatible with channel "${channel}"`,
      'CHANNEL_PROVIDER_MISMATCH'
    );
  }
}

export function resolveMessagingProvider(
  channel: DirectChannel,
  recipientCountry: TargetCountry,
  explicitProvider?: (typeof MESSAGING_PROVIDERS)[number]
): IntegrationProvider {
  validateChannelProvider(channel, explicitProvider);
  if (explicitProvider) {
    return explicitProvider;
  }
  switch (channel) {
    case 'whatsapp':
      return 'meta_whatsapp_cloud';
    case 'email':
      return 'resend_email';
    case 'sms':
      return recipientCountry === 'IN' ? 'smsgatewayhub_dlt' : 'twilio_sms';
    case 'rcs':
      return 'gupshup_rcs';
    case 'web_push':
      return 'web_push';
  }
}

function validateRequiredChannelFields(
  channel: DirectChannel,
  contact: ContactMessagingTarget,
  subject?: string
): void {
  if (channel === 'email') {
    if (!contact.email?.trim()) {
      throw new MessagingError(
        400,
        'Contact email is required for email channel',
        'MISSING_RECIPIENT_EMAIL'
      );
    }
    if (!subject?.trim()) {
      throw new MessagingError(
        400,
        'Subject is required for email channel',
        'MISSING_EMAIL_SUBJECT'
      );
    }
    return;
  }
  if ((channel === 'sms' || channel === 'whatsapp' || channel === 'rcs') && !contact.phone?.trim()) {
    throw new MessagingError(
      400,
      `Contact phone is required for ${channel} channel`,
      'MISSING_RECIPIENT_PHONE'
    );
  }
}

function isDuplicateReceiptError(err: unknown): boolean {
  if (err instanceof MessagingError && err.statusCode === 409) {
    return true;
  }
  return Boolean(
    err &&
      typeof err === 'object' &&
      'code' in err &&
      (err as { code?: unknown }).code === 11000
  );
}

function buildReplayResult(receipt: StoredDeliveryReceipt): SendDirectMessageResult {
  if (receipt.status === 'DEFERRED') {
    return {
      httpStatus: 202,
      receipt: toPublicDeliveryReceipt(receipt),
      decision: {
        allowed: false,
        code: receipt.errorCode ?? 'QUIET_HOURS_DEFERRED',
        reason: receipt.errorMessage,
        deferUntilUtc: receipt.deferUntilUtc,
      },
    };
  }
  if (receipt.status === 'FAILED') {
    return {
      httpStatus: 422,
      receipt: toPublicDeliveryReceipt(receipt),
      decision: {
        allowed: false,
        code: receipt.errorCode ?? 'DELIVERY_FAILED',
        reason: receipt.errorMessage,
      },
    };
  }
  return {
    httpStatus: 202,
    receipt: toPublicDeliveryReceipt(receipt),
    decision: { allowed: true },
  };
}

export function toPublicDeliveryReceipt(receipt: StoredDeliveryReceipt): PublicDeliveryReceipt {
  return {
    id: receipt.id,
    workspaceId: receipt.workspaceId,
    organizationId: receipt.organizationId,
    contactId: receipt.contactId,
    channel: receipt.channel,
    provider: receipt.provider,
    idempotencyKey: receipt.idempotencyKey,
    status: receipt.status,
    ...(receipt.externalMessageId !== undefined ? { externalMessageId: receipt.externalMessageId } : {}),
    ...(receipt.errorMessage !== undefined ? { errorMessage: receipt.errorMessage } : {}),
    ...(receipt.errorCode !== undefined ? { errorCode: receipt.errorCode } : {}),
    ...(receipt.dltTemplateId !== undefined ? { dltTemplateId: receipt.dltTemplateId } : {}),
    ...(receipt.replyToToken !== undefined ? { replyToToken: receipt.replyToToken } : {}),
    ...(receipt.deferUntilUtc ? { deferUntilUtc: receipt.deferUntilUtc.toISOString() } : {}),
    ...(receipt.sentAt ? { sentAt: receipt.sentAt.toISOString() } : {}),
    byokBypass: receipt.byokBypass,
    createdAt: receipt.createdAt.toISOString(),
    updatedAt: receipt.updatedAt.toISOString(),
  };
}

export interface MessagingServiceOptions {
  store?: MessagingStore;
  creditLedger: CreditLedgerService;
  integrationsService: IntegrationsService;
  enqueueOutbox?: (input: EnqueueOutboxEventInput) => Promise<unknown>;
  now?: () => Date;
}

export interface SendDirectMessageResult {
  httpStatus: 202 | 422;
  receipt: PublicDeliveryReceipt;
  decision: ComplianceDecision;
}

export class MessagingService {
  private readonly store: MessagingStore;
  private readonly creditLedger: CreditLedgerService;
  private readonly integrationsService: IntegrationsService;
  private readonly enqueueOutbox: (input: EnqueueOutboxEventInput) => Promise<unknown>;
  private readonly now: () => Date;

  constructor(options: MessagingServiceOptions) {
    this.store = options.store ?? new MongoMessagingStore();
    this.creditLedger = options.creditLedger;
    this.integrationsService = options.integrationsService;
    this.enqueueOutbox = options.enqueueOutbox ?? ((input) => enqueueOutboxEvent(input));
    this.now = options.now ?? (() => new Date());
  }

  async sendDirectMessage(params: {
    workspaceId: string;
    organizationId: string;
    rawInput: unknown;
  }): Promise<SendDirectMessageResult> {
    const parsed = SendDirectMessageSchema.parse(params.rawInput);
    validateChannelProvider(parsed.channel, parsed.provider);

    const contact = await this.store.findContact(params.workspaceId, parsed.contactId);
    if (!contact) {
      throw new MessagingError(404, 'Contact not found');
    }

    const wsConfig = await this.store.getWorkspaceComplianceConfig(params.workspaceId);
    if (!wsConfig) {
      throw new MessagingError(404, 'Workspace not found');
    }

    validateRequiredChannelFields(parsed.channel, contact, parsed.subject);

    const webPushSub =
      parsed.channel === 'web_push'
        ? await this.store.findActiveWebPushSubscription?.(params.workspaceId, contact.id)
        : null;
    if (parsed.channel === 'web_push' && !webPushSub) {
      throw new MessagingError(
        400,
        'Contact has no active web_push subscription',
        'MISSING_WEB_PUSH_SUBSCRIPTION'
      );
    }

    const provider = resolveMessagingProvider(parsed.channel, contact.country, parsed.provider);
    const idempotencyKey = parsed.idempotencyKey ?? `msg:${params.workspaceId}:${randomUUID()}`;

    const existingReceipt = await this.store.findReceiptByIdempotencyKey(
      params.workspaceId,
      idempotencyKey
    );
    if (existingReceipt) {
      return buildReplayResult(existingReceipt);
    }

    let effectiveWsConfig = wsConfig;
    let prefetchedCreds: Awaited<ReturnType<IntegrationsService['resolveProviderCredentials']>> | null = null;
    const isDltProvider = provider === 'smsgatewayhub_dlt' || provider === 'msg91_dlt';
    const needsDltFallback = isDltProvider && !wsConfig.dltEntityId?.trim();
    const needsPhysicalAddressFallback =
      parsed.channel === 'email' && !wsConfig.physicalAddress?.trim();

    if (needsDltFallback || needsPhysicalAddressFallback) {
      prefetchedCreds = await this.integrationsService
        .resolveProviderCredentials(params.workspaceId, provider)
        .catch(() => null);
      if (prefetchedCreds) {
        effectiveWsConfig = {
          ...wsConfig,
          ...(needsDltFallback && prefetchedCreds.secrets.dltEntityId?.trim()
            ? { dltEntityId: prefetchedCreds.secrets.dltEntityId.trim() }
            : {}),
          ...(needsPhysicalAddressFallback && prefetchedCreds.secrets.physicalAddress?.trim()
            ? { physicalAddress: prefetchedCreds.secrets.physicalAddress.trim() }
            : {}),
        };
      }
    }

    const decision = checkRecipientCompliance({
      workspace: effectiveWsConfig,
      contact,
      channel: parsed.channel,
      nowUtc: this.now(),
      dltTemplateId: parsed.dltTemplateId,
    });

    if (!decision.allowed) {
      const status: DeliveryReceiptStatus =
        decision.code === 'QUIET_HOURS_DEFERRED' ? 'DEFERRED' : 'FAILED';
      try {
        const receipt = await this.store.createDeliveryReceipt({
          workspaceId: params.workspaceId,
          organizationId: params.organizationId,
          contactId: contact.id,
          channel: parsed.channel,
          provider,
          idempotencyKey,
          status,
          errorCode: decision.code,
          errorMessage: decision.reason,
          dltTemplateId: parsed.dltTemplateId,
          replyToToken: parsed.replyToToken,
          deferUntilUtc: decision.deferUntilUtc,
          byokBypass: false,
        });
        return {
          httpStatus: status === 'DEFERRED' ? 202 : 422,
          receipt: toPublicDeliveryReceipt(receipt),
          decision,
        };
      } catch (err) {
        if (isDuplicateReceiptError(err)) {
          const winner = await this.store.findReceiptByIdempotencyKey(
            params.workspaceId,
            idempotencyKey
          );
          if (winner) {
            return buildReplayResult(winner);
          }
        }
        throw err;
      }
    }

    let resolvedCreds = prefetchedCreds;
    if (!resolvedCreds) {
      try {
        resolvedCreds = await this.integrationsService.resolveProviderCredentials(
          params.workspaceId,
          provider
        );
      } catch (err) {
        if (err instanceof IntegrationError) {
          throw new MessagingError(err.statusCode, err.message);
        }
        throw err;
      }
    }

    const reservationKey = `messaging:${idempotencyKey}`;
    let reservation;
    try {
      reservation = await this.creditLedger.reserveCredits({
        organizationId: params.organizationId,
        workspaceId: params.workspaceId,
        idempotencyKey: reservationKey,
        amount: 1,
        category: creditCategoryForChannel(parsed.channel),
        byokBypass: resolvedCreds.isByok,
      });
    } catch (err) {
      if (err instanceof CreditLedgerError) {
        throw new MessagingError(err.statusCode, err.message, err.code);
      }
      throw err;
    }

    let receipt: StoredDeliveryReceipt;
    try {
      receipt = await this.store.createDeliveryReceipt({
        workspaceId: params.workspaceId,
        organizationId: params.organizationId,
        contactId: contact.id,
        channel: parsed.channel,
        provider,
        idempotencyKey,
        status: 'QUEUED',
        dltTemplateId: parsed.dltTemplateId,
        replyToToken: parsed.replyToToken,
        creditReservationKey: reservationKey,
        byokBypass: resolvedCreds.isByok,
      });
    } catch (err) {
      if (isDuplicateReceiptError(err)) {
        const winner = await this.store.findReceiptByIdempotencyKey(
          params.workspaceId,
          idempotencyKey
        );
        if (winner) {
          return buildReplayResult(winner);
        }
      }
      if (!reservation.idempotentReplay) {
        await this.creditLedger.refundReservation(
          reservationKey,
          'Failed to create delivery receipt',
          params.organizationId
        );
      }
      throw err;
    }

    try {
      await this.enqueueOutbox({
        workspaceId: params.workspaceId,
        organizationId: params.organizationId,
        eventType: 'messaging.dispatch.requested',
        aggregateType: 'DeliveryReceipt',
        aggregateId: receipt.id,
        idempotencyKey: `messaging.dispatch.requested:${idempotencyKey}`,
        payload: {
          receiptId: receipt.id,
          workspaceId: params.workspaceId,
          organizationId: params.organizationId,
          contactId: contact.id,
          country: contact.country,
          channel: parsed.channel,
          provider,
          to:
            parsed.channel === 'email'
              ? contact.email
              : parsed.channel === 'web_push'
                ? webPushSub?.endpoint
                : contact.phone,
          ...(webPushSub
            ? {
                webPushSubscription: {
                  endpoint: webPushSub.endpoint,
                  keys: webPushSub.keys,
                },
              }
            : {}),
          from: resolvedCreds.secrets.fromEmail ?? resolvedCreds.secrets.from ?? parsed.from,
          senderHeader: resolvedCreds.secrets.senderHeader ?? parsed.senderHeader,
          subject: parsed.subject,
          body: parsed.body,
          templateName: parsed.templateName,
          dltTemplateId: parsed.dltTemplateId,
          dltEntityId: wsConfig.dltEntityId ?? resolvedCreds.secrets.dltEntityId,
          replyToToken: parsed.replyToToken,
          creditReservationKey: reservationKey,
          idempotencyKey,
        },
      });

      return {
        httpStatus: 202,
        receipt: toPublicDeliveryReceipt(receipt),
        decision,
      };
    } catch (err) {
      const errorMessage = (err instanceof Error ? err.message : String(err)).slice(0, 1900);
      await this.store.updateReceipt(params.workspaceId, receipt.id, {
        status: 'FAILED',
        errorCode: 'OUTBOX_ENQUEUE_FAILED',
        errorMessage,
      });
      await this.creditLedger.refundReservation(
        reservationKey,
        'Failed to enqueue messaging dispatch',
        params.organizationId
      );
      throw err;
    }
  }
}
