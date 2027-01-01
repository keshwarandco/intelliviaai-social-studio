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

const DANGEROUS_PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_CUSTOM_FIELDS_COUNT = 50;
const MAX_CUSTOM_FIELDS_BYTES = 32_768;

const RESERVED_LEAD_KEYS = new Set<string>([
  ...LEGACY_LEAD_STANDARD_KEYS,
  'submittedAt',
  'responseStatus',
  'customFields',
]);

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
  'responseStatus',
  'customFields',
]);

function emptyToUndefined(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  }
  return value;
}

const optionalTrimmedString = (maxLength = 200) =>
  z.preprocess(emptyToUndefined, z.string().max(maxLength).optional());

const optionalEmailSchema = z.preprocess(
  emptyToUndefined,
  z.string().email().max(320).optional()
);

const optionalValueSchema = z.preprocess(
  emptyToUndefined,
  z.union([z.number().finite(), z.string().max(120)]).optional()
);

const optionalUtmSchema = z.preprocess(
  emptyToUndefined,
  z
    .union([
      z.string().max(1000),
      z
        .record(z.unknown())
        .refine(
          (obj) => Object.keys(obj).length <= 20 && JSON.stringify(obj).length <= 4096,
          'utm metadata exceeds maximum allowed size'
        ),
    ])
    .optional()
);

const optionalCustomFieldsInputSchema = z.preprocess(
  (value) => (value === null ? undefined : value),
  z.record(z.unknown()).optional()
);

function foldCustomFields(
  raw: Record<string, unknown>,
  explicitCustomFields: Record<string, unknown> | undefined,
  reservedKeys: ReadonlySet<string>
): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  if (explicitCustomFields) {
    for (const [key, val] of Object.entries(explicitCustomFields)) {
      if (!DANGEROUS_PROTOTYPE_KEYS.has(key) && val !== undefined) {
        Object.defineProperty(result, key, {
          value: val,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    }
  }

  for (const [key, val] of Object.entries(raw)) {
    if (!reservedKeys.has(key) && !DANGEROUS_PROTOTYPE_KEYS.has(key) && val !== undefined) {
      Object.defineProperty(result, key, {
        value: val,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }

  return result;
}

function validateCustomFieldsBounds(
  customFields: Record<string, unknown>,
  ctx: z.RefinementCtx
): void {
  const keys = Object.keys(customFields);
  if (keys.length > MAX_CUSTOM_FIELDS_COUNT) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['customFields'],
      message: `customFields cannot exceed ${MAX_CUSTOM_FIELDS_COUNT} keys`,
    });
    return;
  }

  try {
    const serialized = JSON.stringify(customFields);
    if (serialized.length > MAX_CUSTOM_FIELDS_BYTES) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['customFields'],
        message: `customFields serialized payload cannot exceed ${MAX_CUSTOM_FIELDS_BYTES} bytes`,
      });
    }
  } catch {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['customFields'],
      message: 'customFields must be JSON-serializable',
    });
  }
}

const legacyLeadBaseSchema = z
  .object({
    contact: optionalTrimmedString(200),
    company: optionalTrimmedString(200),
    email: optionalEmailSchema,
    phone: optionalTrimmedString(60),
    budget: optionalTrimmedString(120),
    systemInterest: optionalTrimmedString(160),
    market: optionalTrimmedString(120),
    value: optionalValueSchema,
    source: optionalTrimmedString(120),
    location: optionalTrimmedString(200),
    flag: optionalTrimmedString(32),
    utm: optionalUtmSchema,
    role: optionalTrimmedString(120),
    brandAge: optionalTrimmedString(120),
    brandDesc: optionalTrimmedString(4000),
    holdingBack: optionalTrimmedString(4000),
    heardAbout: optionalTrimmedString(200),
    submittedAt: optionalTrimmedString(64),
    customFields: optionalCustomFieldsInputSchema,
  })
  .passthrough()
  .superRefine((raw, ctx) => {
    const folded = foldCustomFields(raw, raw.customFields, RESERVED_LEAD_KEYS);
    validateCustomFieldsBounds(folded, ctx);
  });

