import { randomUUID } from 'node:crypto';
import type { DeliveryReceiptStatus } from '../../models/delivery-receipt.model.js';
import {
  enqueueOutboxEvent,
  type EnqueueOutboxEventInput,
} from '../../models/outbox-event.model.js';
import { CreditLedgerError, CreditLedgerService } from '../billing/credit-ledger.service.js';
import { checkRecipientCompliance } from '../compliance/preflight.service.js';
import { IntegrationError, IntegrationsService } from '../integrations/integrations.service.js';
import {
  buildReplayResult,
  creditCategoryForChannel,
  isDuplicateReceiptError,
  resolveEffectiveWorkspaceCompliance,
  resolveMessagingProvider,
  resolveRecipientAddress,
  toPublicDeliveryReceipt,
  validateChannelProvider,
  validateRequiredChannelFields,
} from './messaging.helpers.js';
import {
  InMemoryMessagingStore,
  MessagingError,
  MongoMessagingStore,
  type ContactMessagingTarget,
  type MessagingStore,
  type StoredDeliveryReceipt,
} from './messaging.store.js';
import {
  CHANNEL_ALLOWED_PROVIDERS,
  SendDirectMessageSchema,
  type PublicDeliveryReceipt,
  type SendDirectMessageInput,
  type SendDirectMessageResult,
} from './messaging.types.js';

export {
  CHANNEL_ALLOWED_PROVIDERS,
  InMemoryMessagingStore,
  MessagingError,
  MongoMessagingStore,
  SendDirectMessageSchema,
  creditCategoryForChannel,
  resolveMessagingProvider,
  toPublicDeliveryReceipt,
  validateChannelProvider,
  type ContactMessagingTarget,
  type MessagingStore,
  type PublicDeliveryReceipt,
  type SendDirectMessageInput,
  type SendDirectMessageResult,
  type StoredDeliveryReceipt,
};

export interface MessagingServiceOptions {
  store?: MessagingStore;
  creditLedger: CreditLedgerService;
  integrationsService: IntegrationsService;
  enqueueOutbox?: (input: EnqueueOutboxEventInput) => Promise<unknown>;
  now?: () => Date;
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
    if (!contact) throw new MessagingError(404, 'Contact not found');

    const wsConfig = await this.store.getWorkspaceComplianceConfig(params.workspaceId);
    if (!wsConfig) throw new MessagingError(404, 'Workspace not found');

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
    if (existingReceipt) return buildReplayResult(existingReceipt);

    const { effectiveWsConfig, prefetchedCreds } = await resolveEffectiveWorkspaceCompliance({
      workspaceId: params.workspaceId,
      channel: parsed.channel,
      provider,
      wsConfig,
      integrationsService: this.integrationsService,
    });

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
          if (winner) return buildReplayResult(winner);
        }
        throw err;
      }
    }

    const resolvedCreds =
      prefetchedCreds ??
      (await this.resolveCredentialsOrThrow(params.workspaceId, provider));

    const reservationKey = `messaging:${idempotencyKey}`;
    const reservation = await this.reserveCreditOrThrow({
      organizationId: params.organizationId,
      workspaceId: params.workspaceId,
      reservationKey,
      channel: parsed.channel,
      isByok: resolvedCreds.isByok,
    });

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
        if (winner) return buildReplayResult(winner);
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
          to: resolveRecipientAddress(parsed.channel, contact, webPushSub),
          ...(webPushSub
            ? { webPushSubscription: { endpoint: webPushSub.endpoint, keys: webPushSub.keys } }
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
      return { httpStatus: 202, receipt: toPublicDeliveryReceipt(receipt), decision };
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

  private async resolveCredentialsOrThrow(workspaceId: string, provider: string) {
    try {
      return await this.integrationsService.resolveProviderCredentials(
        workspaceId,
        provider as Parameters<IntegrationsService['resolveProviderCredentials']>[1]
      );
    } catch (err) {
      if (err instanceof IntegrationError) throw new MessagingError(err.statusCode, err.message);
      throw err;
    }
  }

  private async reserveCreditOrThrow(input: {
    organizationId: string;
    workspaceId: string;
    reservationKey: string;
    channel: SendDirectMessageInput['channel'];
    isByok: boolean;
  }) {
    try {
      return await this.creditLedger.reserveCredits({
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        idempotencyKey: input.reservationKey,
        amount: 1,
        category: creditCategoryForChannel(input.channel),
        byokBypass: input.isByok,
      });
    } catch (err) {
      if (err instanceof CreditLedgerError) {
        throw new MessagingError(err.statusCode, err.message, err.code);
      }
      throw err;
    }
  }
}
