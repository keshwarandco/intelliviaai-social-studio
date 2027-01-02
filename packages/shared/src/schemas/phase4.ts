import { z } from 'zod';
import {
  type DataRegion,
  DataRegionSchema,
  SupportedCurrencySchema,
  WorkspaceRoleSchema,
} from '../constants/markets.js';
import { httpUrlSchema, isPublicHostname } from './common.js';

export const MOBILE_PLATFORMS = ['ios', 'android'] as const;
export type MobilePlatform = (typeof MOBILE_PLATFORMS)[number];
export const MobilePlatformSchema = z.enum(MOBILE_PLATFORMS);

export const MOBILE_ALERT_CATEGORIES = [
  'inbox_sla',
  'inbox_message',
  'approval_pending',
  'ad_cpa_alert',
  'daily_briefing',
  'publish_failure',
] as const;
export type MobileAlertCategory = (typeof MOBILE_ALERT_CATEGORIES)[number];
export const MobileAlertCategorySchema = z.enum(MOBILE_ALERT_CATEGORIES);

const EXPO_PUSH_TOKEN_REGEX = /^Expo(?:nent)?PushToken\[[A-Za-z0-9_-]{1,200}\]$/;

/**
 * Validates internal team Expo push tokens while rejecting FCM/WebPush URLs,
 * empty tokens, whitespace, and CRLF/control characters.
 */
export const ExpoPushTokenSchema = z
  .string()
  .max(255)
  .regex(
    EXPO_PUSH_TOKEN_REGEX,
    'Token must be a valid ExponentPushToken[...] or ExpoPushToken[...] without whitespace'
  );
export type ExpoPushToken = z.infer<typeof ExpoPushTokenSchema>;

export const MobilePushRegisterSchema = z.object({
  expoPushToken: ExpoPushTokenSchema,
  platform: MobilePlatformSchema,
  deviceId: z.string().trim().min(1).max(160).optional(),
  deviceName: z.string().trim().min(1).max(120).optional(),
  appVersion: z.string().trim().min(1).max(40).optional(),
  alertCategories: z
    .array(MobileAlertCategorySchema)
    .min(1)
    .max(MOBILE_ALERT_CATEGORIES.length)
    .default([...MOBILE_ALERT_CATEGORIES]),
});
export type MobilePushRegisterInput = z.infer<typeof MobilePushRegisterSchema>;

export const MobilePushDispatchSchema = z.object({
  category: MobileAlertCategorySchema,
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(500),
  deepLinkPath: z
    .string()
    .trim()
    .regex(/^\/[a-zA-Z0-9/_-]*$/, 'deepLinkPath must be an internal app path')
    .max(240)
    .optional(),
  targetUserIds: z.array(z.string().trim().min(1).max(120)).max(200).optional(),
  targetRoles: z.array(WorkspaceRoleSchema).max(7).optional(),
  data: z.record(z.string().max(500)).optional(),
});
export type MobilePushDispatchInput = z.infer<typeof MobilePushDispatchSchema>;

export const MAILBOX_PROVIDERS = ['gmail_oauth', 'm365_oauth'] as const;
export type MailboxProvider = (typeof MAILBOX_PROVIDERS)[number];
export const MailboxProviderSchema = z.enum(MAILBOX_PROVIDERS);

const CUSTOM_APP_REDIRECT_REGEX = /^intelliviaai:\/\/[a-zA-Z0-9._~/-]+$/;

/**
 * Validates OAuth redirect URIs, permitting only public https: URLs
 * (without credentials, IP literals, internal hosts, or control chars)
 * or the explicit `intelliviaai://` mobile deep-link scheme.
 */
export function isValidMailboxRedirectUri(rawUri: string): boolean {
  if (!rawUri || rawUri.length > 2048) return false;
  if (/[\s\x00-\x1f\x7f]/.test(rawUri)) return false;

  if (rawUri.startsWith('intelliviaai://')) {
    return CUSTOM_APP_REDIRECT_REGEX.test(rawUri);
  }

  try {
    const parsed = new URL(rawUri);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    return isPublicHostname(parsed.hostname);
  } catch {
    return false;
  }
}

export const MailboxRedirectUriSchema = z
  .string()
  .max(2048)
  .refine(isValidMailboxRedirectUri, {
    message:
      'redirectUri must be a public https URL (no userinfo, IP literals, internal hosts, or CRLF) or intelliviaai:// deep link',
  });

export const MailboxConnectSchema = z.object({
  provider: MailboxProviderSchema,
  authorizationCode: z.string().trim().min(1).max(4096),
  redirectUri: MailboxRedirectUriSchema,
  emailAddress: z.string().trim().email().max(320).optional(),
  codeVerifier: z.string().trim().min(43).max(128).optional(),
  syncInbound: z.boolean().default(true),
  syncOutbound: z.boolean().default(true),
  labelFilter: z.string().trim().min(1).max(120).optional(),
});
export type MailboxConnectInput = z.infer<typeof MailboxConnectSchema>;

