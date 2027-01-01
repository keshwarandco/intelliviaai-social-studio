import { z } from 'zod';
import { IndustryPackIdSchema } from '../constants/industry-packs.js';
import { SupportedCurrencySchema } from '../constants/markets.js';
import { httpUrlSchema } from './common.js';

export const SUBJECT_TYPES = [
  'product',
  'service',
  'profession_consultation',
  'course_event',
  'saas_plan',
  'property',
  'brand_story',
] as const;
export type MarketingSubjectType = (typeof SUBJECT_TYPES)[number];
export const MarketingSubjectTypeSchema = z.enum(SUBJECT_TYPES);

export const BRAND_TONES = [
  'authoritative',
  'warm',
  'luxury',
  'playful',
  'clinical',
  'hinglish_conversational',
] as const;
export type BrandTone = (typeof BRAND_TONES)[number];
export const BrandToneSchema = z.enum(BRAND_TONES);

export const ASPECT_RATIOS = ['1:1', '4:5', '9:16', '16:9'] as const;
export type AspectRatio = (typeof ASPECT_RATIOS)[number];
export const AspectRatioSchema = z.enum(ASPECT_RATIOS);

export const BrandKitInputSchema = z.object({
  brandName: z.string().trim().min(1).max(160),
  primaryColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Hex color like #0F172A required').default('#0F172A'),
  secondaryColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
  accentColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
  lightLogoUrl: httpUrlSchema.optional(),
  darkLogoUrl: httpUrlSchema.optional(),
  headingFont: z.string().trim().max(80).optional(),
  bodyFont: z.string().trim().max(80).optional(),
  watermarkEnabled: z.boolean().default(false),
  defaultAspectRatios: z.array(AspectRatioSchema).min(1).default(['1:1', '4:5']),
  tone: BrandToneSchema.default('authoritative'),
  targetAudiences: z.array(z.string().trim().min(1)).default([]),
  valuePropositions: z.array(z.string().trim().min(1)).default([]),
  proofPoints: z.array(z.string().trim().min(1)).default([]),
  ctaStyles: z.array(z.string().trim().min(1)).default([]),
  prohibitedClaims: z.array(z.string().trim().min(1)).default([]),
  mandatoryDisclaimers: z.array(z.string().trim().min(1)).default([]),
  aiDisclosureEnabled: z.boolean().default(false),
  primaryLanguage: z.string().trim().min(2).max(16).default('en-GB'),
  spellingVariant: z.enum(['en-GB', 'en-US']).default('en-GB'),
  currency: SupportedCurrencySchema.default('GBP'),
  industryPackId: IndustryPackIdSchema.optional(),
});
export type BrandKitInput = z.infer<typeof BrandKitInputSchema>;

export const SubjectPricingSchema = z.object({
  amount: z.number().nonnegative(),
  currency: SupportedCurrencySchema,
  billingPeriod: z.enum(['one_time', 'monthly', 'annual', 'per_session']).default('one_time'),
  discountLabel: z.string().trim().max(80).optional(),
});

export const MarketingSubjectInputSchema = z.object({
  subjectType: MarketingSubjectTypeSchema,
  title: z.string().trim().min(1).max(200),
  subtitle: z.string().trim().max(300).optional(),
  description: z.string().trim().max(4000).optional(),
  category: z.string().trim().max(120).optional(),
  pricing: SubjectPricingSchema.optional(),
  landingUrl: httpUrlSchema.optional(),
  bookingUrl: httpUrlSchema.optional(),
  mediaAssets: z.array(httpUrlSchema).max(50).default([]),
  attributes: z.record(z.unknown()).default({}),
  complianceFacts: z.array(z.string().trim().min(1)).default([]),
  status: z.enum(['active', 'draft', 'archived']).default('active'),
});
export type MarketingSubjectInput = z.infer<typeof MarketingSubjectInputSchema>;
