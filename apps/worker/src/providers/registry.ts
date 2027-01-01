import type {
  DirectMessageDepsObject,
  DirectMessageJobData,
  DirectMessageSendResult,
  CreditLedgerLike,
  DeliveryReceiptRecord,
  PreflightFn,
} from '../queues/omnichannel-dispatch.worker.js';
import type { SocialAdapterRegistry } from '../queues/social-publish.worker.js';
import type { FetchLike } from './http-client.js';
import { MetaAdapter } from './meta.adapter.js';
import { LinkedInAdapter } from './linkedin.adapter.js';
import { GbpAdapter } from './gbp.adapter.js';
import { YouTubeAdapter } from './youtube.adapter.js';
import { XAdapter } from './x.adapter.js';
import { TikTokAdapter } from './tiktok.adapter.js';
import { PinterestAdapter } from './pinterest.adapter.js';
import { WhatsAppCloudAdapter } from './whatsapp-cloud.adapter.js';
import { EmailAdapter } from './email.adapter.js';
import { TwilioSmsAdapter } from './twilio-sms.adapter.js';
import { DltSmsAdapter } from './dlt-sms.adapter.js';

export type MessagingCredentialResolver = (
  workspaceId: string,
  provider: string
) => Promise<Record<string, string> | null>;

export interface DefaultAdaptersOptions {
  fetchImpl?: FetchLike;
  rawEnv?: Record<string, string | undefined>;
  defaultFromEmail?: string;
}

export interface DefaultWorkerDepsOptions extends DefaultAdaptersOptions {
  resolveMessagingCredentials?: MessagingCredentialResolver;
  messagingPreflight?: PreflightFn;
  creditLedger?: CreditLedgerLike;
  saveDeliveryReceipt?: (receipt: DeliveryReceiptRecord) => Promise<void>;
}

/**
 * Builds the default registry of real fetch-based social provider adapters.
 */
export function createDefaultSocialAdapters(
  options: { fetchImpl?: FetchLike } = {}
): SocialAdapterRegistry {
  const meta = new MetaAdapter({ fetchImpl: options.fetchImpl });
  const linkedin = new LinkedInAdapter({ fetchImpl: options.fetchImpl });
  const gbp = new GbpAdapter({ fetchImpl: options.fetchImpl });
  const youtube = new YouTubeAdapter({ fetchImpl: options.fetchImpl });
  const x = new XAdapter({ fetchImpl: options.fetchImpl });
  const tiktok = new TikTokAdapter({ fetchImpl: options.fetchImpl });
  const pinterest = new PinterestAdapter({ fetchImpl: options.fetchImpl });

  return {
    meta_fb: {
      publish: (input) =>
        meta.publish({
          provider: 'meta_fb',
          caption: input.caption,
          mediaUrls: input.mediaUrls,
          credentials: {
            accessToken: input.credentials.accessToken ?? '',
            pageId: input.credentials.pageId,
          },
        }),
    },
    meta_ig: {
      publish: (input) =>
        meta.publish({
          provider: 'meta_ig',
          caption: input.caption,
          mediaUrls: input.mediaUrls,
          credentials: {
            accessToken: input.credentials.accessToken ?? '',
            igUserId: input.credentials.igUserId,
          },
        }),
    },
    meta_threads: {
      publish: (input) =>
        meta.publish({
          provider: 'meta_threads',
          caption: input.caption,
          mediaUrls: input.mediaUrls,
          credentials: {
            accessToken: input.credentials.accessToken ?? '',
            threadsUserId: input.credentials.threadsUserId,
          },
        }),
    },
    linkedin: {
      publish: (input) =>
        linkedin.publish({
          caption: input.caption,
          credentials: {
            accessToken: input.credentials.accessToken ?? '',
            authorUrn: input.credentials.authorUrn ?? '',
          },
        }),
    },
    google_business: {
      publish: (input) =>
        gbp.publish({
          caption: input.caption,
          mediaUrls: input.mediaUrls,
          credentials: {
            accessToken: input.credentials.accessToken ?? '',
            locationName: input.credentials.locationName ?? '',
          },
        }),
    },
    youtube: {
      publish: (input) =>
        youtube.publish({
          title: input.title,
          caption: input.caption,
          mediaUrls: input.mediaUrls,
          credentials: {
            accessToken: input.credentials.accessToken ?? '',
          },
        }),
    },
    x_twitter: {
      publish: (input) =>
        x.publish({
          caption: input.caption,
          credentials: {
            accessToken: input.credentials.accessToken ?? '',
          },
        }),
    },
    tiktok: {
      publish: (input) =>
        tiktok.publish({
          title: input.title,
          caption: input.caption,
          mediaUrls: input.mediaUrls,
          credentials: {
            accessToken: input.credentials.accessToken ?? '',
            privacyLevel: input.credentials.privacyLevel,
          },
        }),
    },
    pinterest: {
      publish: (input) =>
        pinterest.publish({
          title: input.title,
          caption: input.caption,
          mediaUrls: input.mediaUrls,
          credentials: {
            accessToken: input.credentials.accessToken ?? '',
            boardId: input.credentials.boardId,
          },
        }),
    },
  };
}

/**
 * Instantiates all 4 fetch-based omnichannel messaging adapters.
 */
export function createDefaultMessagingAdapters(options: { fetchImpl?: FetchLike } = {}) {
  return {
    whatsapp: new WhatsAppCloudAdapter({ fetchImpl: options.fetchImpl }),
    email: new EmailAdapter({ fetchImpl: options.fetchImpl }),
    twilioSms: new TwilioSmsAdapter({ fetchImpl: options.fetchImpl }),
    dltSms: new DltSmsAdapter({ fetchImpl: options.fetchImpl }),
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
  const adapters = createDefaultMessagingAdapters({ fetchImpl: options.fetchImpl });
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

      const creds =
        job.credentials ??
        (options.resolveMessagingCredentials
          ? await options.resolveMessagingCredentials(job.workspaceId, provider)
          : null) ??
        resolveEnvCredentials(provider, rawEnv);

      if (!creds) {
        throw new Error(`Missing credentials for provider ${provider}`);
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
