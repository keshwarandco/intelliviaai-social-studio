import { z } from 'zod';
import { httpUrlSchema } from './common.js';

export const FUNNEL_BLOCK_TYPES = [
  'hero',
  'lead_form',
  'booking_calendar',
  'testimonials',
  'faq',
  'pricing',
  'cta',
  'video',
] as const;
export type FunnelBlockType = (typeof FUNNEL_BLOCK_TYPES)[number];
export const FunnelBlockTypeSchema = z.enum(FUNNEL_BLOCK_TYPES);

export const FunnelBlockSchema = z.object({
  id: z.string().trim().min(1).max(80),
  type: FunnelBlockTypeSchema,
  props: z.record(z.unknown()).default({}),
});
export type FunnelBlockInput = z.infer<typeof FunnelBlockSchema>;

export const FunnelCreateSchema = z.object({
  name: z.string().trim().min(1).max(200),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must be lowercase alphanumeric with hyphens')
    .min(2)
    .max(120),
  subjectId: z.string().trim().min(1).optional(),
  blocks: z.array(FunnelBlockSchema).min(1).max(50),
  metaPixelId: z.string().trim().max(64).optional(),
  ga4MeasurementId: z.string().trim().max(64).optional(),
  turnstileEnabled: z.boolean().default(true),
  gdprConsentRequired: z.boolean().default(true),
  customDomainId: z.string().trim().min(1).optional(),
  status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']).default('DRAFT'),
});
export type FunnelCreateInput = z.infer<typeof FunnelCreateSchema>;

export const ShortLinkCreateSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_-]{3,64}$/, 'Short link code must be 3-64 URL-safe characters')
    .optional(),
  destinationUrl: httpUrlSchema,
  title: z.string().trim().max(160).optional(),
  utmSource: z.string().trim().max(100).optional(),
  utmMedium: z.string().trim().max(100).optional(),
  utmCampaign: z.string().trim().max(120).optional(),
  adCampaignId: z.string().trim().min(1).optional(),
  funnelId: z.string().trim().min(1).optional(),
});
export type ShortLinkCreateInput = z.infer<typeof ShortLinkCreateSchema>;

export const CUSTOM_DOMAIN_PROVIDERS = ['cloudflare_saas', 'vercel'] as const;
export type CustomDomainProvider = (typeof CUSTOM_DOMAIN_PROVIDERS)[number];
export const CustomDomainProviderSchema = z.enum(CUSTOM_DOMAIN_PROVIDERS);

export const CUSTOM_DOMAIN_PURPOSES = ['funnel', 'portal', 'blog'] as const;
export type CustomDomainPurpose = (typeof CUSTOM_DOMAIN_PURPOSES)[number];
export const CustomDomainPurposeSchema = z.enum(CUSTOM_DOMAIN_PURPOSES);

const RESERVED_LOCAL_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.arpa',
  '.lan',
  '.home',
  '.corp',
  '.intranet',
] as const;

/**
 * Validates custom CNAME hostnames against SSRF, host-header injection,
 * internal/reserved TLDs, IPv4/IPv6 literals, and intelliviaai.com spoofing.
 */
export function isValidCustomDomainHost(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase();
  if (!host || host.length > 253) return false;
  if (/[\s\x00-\x1f\x7f:/\\?#@[\]]/.test(host)) return false;
  if (host === 'localhost' || host === 'intelliviaai.com' || host.endsWith('.intelliviaai.com')) {
    return false;
  }
  if (RESERVED_LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return false;
  }
  // Reject dotted-quad IPv4 literals (and decimal/hex single-label forms caught below)
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    return false;
  }

  const labels = host.split('.');
  if (labels.length < 2) return false;

  for (const label of labels) {
    if (label.length < 1 || label.length > 63) return false;
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) return false;
  }

  const tld = labels[labels.length - 1] ?? '';
  return /^[a-z]{2,63}$/.test(tld) || /^xn--[a-z0-9]{2,59}$/.test(tld);
}

export const CustomDomainCreateSchema = z.object({
  hostname: z
    .string()
    .trim()
    .toLowerCase()
    .refine(isValidCustomDomainHost, {
      message: 'Hostname must be a valid public CNAME domain (no IPs, ports, paths, internal hosts, or intelliviaai.com)',
    }),
  purpose: CustomDomainPurposeSchema.default('funnel'),
  provider: CustomDomainProviderSchema.default('cloudflare_saas'),
  targetFunnelId: z.string().trim().min(1).optional(),
});
export type CustomDomainCreateInput = z.infer<typeof CustomDomainCreateSchema>;

export const WebPushSubscribeSchema = z.object({
  endpoint: httpUrlSchema,
  keys: z.object({
    p256dh: z.string().trim().min(16).max(512),
    auth: z.string().trim().min(8).max(256),
  }),
  expirationTime: z.number().nullable().optional(),
  funnelId: z.string().trim().min(1).optional(),
  contactId: z.string().trim().min(1).optional(),
  consentGranted: z.literal(true),
});
export type WebPushSubscribeInput = z.infer<typeof WebPushSubscribeSchema>;

export const WebPushBroadcastSchema = z.object({
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(500),
  clickUrl: httpUrlSchema.optional(),
  iconUrl: httpUrlSchema.optional(),
  funnelId: z.string().trim().min(1).optional(),
  tag: z.string().trim().max(80).optional(),
});
export type WebPushBroadcastInput = z.infer<typeof WebPushBroadcastSchema>;
