import { z } from 'zod';

export const LEGACY_LEAD_STANDARD_KEYS = [
  'contact',
  'company',
  'email',
  'phone',
  'budget',
  'systemInterest',
  'market',
  'value',
  'source',
  'location',
  'flag',
  'utm',
  'role',
  'brandAge',
  'brandDesc',
  'holdingBack',
  'heardAbout',
] as const;

const RESERVED_LEAD_KEYS = new Set<string>([
  ...LEGACY_LEAD_STANDARD_KEYS,
  'submittedAt',
  'responseStatus',
  'customFields',
]);

const legacyLeadBaseSchema = z
  .object({
    contact: z.string().trim().optional(),
    company: z.string().trim().optional(),
    email: z.string().trim().email().optional(),
    phone: z.string().trim().optional(),
    budget: z.string().trim().optional(),
    systemInterest: z.string().trim().optional(),
    market: z.string().trim().optional(),
    value: z.union([z.number(), z.string()]).optional(),
    source: z.string().trim().optional(),
    location: z.string().trim().optional(),
    flag: z.string().trim().optional(),
    utm: z.union([z.string(), z.record(z.unknown())]).optional(),
    role: z.string().trim().optional(),
    brandAge: z.string().trim().optional(),
    brandDesc: z.string().trim().optional(),
    holdingBack: z.string().trim().optional(),
    heardAbout: z.string().trim().optional(),
    responseStatus: z.string().trim().optional(),
    submittedAt: z.string().trim().optional(),
    customFields: z.record(z.unknown()).optional(),
  })
  .passthrough();

export const LegacyLeadCreateSchema = legacyLeadBaseSchema.transform((raw) => {
  const extraFields: Record<string, unknown> = {
    ...(raw.customFields ?? {}),
  };

  for (const [key, val] of Object.entries(raw)) {
    if (!RESERVED_LEAD_KEYS.has(key) && val !== undefined) {
      extraFields[key] = val;
    }
  }

  return {
    contact: raw.contact,
    company: raw.company,
    email: raw.email,
    phone: raw.phone,
    budget: raw.budget,
    systemInterest: raw.systemInterest,
    market: raw.market,
    value: raw.value,
    source: raw.source,
    location: raw.location,
    flag: raw.flag,
    utm: raw.utm,
    role: raw.role,
    brandAge: raw.brandAge,
    brandDesc: raw.brandDesc,
    holdingBack: raw.holdingBack,
    heardAbout: raw.heardAbout,
    responseStatus: raw.responseStatus,
    submittedAt: raw.submittedAt ?? new Date().toISOString(),
    customFields: extraFields,
  };
});

export type LegacyLeadCreateInput = z.input<typeof LegacyLeadCreateSchema>;
export type LegacyLeadParsed = z.infer<typeof LegacyLeadCreateSchema>;

const legacyChatbotBaseSchema = z
  .object({
    contact: z.string().trim().optional(),
    brandName: z.string().trim().optional(),
    company: z.string().trim().optional(),
    email: z.string().trim().email().optional(),
    phone: z.string().trim().optional(),
    stage: z.string().trim().optional(),
    challenge: z.string().trim().optional(),
    market: z.string().trim().optional(),
    budget: z.string().trim().optional(),
    source: z.string().trim().default('website-chatbot'),
    transcript: z
      .array(
        z.object({
          role: z.enum(['user', 'assistant', 'bot', 'system']),
          content: z.string().max(8000),
          timestamp: z.string().optional(),
        })
      )
      .max(100)
      .default([]),
    submittedAt: z.string().trim().optional(),
    customFields: z.record(z.unknown()).optional(),
  })
  .passthrough();

const RESERVED_CHATBOT_KEYS = new Set<string>([
  'contact',
  'brandName',
  'company',
  'email',
  'phone',
  'stage',
  'challenge',
  'market',
  'budget',
  'source',
  'transcript',
  'submittedAt',
  'customFields',
]);

export const LegacyChatbotLeadSchema = legacyChatbotBaseSchema.transform((raw) => {
  const extraFields: Record<string, unknown> = {
    ...(raw.customFields ?? {}),
  };

  for (const [key, val] of Object.entries(raw)) {
    if (!RESERVED_CHATBOT_KEYS.has(key) && val !== undefined) {
      extraFields[key] = val;
    }
  }

  return {
    contact: raw.contact,
    company: raw.company ?? raw.brandName,
    brandName: raw.brandName ?? raw.company,
    email: raw.email,
    phone: raw.phone,
    stage: raw.stage,
    challenge: raw.challenge,
    market: raw.market,
    budget: raw.budget,
    source: raw.source,
    transcript: raw.transcript,
    submittedAt: raw.submittedAt ?? new Date().toISOString(),
    customFields: extraFields,
  };
});
export type LegacyChatbotLeadParsed = z.infer<typeof LegacyChatbotLeadSchema>;

export const LegacyChatEventSchema = z.object({
  opened: z.boolean().default(false),
  exchanges: z.number().int().min(0).max(500).default(0),
  leadCreated: z.boolean().default(false),
  referrer: z.string().trim().max(1000).optional(),
  sessionId: z.string().trim().max(160).optional(),
  timestamp: z.string().trim().optional(),
});
export type LegacyChatEventInput = z.infer<typeof LegacyChatEventSchema>;

export const LegacyChatProxySchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(['system', 'user', 'assistant']),
        content: z.string().trim().min(1).max(8000),
      })
    )
    .min(1)
    .max(30),
  sessionId: z.string().trim().max(160).optional(),
});
export type LegacyChatProxyInput = z.infer<typeof LegacyChatProxySchema>;

export const LegacySubmissionSchema = z.object({
  formId: z.string().trim().min(1),
  token: z.string().trim().optional(),
  leadId: z.string().trim().optional(),
  answers: z.record(z.unknown()),
  submittedAt: z.string().trim().optional(),
});
export type LegacySubmissionInput = z.infer<typeof LegacySubmissionSchema>;
