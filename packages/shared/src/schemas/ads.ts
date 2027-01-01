import { z } from 'zod';
import { SupportedCurrencySchema, TargetCountrySchema } from '../constants/markets.js';
import { AspectRatioSchema } from './catalog.js';
import { httpUrlSchema } from './common.js';

export const AD_PLATFORMS = ['meta_ads', 'google_ads', 'linkedin_ads', 'tiktok_ads'] as const;
export type AdPlatform = (typeof AD_PLATFORMS)[number];
export const AdPlatformSchema = z.enum(AD_PLATFORMS);

export const CAMPAIGN_OBJECTIVES = [
  'AWARENESS',
  'TRAFFIC',
  'ENGAGEMENT',
  'LEAD_GENERATION',
  'SALES_CONVERSIONS',
] as const;
export type CampaignObjective = (typeof CAMPAIGN_OBJECTIVES)[number];
export const CampaignObjectiveSchema = z.enum(CAMPAIGN_OBJECTIVES);

export const AD_CAMPAIGN_STATUSES = [
  'DRAFT',
  'LAUNCH_QUEUED',
  'ACTIVE',
  'PAUSED',
  'AUTO_PAUSED_CPA',
  'COMPLETED',
  'FAILED',
] as const;
export type AdCampaignStatus = (typeof AD_CAMPAIGN_STATUSES)[number];
export const AdCampaignStatusSchema = z.enum(AD_CAMPAIGN_STATUSES);

export const CONVERSION_SOURCES = [
  'funnel_booking',
  'checkout_payment',
  'crm_webhook',
  'lead_form',
  'manual_import',
  'api',
] as const;
export type ConversionSource = (typeof CONVERSION_SOURCES)[number];
export const ConversionSourceSchema = z.enum(CONVERSION_SOURCES);

export const CAPI_DESTINATIONS = ['meta_capi', 'google_enhanced_conversions'] as const;
export type CapiDestination = (typeof CAPI_DESTINATIONS)[number];
export const CapiDestinationSchema = z.enum(CAPI_DESTINATIONS);

export const AdTargetingSchema = z.object({
  ageMin: z.number().int().min(13).max(65).optional(),
  ageMax: z.number().int().min(18).max(65).optional(),
  interests: z.array(z.string().trim().min(1).max(120)).max(50).default([]),
  keywords: z.array(z.string().trim().min(1).max(120)).max(50).default([]),
  lookalikeAudienceId: z.string().trim().min(1).max(160).optional(),
});
export type AdTargetingInput = z.infer<typeof AdTargetingSchema>;

export const AdCreativeSchema = z.object({
  headline: z.string().trim().min(1).max(160).optional(),
  primaryText: z.string().trim().min(1).max(2000).optional(),
  description: z.string().trim().min(1).max(500).optional(),
  mediaUrl: httpUrlSchema.optional(),
  callToAction: z.string().trim().min(1).max(60).optional(),
  landingUrl: httpUrlSchema.optional(),
});
export type AdCreativeInput = z.infer<typeof AdCreativeSchema>;

export const AdCampaignCreateSchema = z.object({
  platform: AdPlatformSchema,
  integrationId: z.string().trim().min(1).optional(),
  subjectId: z.string().trim().min(1).optional(),
  name: z.string().trim().min(1).max(200),
  objective: CampaignObjectiveSchema,
  currency: SupportedCurrencySchema,
  dailyBudgetMinor: z.number().int().positive(),
  lifetimeBudgetMinor: z.number().int().positive().optional(),
  maxCpaMinor: z.number().int().positive().optional(),
  targetCountries: z.array(TargetCountrySchema).min(1).max(20),
  targeting: AdTargetingSchema.optional(),
  creative: AdCreativeSchema.optional(),
  startAt: z.string().datetime({ offset: true }).optional(),
  endAt: z.string().datetime({ offset: true }).optional(),
});
export type AdCampaignCreateInput = z.infer<typeof AdCampaignCreateSchema>;

export const BoostPostSchema = z.object({
  socialPostId: z.string().trim().min(1),
  platform: AdPlatformSchema,
  integrationId: z.string().trim().min(1).optional(),
  name: z.string().trim().min(1).max(200).optional(),
  objective: CampaignObjectiveSchema.default('ENGAGEMENT'),
  currency: SupportedCurrencySchema,
  dailyBudgetMinor: z.number().int().positive(),
  lifetimeBudgetMinor: z.number().int().positive().optional(),
  maxCpaMinor: z.number().int().positive().optional(),
  durationDays: z.number().int().min(1).max(90).default(7),
  targetCountries: z.array(TargetCountrySchema).min(1).max(20),
  targeting: AdTargetingSchema.optional(),
});
export type BoostPostInput = z.infer<typeof BoostPostSchema>;

export const AdCampaignStatusPatchSchema = z.object({
  status: z.enum(['ACTIVE', 'PAUSED']),
  reason: z.string().trim().max(500).optional(),
});
export type AdCampaignStatusPatchInput = z.infer<typeof AdCampaignStatusPatchSchema>;

export const ConversionEventCreateSchema = z.object({
  idempotencyKey: z.string().trim().min(1).max(256),
  source: ConversionSourceSchema.default('api'),
  eventName: z.string().trim().min(1).max(120),
  eventTimeUnix: z.number().int().positive().optional(),
  valueMinor: z.number().int().nonnegative().optional(),
  currency: SupportedCurrencySchema.optional(),
  contactId: z.string().trim().min(1).optional(),
  adCampaignId: z.string().trim().min(1).optional(),
  email: z.string().trim().email().max(320).optional(),
  phone: z.string().trim().min(5).max(32).optional(),
  firstName: z.string().trim().min(1).max(120).optional(),
  lastName: z.string().trim().min(1).max(120).optional(),
  country: TargetCountrySchema.optional(),
  fbp: z.string().trim().max(256).optional(),
  fbc: z.string().trim().max(256).optional(),
  gclid: z.string().trim().max(256).optional(),
  eventSourceUrl: httpUrlSchema.optional(),
  destinations: z.array(CapiDestinationSchema).min(1).optional(),
});
export type ConversionEventCreateInput = z.infer<typeof ConversionEventCreateSchema>;

export const RUNWAY_VIDEO_RATIOS = ['9:16', '16:9', '1:1'] as const;
export type RunwayVideoRatio = (typeof RUNWAY_VIDEO_RATIOS)[number];
export const RunwayVideoRatioSchema = z.enum(RUNWAY_VIDEO_RATIOS);

export const RunwayVideoRequestSchema = z.object({
  subjectId: z.string().trim().min(1).optional(),
  imageUrl: httpUrlSchema,
  prompt: z.string().trim().min(1).max(1000),
  durationSec: z.union([z.literal(5), z.literal(10)]).default(5),
  ratio: RunwayVideoRatioSchema.default('9:16'),
});
export type RunwayVideoRequestInput = z.infer<typeof RunwayVideoRequestSchema>;

export const MultiRatioCreativeSchema = z.object({
  subjectId: z.string().trim().min(1).optional(),
  headline: z.string().trim().min(1).max(160).optional(),
  subhead: z.string().trim().min(1).max(280).optional(),
  ratios: z.array(AspectRatioSchema).min(1).max(4).default(['1:1', '4:5', '9:16', '16:9']),
});
export type MultiRatioCreativeInput = z.infer<typeof MultiRatioCreativeSchema>;
