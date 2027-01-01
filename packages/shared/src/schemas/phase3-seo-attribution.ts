import { z } from 'zod';

export const SEO_PUBLISH_TARGETS = [
  'intellivia_blog',
  'wordpress',
  'webflow',
  'shopify_blog',
  'webhook',
] as const;
export type SeoPublishTarget = (typeof SEO_PUBLISH_TARGETS)[number];
export const SeoPublishTargetSchema = z.enum(SEO_PUBLISH_TARGETS);

export const SEO_SCHEMA_TYPES = ['Article', 'BlogPosting', 'FAQPage', 'HowTo', 'Product'] as const;
export type SeoSchemaType = (typeof SEO_SCHEMA_TYPES)[number];
export const SeoSchemaTypeSchema = z.enum(SEO_SCHEMA_TYPES);

export const SeoArticleCreateSchema = z.object({
  title: z.string().trim().min(1).max(200),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must be lowercase alphanumeric with hyphens')
    .min(2)
    .max(160),
  targetKeyword: z.string().trim().min(1).max(120),
  secondaryKeywords: z.array(z.string().trim().min(1).max(120)).max(20).default([]),
  metaDescription: z.string().trim().max(320).optional(),
  contentMarkdown: z.string().trim().min(1).max(100000),
  subjectId: z.string().trim().min(1).optional(),
  publishTargets: z.array(SeoPublishTargetSchema).min(1).default(['intellivia_blog']),
  schemaType: SeoSchemaTypeSchema.default('Article'),
  isAiGenerated: z.boolean().default(false),
  status: z.enum(['DRAFT', 'PUBLISHED']).default('DRAFT'),
});
export type SeoArticleCreateInput = z.infer<typeof SeoArticleCreateSchema>;

export const GbpReviewReplySchema = z.object({
  replyText: z.string().trim().min(1).max(4096),
  approved: z.literal(true).default(true),
  isAiGenerated: z.boolean().default(false),
});
export type GbpReviewReplyInput = z.infer<typeof GbpReviewReplySchema>;

export const ATTRIBUTION_MODELS = ['first_touch', 'last_touch', 'linear'] as const;
export type AttributionModel = (typeof ATTRIBUTION_MODELS)[number];
export const AttributionModelSchema = z.enum(ATTRIBUTION_MODELS);

export const AttributionQuerySchema = z.object({
  model: AttributionModelSchema.default('linear'),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  campaignId: z.string().trim().min(1).optional(),
  channel: z.string().trim().min(1).max(64).optional(),
});
export type AttributionQueryInput = z.infer<typeof AttributionQuerySchema>;

/**
 * Distributes an integer minor-unit conversion value evenly across `count` touchpoints,
 * adding +1 to the earliest `remainder` slots so `sum(result) === valueMinor`.
 */
export function splitLinearAttributionMinor(valueMinor: number, count: number): number[] {
  if (!Number.isInteger(valueMinor) || valueMinor < 0) {
    throw new RangeError('valueMinor must be a non-negative integer');
  }
  if (!Number.isInteger(count) || count < 0) {
    throw new RangeError('count must be a non-negative integer');
  }
  if (count === 0) {
    return [];
  }

  const base = Math.floor(valueMinor / count);
  const remainder = valueMinor % count;
  return Array.from({ length: count }, (_, idx) => base + (idx < remainder ? 1 : 0));
}