export const LegacyLeadCreateSchema = legacyLeadBaseSchema.transform((raw) => {
  const customFields = foldCustomFields(raw, raw.customFields, RESERVED_LEAD_KEYS);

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
    responseStatus: 'Awaiting Response' as const,
    submittedAt: raw.submittedAt ?? new Date().toISOString(),
    customFields,
  };
});

export type LegacyLeadCreateInput = z.input<typeof LegacyLeadCreateSchema>;
export type LegacyLeadParsed = z.infer<typeof LegacyLeadCreateSchema>;

export const LegacyLeadAdminUpdateSchema = z.object({
  responseStatus: z.enum(['Awaiting Response', 'Form Sent', 'Responded']).optional(),
  systemInterest: optionalTrimmedString(160),
  budget: optionalTrimmedString(120),
  value: optionalValueSchema,
  source: optionalTrimmedString(120),
  market: optionalTrimmedString(120),
});
export type LegacyLeadAdminUpdateInput = z.infer<typeof LegacyLeadAdminUpdateSchema>;

const legacyChatbotBaseSchema = z
  .object({
    contact: optionalTrimmedString(200),
    brandName: optionalTrimmedString(200),
    company: optionalTrimmedString(200),
    email: optionalEmailSchema,
    phone: optionalTrimmedString(60),
    stage: optionalTrimmedString(120),
    challenge: optionalTrimmedString(4000),
    market: optionalTrimmedString(120),
    budget: optionalTrimmedString(120),
    source: z.preprocess(
      emptyToUndefined,
      z.string().max(120).default('website-chatbot')
    ),
    transcript: z.preprocess(
      (value) => (value === null ? undefined : value),
      z
        .array(
          z.object({
            role: z.enum(['user', 'assistant', 'bot', 'system']),
            content: z.string().max(8000),
            timestamp: optionalTrimmedString(64),
          })
        )
        .max(100)
        .default([])
    ),
    submittedAt: optionalTrimmedString(64),
    customFields: optionalCustomFieldsInputSchema,
  })
  .passthrough()
  .superRefine((raw, ctx) => {
    const folded = foldCustomFields(raw, raw.customFields, RESERVED_CHATBOT_KEYS);
    validateCustomFieldsBounds(folded, ctx);
  });

export const LegacyChatbotLeadSchema = legacyChatbotBaseSchema.transform((raw) => {
  const customFields = foldCustomFields(raw, raw.customFields, RESERVED_CHATBOT_KEYS);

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
    responseStatus: 'Awaiting Response' as const,
    submittedAt: raw.submittedAt ?? new Date().toISOString(),
    customFields,
  };
});
export type LegacyChatbotLeadParsed = z.infer<typeof LegacyChatbotLeadSchema>;

export const LegacyChatEventSchema = z.object({
  opened: z.boolean().default(false),
  exchanges: z.number().int().min(0).max(500).default(0),
  leadCreated: z.boolean().default(false),
  referrer: optionalTrimmedString(1000),
  sessionId: optionalTrimmedString(160),
  timestamp: optionalTrimmedString(64),
});
export type LegacyChatEventInput = z.infer<typeof LegacyChatEventSchema>;

export const LegacyChatProxySchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().trim().min(1).max(8000),
      })
    )
    .min(1)
    .max(30),
  sessionId: optionalTrimmedString(160),
});
export type LegacyChatProxyInput = z.infer<typeof LegacyChatProxySchema>;

export const LegacySubmissionSchema = z.object({
  formId: z.string().trim().min(1).max(120),
  token: optionalTrimmedString(200),
  leadId: optionalTrimmedString(120),
  answers: z
    .record(z.unknown())
    .refine(
      (answers) => Object.keys(answers).length <= 100 && JSON.stringify(answers).length <= 65_536,
      'Submission answers exceed maximum allowed size'
    ),
  submittedAt: optionalTrimmedString(64),
});
export type LegacySubmissionInput = z.infer<typeof LegacySubmissionSchema>;
