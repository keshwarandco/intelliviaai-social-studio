import { z } from 'zod';
import {
  DIRECT_CHANNELS,
  DirectChannelSchema,
  TargetCountrySchema,
  httpUrlSchema,
  type ConsentModel,
  type DirectChannel,
} from '@intellivia/shared';
import {
  CONSENT_CHANNELS,
  CONSENT_MODELS,
  CONSENT_TYPES,
} from '../../models/consent-record.model.js';

export const ImportContactItemSchema = z
  .object({
    email: z.string().trim().email().max(320).toLowerCase().optional(),
    phone: z.string().trim().min(4).max(40).optional(),
    firstName: z.string().trim().max(120).optional(),
    lastName: z.string().trim().max(120).optional(),
    country: TargetCountrySchema.optional(),
    timezone: z.string().trim().max(100).optional(),
    smsOptIn: z.boolean().optional(),
    emailOptIn: z.boolean().optional(),
    whatsappOptIn: z.boolean().optional(),
    rcsOptIn: z.boolean().optional(),
    webPushOptIn: z.boolean().optional(),
    suppressedChannels: z.array(DirectChannelSchema).max(DIRECT_CHANNELS.length).optional(),
    caslConsentType: z.enum(['express', 'implied']).optional(),
    caslConsentedAt: z.string().datetime().optional(),
    tags: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
    source: z.string().trim().max(200).optional(),
  })
  .refine((item) => Boolean(item.email || item.phone), {
    message: 'Each contact must provide at least an email or phone',
  });

export type ImportContactItem = z.infer<typeof ImportContactItemSchema>;

export const ImportContactsSchema = z.object({
  contacts: z.array(ImportContactItemSchema).min(1).max(500),
});

export const RecordConsentSchema = z
  .object({
    channel: z.enum(CONSENT_CHANNELS),
    consentType: z.enum(CONSENT_TYPES),
    granted: z.boolean(),
    purpose: z.string().trim().min(1).max(500),
    source: z.string().trim().min(1).max(200),
    consentModel: z.enum(CONSENT_MODELS).optional(),
    grantedAt: z.string().datetime().optional(),
    expiresAt: z.string().datetime().optional(),
    evidence: z
      .object({
        ipAddress: z.string().trim().max(128).optional(),
        userAgent: z.string().trim().max(512).optional(),
        formUrl: httpUrlSchema.optional(),
        textSnapshot: z.string().trim().max(2000).optional(),
      })
      .optional(),
  })
  .refine((value) => !(value.consentType === 'withdrawn' && value.granted), {
    message: 'Withdrawn consent cannot have granted=true',
  });

export const DsarRequestSchema = z
  .object({
    contactId: z.string().trim().min(1).optional(),
    email: z.string().trim().email().max(320).toLowerCase().optional(),
    requestedBy: z.string().trim().min(1).max(320).optional(),
    notes: z.string().trim().max(2000).optional(),
  })
  .refine((value) => Boolean(value.contactId || value.email), {
    message: 'Provide either contactId or email',
  });

const DSAR_SLA_DAYS: Record<ConsentModel, number> = {
  GDPR: 30,
  DPDP: 30,
  CASL: 30,
  APPs: 30,
  NZ_PRIVACY: 30,
  CCPA: 45,
};

const ONE_DAY_MS = 86_400_000;
const DIRECT_CHANNEL_SET = new Set<string>(DIRECT_CHANNELS);

export function getDsarDueDate(consentModel: ConsentModel, requestedAt: Date): Date {
  return new Date(requestedAt.getTime() + (DSAR_SLA_DAYS[consentModel] ?? 30) * ONE_DAY_MS);
}

export function anonymizedEmailForContact(contactId: string): string {
  return `erased-${contactId}@redacted.invalid`;
}

export function unionUnique<T extends string>(a: readonly T[], b: readonly T[]): T[] {
  return Array.from(new Set([...a, ...b]));
}

export function isDirectChannel(channel: string): channel is DirectChannel {
  return DIRECT_CHANNEL_SET.has(channel);
}
