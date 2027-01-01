import { z } from 'zod';
import { AspectRatioSchema } from './catalog.js';
import { httpUrlSchema } from './common.js';

export const PUBLICATION_STATES = [
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'SCHEDULED',
  'DISPATCHING',
  'PROVIDER_ACCEPTED',
  'PUBLISHED',
  'PARTIAL',
  'DELIVERY_UNKNOWN',
  'FAILED',
] as const;

export type PublicationState = (typeof PUBLICATION_STATES)[number];
export const PublicationStateSchema = z.enum(PUBLICATION_STATES);

export const VALID_PUBLICATION_TRANSITIONS: Record<PublicationState, readonly PublicationState[]> = {
  DRAFT: ['PENDING_APPROVAL', 'APPROVED'],
  PENDING_APPROVAL: ['APPROVED', 'DRAFT'],
  APPROVED: ['SCHEDULED', 'DISPATCHING', 'DRAFT'],
  SCHEDULED: ['DISPATCHING', 'APPROVED', 'DRAFT'],
  DISPATCHING: ['PROVIDER_ACCEPTED', 'PUBLISHED', 'PARTIAL', 'DELIVERY_UNKNOWN', 'FAILED'],
  PROVIDER_ACCEPTED: ['PUBLISHED', 'PARTIAL', 'DELIVERY_UNKNOWN', 'FAILED'],
  PUBLISHED: [],
  PARTIAL: ['DISPATCHING', 'PUBLISHED', 'FAILED'],
  DELIVERY_UNKNOWN: ['PUBLISHED', 'PARTIAL', 'FAILED', 'DISPATCHING'],
  FAILED: ['DRAFT', 'SCHEDULED', 'DISPATCHING'],
};

export const SOCIAL_PROVIDERS = [
  'meta_fb',
  'meta_ig',
  'meta_threads',
  'linkedin',
  'google_business',
  'youtube',
  'tiktok',
  'x_twitter',
  'pinterest',
] as const;

export type SocialProvider = (typeof SOCIAL_PROVIDERS)[number];
export const SocialProviderSchema = z.enum(SOCIAL_PROVIDERS);

export const DIRECT_CHANNELS = ['whatsapp', 'email', 'sms', 'rcs', 'web_push'] as const;
export type DirectChannel = (typeof DIRECT_CHANNELS)[number];
export const DirectChannelSchema = z.enum(DIRECT_CHANNELS);

export const SocialTargetSchema = z.object({
  provider: SocialProviderSchema,
  integrationId: z.string().trim().min(1),
});

export const SocialPostCreateSchema = z.object({
  title: z.string().trim().max(200).optional(),
  caption: z.string().trim().min(1).max(5000),
  hashtags: z.array(z.string().trim().min(1)).max(30).default([]),
  mediaUrls: z.array(httpUrlSchema).max(20).default([]),
  aspectRatio: AspectRatioSchema.default('1:1'),
  targets: z.array(SocialTargetSchema).min(1),
  subjectId: z.string().trim().min(1).optional(),
  scheduledAt: z.string().datetime({ offset: true }).optional(),
  firstComment: z.string().trim().max(2200).optional(),
  isAiGenerated: z.boolean().default(false),
});
export type SocialPostCreateInput = z.infer<typeof SocialPostCreateSchema>;
