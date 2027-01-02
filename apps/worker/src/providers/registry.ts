import type {
  DirectMessageDepsObject,
  DirectMessageJobData,
  DirectMessageSendResult,
  CreditLedgerLike,
  DeliveryReceiptRecord,
  PreflightFn,
  WebPushStatusUpdate,
} from '../queues/omnichannel-dispatch.worker.js';
import type { FetchLike } from './http-client.js';
import { WhatsAppCloudAdapter } from './whatsapp-cloud.adapter.js';
import { EmailAdapter } from './email.adapter.js';
import { TwilioSmsAdapter } from './twilio-sms.adapter.js';
import { DltSmsAdapter } from './dlt-sms.adapter.js';
import { WebPushAdapter, type WebPushDnsLookupFn } from './web-push.adapter.js';

export { createDefaultSocialAdapters } from './social-registry.js';

export type MessagingCredentialResolver = (
  workspaceId: string,
  provider: string
) => Promise<Record<string, string> | null>;

export interface DefaultAdaptersOptions {
  fetchImpl?: FetchLike;
  dnsLookup?: WebPushDnsLookupFn;
  rawEnv?: Record<string, string | undefined>;
  defaultFromEmail?: string;
}

export interface DefaultWorkerDepsOptions extends DefaultAdaptersOptions {
  resolveMessagingCredentials?: MessagingCredentialResolver;
  messagingPreflight?: PreflightFn;
  creditLedger?: CreditLedgerLike;
  saveDeliveryReceipt?: (receipt: DeliveryReceiptRecord) => Promise<void>;
  updateWebPushStatus?: (update: WebPushStatusUpdate) => Promise<void>;
}

/**
 * Instantiates all 5 fetch-based omnichannel messaging adapters (including customer web_push).
 */
export function createDefaultMessagingAdapters(
  options: { fetchImpl?: FetchLike; dnsLookup?: WebPushDnsLookupFn } = {}
) {
  return {
    whatsapp: new WhatsAppCloudAdapter({ fetchImpl: options.fetchImpl }),
    email: new EmailAdapter({ fetchImpl: options.fetchImpl }),
    twilioSms: new TwilioSmsAdapter({ fetchImpl: options.fetchImpl }),
    dltSms: new DltSmsAdapter({ fetchImpl: options.fetchImpl }),
    webPush: new WebPushAdapter({ fetchImpl: options.fetchImpl, dnsLookup: options.dnsLookup }),
  };
}

function resolveEnvCredentials(
  provider: string,
  rawEnv: Record<string, string | undefined>
): Record<string, string> | null {
  switch (provider) {
    case 'resend_email':
    case 'aws_ses': {
      const apiKey = rawEnv.RESEND_API_KEY?.trim();
      if (!apiKey) return null;
      return {
        apiKey,
        ...(rawEnv.DEFAULT_FROM_EMAIL ? { fromEmail: rawEnv.DEFAULT_FROM_EMAIL.trim() } : {}),
      };
    }
    case 'meta_whatsapp_cloud': {
      const accessToken = rawEnv.META_WHATSAPP_ACCESS_TOKEN?.trim();
      const phoneNumberId = rawEnv.META_WHATSAPP_PHONE_NUMBER_ID?.trim();
      if (!accessToken || !phoneNumberId) return null;
      return { accessToken, phoneNumberId };
    }
    case 'twilio_sms': {
      const accountSid = rawEnv.TWILIO_ACCOUNT_SID?.trim();
      const authToken = rawEnv.TWILIO_AUTH_TOKEN?.trim();
      if (!accountSid || !authToken) return null;
      return {
        accountSid,
        authToken,
        ...(rawEnv.TWILIO_MESSAGING_SERVICE_SID
          ? { messagingServiceSid: rawEnv.TWILIO_MESSAGING_SERVICE_SID.trim() }
          : {}),
        ...(rawEnv.TWILIO_FROM ? { from: rawEnv.TWILIO_FROM.trim() } : {}),
      };
    }
    case 'smsgatewayhub_dlt':
    case 'msg91_dlt': {
      const apiKey = (rawEnv.DLT_SMS_API_KEY ?? rawEnv.MSG91_API_KEY)?.trim();
      if (!apiKey) return null;
      return {
        apiKey,
        ...(rawEnv.DLT_ENTITY_ID ? { dltEntityId: rawEnv.DLT_ENTITY_ID.trim() } : {}),
        ...(rawEnv.DLT_SENDER_HEADER ? { senderHeader: rawEnv.DLT_SENDER_HEADER.trim() } : {}),
      };
    }
    case 'web_push': {
      const publicKey = rawEnv.VAPID_PUBLIC_KEY?.trim();
      const privateKey = rawEnv.VAPID_PRIVATE_KEY?.trim();
      if (!publicKey || !privateKey) return null;
      return {
        publicKey,
        privateKey,
        ...(rawEnv.VAPID_SUBJECT ? { subject: rawEnv.VAPID_SUBJECT.trim() } : {}),
      };
    }
    default:
      return null;
  }
}

