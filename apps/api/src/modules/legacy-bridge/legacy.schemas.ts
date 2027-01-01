import { z } from 'zod';
import {
  LegacyLeadAdminUpdateSchema,
  httpUrlSchema,
} from '@intellivia/shared';

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function sanitizePlainObject<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizePlainObject(item)) as unknown as T;
  }
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (DANGEROUS_KEYS.has(k)) continue;
      Object.defineProperty(out, k, {
        value: sanitizePlainObject(v),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out as T;
  }
  return value;
}

export function checkHoneypotAndStrip(rawBody: unknown): {
  tripped: boolean;
  sanitizedBody: unknown;
} {
  if (typeof rawBody !== 'object' || rawBody === null || Array.isArray(rawBody)) {
    return { tripped: false, sanitizedBody: rawBody };
  }
  const record = rawBody as Record<string, unknown>;
  const trap = record.company_website;
  if (typeof trap === 'string' && trap.trim().length > 0) {
    return { tripped: true, sanitizedBody: rawBody };
  }
  if (Object.prototype.hasOwnProperty.call(record, 'company_website')) {
    const copy: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      if (k === 'company_website' || DANGEROUS_KEYS.has(k)) continue;
      copy[k] = v;
    }
    return { tripped: false, sanitizedBody: copy };
  }
  return { tripped: false, sanitizedBody: rawBody };
}

export const LegacyLoginBodySchema = z.object({
  email: z.string().trim().email().toLowerCase().optional(),
  password: z.string().min(1).max(128),
});

export const LegacyLeadPutSchema = LegacyLeadAdminUpdateSchema.extend({
  status: z.enum(['lead', 'client', 'archived']).optional(),
  contact: z.string().trim().min(1).max(200).optional(),
  company: z.string().trim().min(1).max(200).optional(),
  email: z.string().trim().email().max(320).optional(),
  phone: z.string().trim().max(60).optional(),
  notes: z.string().max(4000).optional(),
});

export const LegacyBlogCreateSchema = z
  .object({
    id: z.string().trim().min(1).max(120).optional(),
    title: z.string().trim().min(1).max(300),
    slug: z.string().trim().min(1).max(240).optional(),
    excerpt: z.string().max(1000).optional(),
    content: z.string().max(100_000).optional(),
    category: z.string().trim().max(120).optional(),
    tags: z.array(z.string().trim().max(80)).max(30).optional(),
    author: z.string().trim().max(120).optional(),
    coverImage: httpUrlSchema.optional(),
    image: httpUrlSchema.optional(),
    status: z.enum(['draft', 'published', 'archived']).default('draft'),
    publishedAt: z.string().trim().max(64).optional(),
    readTime: z.string().trim().max(60).optional(),
  })
  .passthrough();

export const LegacyBlogUpdateSchema = LegacyBlogCreateSchema.partial();

export const LegacyPortfolioCreateSchema = z
  .object({
    id: z.string().trim().min(1).max(120).optional(),
    title: z.string().trim().min(1).max(300),
    slug: z.string().trim().min(1).max(240).optional(),
    client: z.string().trim().max(200).optional(),
    industry: z.string().trim().max(120).optional(),
    summary: z.string().max(2000).optional(),
    description: z.string().max(40_000).optional(),
    results: z.union([z.string().max(4000), z.array(z.unknown()).max(50), z.record(z.unknown())]).optional(),
    metrics: z.union([z.array(z.unknown()).max(50), z.record(z.unknown())]).optional(),
    services: z.array(z.string().trim().max(120)).max(30).optional(),
    image: httpUrlSchema.optional(),
    url: httpUrlSchema.optional(),
    status: z.enum(['draft', 'published', 'archived']).default('draft'),
    featured: z.boolean().optional(),
  })
  .passthrough();

export const LegacyPortfolioUpdateSchema = LegacyPortfolioCreateSchema.partial();

export const LegacyFormCreateSchema = z
  .object({
    id: z.string().trim().min(1).max(120).optional(),
    title: z.string().trim().min(1).max(240).optional(),
    name: z.string().trim().min(1).max(240).optional(),
    description: z.string().max(2000).optional(),
    type: z.string().trim().max(60).optional(),
    status: z.enum(['active', 'draft', 'archived']).default('active'),
    leadId: z.string().trim().max(120).optional(),
    clientId: z.string().trim().max(120).optional(),
    fields: z.array(z.record(z.unknown())).max(100).default([]),
    settings: z
      .object({
        linkedRecord: z
          .object({
            mapping: z.record(z.string().trim().min(1).max(120)).optional(),
          })
          .passthrough()
          .optional(),
      })
      .passthrough()
      .default({}),
  })
  .passthrough()
  .refine((data) => Boolean(data.title || data.name), {
    message: 'Either title or name is required',
  });

export const LegacyFormUpdateSchema = z
  .object({
    title: z.string().trim().min(1).max(240).optional(),
    name: z.string().trim().min(1).max(240).optional(),
    description: z.string().max(2000).optional(),
    type: z.string().trim().max(60).optional(),
    status: z.enum(['active', 'draft', 'archived']).optional(),
    leadId: z.string().trim().max(120).optional(),
    clientId: z.string().trim().max(120).optional(),
    fields: z.array(z.record(z.unknown())).max(100).optional(),
    settings: z.record(z.unknown()).optional(),
  })
  .passthrough();

export const LegacyTemplateCreateSchema = z
  .object({
    id: z.string().trim().min(1).max(120).optional(),
    name: z.string().trim().min(1).max(200),
    category: z.string().trim().max(100).optional(),
    channel: z.string().trim().max(60).optional(),
    subject: z.string().max(500).default(''),
    body: z.string().max(50_000).default(''),
    variables: z.array(z.string().trim().max(80)).max(50).optional(),
    isDefault: z.boolean().default(false),
    status: z.string().trim().max(60).optional(),
  })
  .passthrough();

export const LegacyTemplateUpdateSchema = LegacyTemplateCreateSchema.partial();

export const LegacyTemplatePreviewSchema = z.object({
  leadId: z.string().trim().max(120).optional(),
  clientId: z.string().trim().max(120).optional(),
  intakeToken: z.string().trim().max(200).optional(),
  onboardingToken: z.string().trim().max(200).optional(),
  intakeFormLink: httpUrlSchema.optional(),
  onboardingFormLink: httpUrlSchema.optional(),
  senderName: z.string().trim().max(120).optional(),
  senderEmail: z.string().trim().email().max(320).optional(),
  firstName: z.string().trim().max(120).optional(),
  fullName: z.string().trim().max(200).optional(),
  email: z.string().trim().email().max(320).optional(),
  brandName: z.string().trim().max(200).optional(),
  market: z.string().trim().max(120).optional(),
  serviceInterest: z.string().trim().max(160).optional(),
  budgetRange: z.string().trim().max(120).optional(),
  session: z
    .object({
      date: z.string().trim().max(80).optional(),
      time: z.string().trim().max(80).optional(),
      duration: z.string().trim().max(80).optional(),
      link: httpUrlSchema.optional(),
    })
    .optional(),
});

export const LegacyNotificationUpdateSchema = z.object({
  read: z.boolean().default(true),
});
