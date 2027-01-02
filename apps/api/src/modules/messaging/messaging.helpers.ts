import type { CreditCategory, DirectChannel, TargetCountry } from '@intellivia/shared';
import type { IntegrationProvider } from '../../models/workspace-integration.model.js';
import type { WorkspaceComplianceConfig } from '../compliance/preflight.service.js';
import type { IntegrationsService } from '../integrations/integrations.service.js';
import {
  CHANNEL_ALLOWED_PROVIDERS,
  MESSAGING_PROVIDERS,
  MessagingError,
  type ContactMessagingTarget,
  type PublicDeliveryReceipt,
  type SendDirectMessageResult,
  type StoredDeliveryReceipt,
  type WebPushSubscriptionTarget,
} from './messaging.types.js';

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

export function validateRequiredChannelFields(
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

export function isDuplicateReceiptError(err: unknown): boolean {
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

export function buildReplayResult(receipt: StoredDeliveryReceipt): SendDirectMessageResult {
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

export async function resolveEffectiveWorkspaceCompliance(params: {
  workspaceId: string;
  channel: DirectChannel;
  provider: IntegrationProvider;
  wsConfig: WorkspaceComplianceConfig;
  integrationsService: IntegrationsService;
}): Promise<{
  effectiveWsConfig: WorkspaceComplianceConfig;
  prefetchedCreds: Awaited<ReturnType<IntegrationsService['resolveProviderCredentials']>> | null;
}> {
  const { workspaceId, channel, provider, wsConfig, integrationsService } = params;
  const isDltProvider = provider === 'smsgatewayhub_dlt' || provider === 'msg91_dlt';
  const needsDltFallback = isDltProvider && !wsConfig.dltEntityId?.trim();
  const needsPhysicalAddressFallback = channel === 'email' && !wsConfig.physicalAddress?.trim();

  if (!needsDltFallback && !needsPhysicalAddressFallback) {
    return { effectiveWsConfig: wsConfig, prefetchedCreds: null };
  }

  const prefetchedCreds = await integrationsService
    .resolveProviderCredentials(workspaceId, provider)
    .catch(() => null);
  if (!prefetchedCreds) {
    return { effectiveWsConfig: wsConfig, prefetchedCreds: null };
  }

  const effectiveWsConfig: WorkspaceComplianceConfig = {
    ...wsConfig,
    ...(needsDltFallback && prefetchedCreds.secrets.dltEntityId?.trim()
      ? { dltEntityId: prefetchedCreds.secrets.dltEntityId.trim() }
      : {}),
    ...(needsPhysicalAddressFallback && prefetchedCreds.secrets.physicalAddress?.trim()
      ? { physicalAddress: prefetchedCreds.secrets.physicalAddress.trim() }
      : {}),
  };

  return { effectiveWsConfig, prefetchedCreds };
}

export function resolveRecipientAddress(
  channel: DirectChannel,
  contact: ContactMessagingTarget,
  webPushSub: WebPushSubscriptionTarget | null | undefined
): string | undefined {
  if (channel === 'email') return contact.email;
  if (channel === 'web_push') return webPushSub?.endpoint;
  return contact.phone;
}