function defaultWorkerPreflight(job: DirectMessageJobData) {
  if (!job.to?.trim()) {
    return {
      allowed: false,
      code: 'MISSING_RECIPIENT_ADDRESS',
      reason: `Recipient address is required for ${job.channel} dispatch`,
    };
  }
  if (job.channel === 'email' && !job.subject?.trim()) {
    return {
      allowed: false,
      code: 'MISSING_EMAIL_SUBJECT',
      reason: 'Email subject is required for email dispatch',
    };
  }
  return { allowed: true };
}

/**
 * Builds default wired DirectMessageDepsObject backed by the real fetch-based adapters
 * and injectable credential/ledger/receipt dependencies.
 */
export function createDefaultWorkerDeps(
  options: DefaultWorkerDepsOptions = {}
): DirectMessageDepsObject {
  const adapters = createDefaultMessagingAdapters({
    fetchImpl: options.fetchImpl,
    dnsLookup: options.dnsLookup,
  });
  const rawEnv = options.rawEnv ?? process.env;
  const defaultFromEmail =
    options.defaultFromEmail ?? rawEnv.DEFAULT_FROM_EMAIL?.trim() ?? 'noreply@intelliviaai.com';

  return {
    preflight: options.messagingPreflight ?? defaultWorkerPreflight,
    refundCredit: options.creditLedger
      ? (key, reason, orgId) => options.creditLedger!.refundReservation(key, reason, orgId)
      : undefined,
    settleCredit: options.creditLedger?.settleReservation
      ? (key, orgId) => options.creditLedger!.settleReservation!(key, orgId)
      : undefined,
    saveReceipt: options.saveDeliveryReceipt,
    updateWebPushStatus: options.updateWebPushStatus,
    send: async (job: DirectMessageJobData): Promise<DirectMessageSendResult> => {
      const provider =
        job.provider?.trim() ||
        (job.channel === 'email'
          ? 'resend_email'
          : job.channel === 'whatsapp'
            ? 'meta_whatsapp_cloud'
            : job.channel === 'sms'
              ? job.country === 'IN'
                ? 'smsgatewayhub_dlt'
                : 'twilio_sms'
              : job.channel);

      if (provider === 'expo_push') {
        throw new Error(
          'Provider expo_push is reserved for internal mobile team alerts; use web_push for customer notifications'
        );
      }

      const creds =
        job.credentials ??
        (options.resolveMessagingCredentials
          ? await options.resolveMessagingCredentials(job.workspaceId, provider)
          : null) ??
        resolveEnvCredentials(provider, rawEnv);

      if (!creds) {
        throw new Error(`Missing credentials for provider ${provider}`);
      }

      if (provider === 'web_push') {
        const sub = job.webPushSubscription;
        if (!sub?.endpoint || !sub.keys?.p256dh || !sub.keys?.auth) {
          throw new Error('Missing web_push subscription endpoint or keys');
        }
        const res = await adapters.webPush.send({
          subscription: sub,
          payload: {
            title: job.subject?.trim() || 'Notification',
            body: job.body ?? '',
            ...(job.replyToToken ? { tag: job.replyToToken } : {}),
          },
          credentials: {
            publicKey: creds.publicKey ?? '',
            privateKey: creds.privateKey ?? '',
            subject: creds.subject,
          },
        });
        return { externalMessageId: res.externalMessageId, provider: 'web_push' };
      }

      if (provider === 'resend_email' || provider === 'aws_ses') {
        const res = await adapters.email.send({
          to: job.to ?? '',
          from: job.from ?? creds.fromEmail ?? creds.from ?? defaultFromEmail,
          subject: job.subject ?? '',
          body: job.body ?? '',
          replyToToken: job.replyToToken,
          credentials: { apiKey: creds.apiKey ?? '' },
        });
        return { externalMessageId: res.externalMessageId, provider };
      }

      if (provider === 'meta_whatsapp_cloud') {
        const res = await adapters.whatsapp.send({
          to: job.to ?? '',
          body: job.body ?? '',
          templateName: job.templateName,
          credentials: {
            accessToken: creds.accessToken ?? '',
            phoneNumberId: creds.phoneNumberId ?? '',
          },
        });
        return { externalMessageId: res.externalMessageId, provider };
      }

      if (provider === 'twilio_sms') {
        const res = await adapters.twilioSms.send({
          to: job.to ?? '',
          country: job.country ?? 'US',
          body: job.body ?? '',
          credentials: {
            accountSid: creds.accountSid ?? '',
            authToken: creds.authToken ?? '',
            messagingServiceSid: creds.messagingServiceSid,
            from: creds.from ?? job.from,
          },
        });
        return { externalMessageId: res.externalMessageId, provider };
      }

      if (provider === 'smsgatewayhub_dlt' || provider === 'msg91_dlt') {
        const res = await adapters.dltSms.send({
          to: job.to ?? '',
          body: job.body ?? '',
          dltEntityId: job.dltEntityId ?? creds.dltEntityId ?? '',
          senderHeader: job.senderHeader ?? creds.senderHeader ?? '',
          dltTemplateId: job.dltTemplateId ?? '',
          credentials: {
            apiKey: creds.apiKey ?? '',
            provider,
          },
        });
        return { externalMessageId: res.externalMessageId, provider };
      }

      throw new Error(`Unsupported messaging provider ${provider}`);
    },
  };
}
