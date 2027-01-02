import { z } from 'zod';
import {
  SupportedCurrencySchema,
  TargetCountrySchema,
  httpUrlSchema,
  type CustomDomainProvider,
  type CustomDomainPurpose,
  type FunnelBlockInput,
  type SupportedCurrency,
  type TargetCountry,
} from '@intellivia/shared';
import type { CustomDomainStatus } from '../../models/custom-domain.model.js';
import type { FunnelStatus } from '../../models/funnel-page.model.js';

export class FunnelsError extends Error {
  public readonly statusCode: number;
  public readonly code?: string;

  constructor(statusCode: number, message: string, code?: string) {
    super(message);
    this.name = 'FunnelsError';
    this.statusCode = statusCode;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export const ListFunnelsQuerySchema = z.object({
  status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export const ListShortLinksQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export const DomainResolveQuerySchema = z.object({
  host: z.string().trim().min(1).max(253),
});

export const FunnelSubmitSchema = z.object({
  email: z.string().trim().email().max(320),
  phone: z.string().trim().min(5).max(32).optional(),
  firstName: z.string().trim().min(1).max(120).optional(),
  lastName: z.string().trim().min(1).max(120).optional(),
  country: TargetCountrySchema.optional(),
  fields: z.record(z.unknown()).default({}),
  gdprConsent: z.boolean(),
  turnstileToken: z.string().trim().min(1).max(4096).optional(),
  utmSource: z.string().trim().max(100).optional(),
  utmMedium: z.string().trim().max(100).optional(),
  utmCampaign: z.string().trim().max(120).optional(),
  utmTerm: z.string().trim().max(120).optional(),
  utmContent: z.string().trim().max(120).optional(),
  adCampaignId: z.string().trim().min(1).optional(),
  shortCode: z.string().trim().max(64).optional(),
  fbp: z.string().trim().max(256).optional(),
  fbc: z.string().trim().max(256).optional(),
  gclid: z.string().trim().max(256).optional(),
  eventSourceUrl: httpUrlSchema.optional(),
  valueMinor: z.number().int().nonnegative().optional(),
  currency: SupportedCurrencySchema.optional(),
  idempotencyKey: z.string().trim().min(1).max(256).optional(),
});
export type FunnelSubmitInput = z.infer<typeof FunnelSubmitSchema>;

export const FunnelBookSchema = z.object({
  provider: z.enum(['cal_com', 'google_calendar']).default('cal_com'),
  startTime: z.string().datetime({ offset: true }),
  endTime: z.string().datetime({ offset: true }).optional(),
  timezone: z.string().trim().min(1).max(100).default('UTC'),
  attendee: z.object({
    name: z.string().trim().min(1).max(160),
    email: z.string().trim().email().max(320),
    phone: z.string().trim().min(5).max(32).optional(),
    country: TargetCountrySchema.optional(),
  }),
  eventTypeId: z.union([z.number().int().positive(), z.string().trim().min(1).max(120)]).optional(),
  calendarId: z.string().trim().min(1).max(200).optional(),
  notes: z.string().trim().max(1000).optional(),
  gdprConsent: z.boolean(),
  valueMinor: z.number().int().nonnegative().optional(),
  currency: SupportedCurrencySchema.optional(),
  utmSource: z.string().trim().max(100).optional(),
  utmMedium: z.string().trim().max(100).optional(),
  utmCampaign: z.string().trim().max(120).optional(),
  adCampaignId: z.string().trim().min(1).optional(),
  fbp: z.string().trim().max(256).optional(),
  fbc: z.string().trim().max(256).optional(),
  gclid: z.string().trim().max(256).optional(),
  idempotencyKey: z.string().trim().min(1).max(256).optional(),
});
export type FunnelBookInput = z.infer<typeof FunnelBookSchema>;

export interface StoredFunnelPage {
  id: string;
  workspaceId: string;
  organizationId: string;
  name: string;
  slug: string;
  subjectId?: string;
  blocks: FunnelBlockInput[];
  metaPixelId?: string;
  ga4MeasurementId?: string;
  turnstileEnabled: boolean;
  gdprConsentRequired: boolean;
  customDomainId?: string;
  status: FunnelStatus;
  submissionsCount: number;
  bookingsCount: number;
  createdByUserId?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface StoredShortLink {
  id: string;
  workspaceId: string;
  organizationId: string;
  code: string;
  destinationUrl: string;
  title?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  adCampaignId?: string;
  funnelId?: string;
  clicksCount: number;
  lastClickedAt?: Date;
  createdByUserId?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface StoredCustomDomain {
  id: string;
  workspaceId: string;
  organizationId: string;
  hostname: string;
  purpose: CustomDomainPurpose;
  provider: CustomDomainProvider;
  targetFunnelId?: string;
  status: CustomDomainStatus;
  providerDomainId?: string;
  cnameTarget: string;
  txtVerificationName?: string;
  txtVerificationValue?: string;
  sslStatus?: string;
  lastCheckedAt?: Date;
  verifiedAt?: Date;
  lastError?: string;
  createdByUserId?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateFunnelInput {
  workspaceId: string;
  organizationId: string;
  name: string;
  slug: string;
  subjectId?: string;
  blocks: FunnelBlockInput[];
  metaPixelId?: string;
  ga4MeasurementId?: string;
  turnstileEnabled: boolean;
  gdprConsentRequired: boolean;
  customDomainId?: string;
  status: FunnelStatus;
  createdByUserId?: string;
}

export interface CreateShortLinkInput {
  workspaceId: string;
  organizationId: string;
  code: string;
  destinationUrl: string;
  title?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  adCampaignId?: string;
  funnelId?: string;
  createdByUserId?: string;
}

export interface CreateCustomDomainInput {
  workspaceId: string;
  organizationId: string;
  hostname: string;
  purpose: CustomDomainPurpose;
  provider: CustomDomainProvider;
  targetFunnelId?: string;
  status: CustomDomainStatus;
  providerDomainId?: string;
  cnameTarget: string;
  txtVerificationName?: string;
  txtVerificationValue?: string;
  sslStatus?: string;
  lastCheckedAt?: Date;
  verifiedAt?: Date;
  createdByUserId?: string;
}

export interface UpdateCustomDomainPatch {
  status: CustomDomainStatus;
  providerDomainId?: string;
  cnameTarget?: string;
  txtVerificationName?: string;
  txtVerificationValue?: string;
  sslStatus?: string;
  lastCheckedAt: Date;
  verifiedAt?: Date;
  lastError?: string | null;
}

export interface UpsertLeadContactInput {
  workspaceId: string;
  email: string;
  phone?: string;
  firstName?: string;
  lastName?: string;
  country?: TargetCountry;
  source: string;
  purpose: string;
  formUrl?: string;
  ipAddress?: string;
  userAgent?: string;
}

export interface FunnelAttributionTouchpointInput {
  workspaceId: string;
  organizationId: string;
  touchpointType: 'funnel_submit' | 'funnel_booking' | 'short_link_click';
  channel?: string;
  occurredAt: Date;
  contactId?: string;
  funnelId?: string;
  shortLinkId?: string;
  shortCode?: string;
  adCampaignId?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmTerm?: string;
  utmContent?: string;
  conversionEventId?: string;
  valueMinor?: number;
  currency?: SupportedCurrency;
  metadata?: Record<string, unknown>;
}

export interface FunnelConversionEventInput {
  workspaceId: string;
  organizationId: string;
  idempotencyKey: string;
  source: 'funnel_booking' | 'lead_form';
  eventName: string;
  valueMinor?: number;
  currency?: SupportedCurrency;
  contactId?: string;
  adCampaignId?: string;
  email?: string;
  phone?: string;
  firstName?: string;
  lastName?: string;
  country?: TargetCountry;
  fbp?: string;
  fbc?: string;
  gclid?: string;
  eventSourceUrl?: string;
}

export interface FunnelsStore {
  createFunnel(input: CreateFunnelInput): Promise<StoredFunnelPage>;
  listFunnels(
    workspaceId: string,
    filter?: { status?: FunnelStatus; limit?: number }
  ): Promise<StoredFunnelPage[]>;
  findFunnelById(workspaceId: string, funnelId: string): Promise<StoredFunnelPage | null>;
  findPublishedFunnelBySlugPublic(slug: string): Promise<StoredFunnelPage | null>;
  incrementFunnelCounter(
    workspaceId: string,
    funnelId: string,
    field: 'submissionsCount' | 'bookingsCount'
  ): Promise<void>;

  createShortLink(input: CreateShortLinkInput): Promise<StoredShortLink>;
  listShortLinks(workspaceId: string, limit?: number): Promise<StoredShortLink[]>;
  findShortLinkByCodePublic(code: string): Promise<StoredShortLink | null>;
  incrementShortLinkClickPublic(code: string): Promise<StoredShortLink | null>;

  createCustomDomain(input: CreateCustomDomainInput): Promise<StoredCustomDomain>;
  existsCustomDomainByHostname(hostname: string): Promise<boolean>;
  listCustomDomains(workspaceId: string): Promise<StoredCustomDomain[]>;
  findCustomDomainById(workspaceId: string, domainId: string): Promise<StoredCustomDomain | null>;
  updateCustomDomain(
    workspaceId: string,
    domainId: string,
    patch: UpdateCustomDomainPatch
  ): Promise<StoredCustomDomain | null>;
  findActiveDomainByHostnamePublic(hostname: string): Promise<StoredCustomDomain | null>;

  upsertLeadContactAndConsent(input: UpsertLeadContactInput): Promise<{ contactId: string }>;
}
