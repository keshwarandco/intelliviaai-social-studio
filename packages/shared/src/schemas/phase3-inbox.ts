import { z } from 'zod';
import { httpUrlSchema } from './common.js';

export const INBOX_CHANNELS = [
  'whatsapp',
  'ig_dm',
  'fb_dm',
  'social_comment',
  'gbp_review',
  'email',
  'chatbot',
] as const;
export type InboxChannel = (typeof INBOX_CHANNELS)[number];
export const InboxChannelSchema = z.enum(INBOX_CHANNELS);

export const INBOX_THREAD_STATUSES = ['OPEN', 'SNOOZED', 'RESOLVED'] as const;
export type InboxThreadStatus = (typeof INBOX_THREAD_STATUSES)[number];
export const InboxThreadStatusSchema = z.enum(INBOX_THREAD_STATUSES);

export const InboxReplySchema = z.object({
  body: z.string().trim().min(1).max(10000),
  channel: InboxChannelSchema.optional(),
  subject: z.string().trim().min(1).max(300).optional(),
  mediaUrls: z.array(httpUrlSchema).max(10).default([]),
  isAiGenerated: z.boolean().default(false),
});
export type InboxReplyInput = z.infer<typeof InboxReplySchema>;

export const InboxNoteSchema = z.object({
  body: z.string().trim().min(1).max(5000),
  isInternal: z.literal(true).default(true),
  mentionedUserIds: z.array(z.string().trim().min(1)).max(20).default([]),
});
export type InboxNoteInput = z.infer<typeof InboxNoteSchema>;

export const InboundEmailWebhookSchema = z
  .object({
    to: z.string().trim().email().max(320),
    from: z.string().trim().email().max(320),
    fromName: z.string().trim().max(160).optional(),
    subject: z.string().trim().max(500).default(''),
    textBody: z.string().max(100000).optional(),
    htmlBody: z.string().max(200000).optional(),
    messageId: z.string().trim().min(1).max(320).optional(),
    inReplyTo: z.string().trim().max(320).optional(),
    receivedAt: z.string().datetime({ offset: true }).optional(),
  })
  .refine((value) => Boolean(value.textBody?.trim() || value.htmlBody?.trim()), {
    message: 'Inbound email must contain textBody or htmlBody',
  });
export type InboundEmailWebhookInput = z.infer<typeof InboundEmailWebhookSchema>;
