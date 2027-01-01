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

export const SendDirectMessageSchema = z.object({
  contactId: z.string().trim().min(1).max(128),
  channel: DirectChannelSchema,
  provider: z.enum(MESSAGING_PROVIDERS).optional(),
  subject: z.string().trim().min(1).max(300).optional(),
  body: z.string().trim().min(1).max(10000),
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

export function resolveMessagingProvider(
  channel: DirectChannel,
  recipientCountry: TargetCountry,
  explicitProvider?: (typeof MESSAGING_PROVIDERS)[number]
): IntegrationProvider {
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
    const contact = await this.store.findContact(params.workspaceId, parsed.contactId);
    if (!contact) {
      throw new MessagingError(404, 'Contact not found');
    }

    const wsConfig = await this.store.getWorkspaceComplianceConfig(params.workspaceId);
    if (!wsConfig) {
      throw new MessagingError(404, 'Workspace not found');
    }

    const provider = resolveMessagingProvider(parsed.channel, contact.country, parsed.provider);
    const idempotencyKey = parsed.idempotencyKey ?? `msg:${params.workspaceId}:${randomUUID()}`;
    const decision = checkRecipientCompliance({
      workspace: wsConfig,
      contact,
      channel: parsed.channel,
      nowUtc: this.now(),
      dltTemplateId: parsed.dltTemplateId,
    });

    if (!decision.allowed) {
      const status: DeliveryReceiptStatus =
        decision.code === 'QUIET_HOURS_DEFERRED' ? 'DEFERRED' : 'FAILED';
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
    }

    let resolvedCreds;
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

    const reservationKey = `messaging:${idempotencyKey}`;
    try {
      await this.creditLedger.reserveCredits({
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

    try {
      const receipt = await this.store.createDeliveryReceipt({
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
          channel: parsed.channel,
          provider,
          to: parsed.channel === 'email' ? contact.email : contact.phone,
          subject: parsed.subject,
          body: parsed.body,
          templateName: parsed.templateName,
          dltTemplateId: parsed.dltTemplateId,
          dltEntityId: wsConfig.dltEntityId,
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
      await this.creditLedger.refundReservation(
        reservationKey,
        'Failed to enqueue messaging dispatch',
        params.organizationId
      );
      throw err;
    }
  }
}