export const MailboxSyncTriggerSchema = z.object({
  maxMessages: z.number().int().min(1).max(200).default(50),
  fullResync: z.boolean().default(false),
  sinceCursor: z.string().trim().min(1).max(512).optional(),
});
export type MailboxSyncTriggerInput = z.infer<typeof MailboxSyncTriggerSchema>;

export interface RegionResidencyProfile {
  cloudRegion: string;
  residencyNote: string;
  timezoneDefault: string;
}

export const REGION_RESIDENCY_PROFILES: Record<DataRegion, RegionResidencyProfile> = {
  'uk-eu': {
    cloudRegion: 'eu-west-2',
    residencyNote: 'UK & EU GDPR-aligned regional cluster (London / Frankfurt)',
    timezoneDefault: 'Europe/London',
  },
  'us-ca': {
    cloudRegion: 'us-east-1',
    residencyNote: 'North America US/CA regional cluster (CCPA & CASL)',
    timezoneDefault: 'America/New_York',
  },
  'ap-au': {
    cloudRegion: 'ap-southeast-2',
    residencyNote: 'Asia-Pacific AU/NZ regional cluster (APPs & NZ Privacy Act)',
    timezoneDefault: 'Australia/Sydney',
  },
  in: {
    cloudRegion: 'ap-south-1',
    residencyNote: 'India DPDP-aligned regional cluster (Mumbai)',
    timezoneDefault: 'Asia/Kolkata',
  },
};

export const AGENCY_PAYOUT_PROVIDERS = ['stripe_connect', 'razorpay_route'] as const;
export type AgencyPayoutProvider = (typeof AGENCY_PAYOUT_PROVIDERS)[number];
export const AgencyPayoutProviderSchema = z.enum(AGENCY_PAYOUT_PROVIDERS);

const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

export const AgencyConnectedAccountCreateSchema = z
  .object({
    provider: AgencyPayoutProviderSchema,
    displayName: z.string().trim().min(1).max(160),
    contactEmail: z.string().trim().email().max(320),
    currency: SupportedCurrencySchema,
    externalAccountId: z.string().trim().min(3).max(160).optional(),
    defaultPlatformFeeBps: z.number().int().min(0).max(5000).default(1000),
    gstin: z.string().trim().toUpperCase().regex(GSTIN_REGEX, 'Invalid GSTIN format').optional(),
    dataRegion: DataRegionSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.provider === 'razorpay_route' && value.currency !== 'INR') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['currency'],
        message: 'razorpay_route connected accounts must use INR currency',
      });
    }
    if (value.provider === 'stripe_connect' && value.currency === 'INR') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['currency'],
        message: 'India INR agency payouts must use razorpay_route',
      });
    }
  });
export type AgencyConnectedAccountCreateInput = z.infer<typeof AgencyConnectedAccountCreateSchema>;

export const AgencySplitCheckoutSchema = z.object({
  connectedAccountId: z.string().trim().min(1).max(160),
  currency: SupportedCurrencySchema,
  totalAmountMinor: z.number().int().positive().max(1_000_000_000),
  platformFeeBps: z.number().int().min(0).max(5000),
  description: z.string().trim().min(1).max(300),
  customerEmail: z.string().trim().email().max(320).optional(),
  successUrl: httpUrlSchema.optional(),
  cancelUrl: httpUrlSchema.optional(),
  gstin: z.string().trim().toUpperCase().regex(GSTIN_REGEX, 'Invalid GSTIN format').optional(),
  idempotencyKey: z.string().trim().min(1).max(160).optional(),
});
export type AgencySplitCheckoutInput = z.infer<typeof AgencySplitCheckoutSchema>;

export interface AgencyFeeSplitResult {
  platformFeeMinor: number;
  merchantNetMinor: number;
}

/**
 * Computes exact integer minor-unit platform fee and merchant net amounts from
 * basis points (`0 <= platformFeeBps <= 5000`), conserving `totalAmountMinor`.
 */
export function splitAgencyFeeMinor(
  totalAmountMinor: number,
  platformFeeBps: number
): AgencyFeeSplitResult {
  if (!Number.isSafeInteger(totalAmountMinor) || totalAmountMinor < 0) {
    throw new RangeError('totalAmountMinor must be a non-negative safe integer');
  }
  if (!Number.isInteger(platformFeeBps) || platformFeeBps < 0 || platformFeeBps > 5000) {
    throw new RangeError('platformFeeBps must be an integer between 0 and 5000');
  }

  const rawFee = Math.round((totalAmountMinor * platformFeeBps) / 10_000);
  const platformFeeMinor = Math.min(totalAmountMinor, Math.max(0, rawFee));
  const merchantNetMinor = totalAmountMinor - platformFeeMinor;
  return { platformFeeMinor, merchantNetMinor };
}
