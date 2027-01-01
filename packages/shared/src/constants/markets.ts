import { z } from 'zod';

export const TARGET_COUNTRIES = ['GB', 'US', 'AU', 'CA', 'EU', 'NZ', 'IN'] as const;
export type TargetCountry = (typeof TARGET_COUNTRIES)[number];
export const TargetCountrySchema = z.enum(TARGET_COUNTRIES);

export const SUPPORTED_CURRENCIES = ['GBP', 'USD', 'AUD', 'CAD', 'EUR', 'NZD', 'INR'] as const;
export type SupportedCurrency = (typeof SUPPORTED_CURRENCIES)[number];
export const SupportedCurrencySchema = z.enum(SUPPORTED_CURRENCIES);

export const DATA_REGIONS = ['uk-eu', 'us-ca', 'ap-au', 'in'] as const;
export type DataRegion = (typeof DATA_REGIONS)[number];
export const DataRegionSchema = z.enum(DATA_REGIONS);

export const WORKSPACE_ROLES = [
  'ORG_OWNER',
  'WORKSPACE_ADMIN',
  'MARKETING_MANAGER',
  'CREATOR',
  'APPROVER',
  'INBOX_AGENT',
  'ANALYST_READONLY',
] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];
export const WorkspaceRoleSchema = z.enum(WORKSPACE_ROLES);

export const PERMISSIONS = [
  'workspace:manage',
  'workspace:read',
  'billing:manage',
  'billing:read',
  'integrations:manage',
  'integrations:read',
  'brand:manage',
  'brand:read',
  'catalog:manage',
  'catalog:read',
  'ai:generate',
  'social:draft',
  'social:submit',
  'social:approve',
  'social:publish',
  'social:read',
  'ads:manage',
  'ads:read',
  'messaging:send',
  'messaging:read',
  'inbox:reply',
  'inbox:read',
  'journeys:manage',
  'journeys:read',
  'funnels:manage',
  'funnels:read',
  'seo:manage',
  'seo:read',
  'compliance:manage',
  'compliance:read',
  'analytics:read',
  'legacy:manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];
export const PermissionSchema = z.enum(PERMISSIONS);

const ALL_PERMISSIONS_SET = new Set<Permission>(PERMISSIONS);
const PHASE3_READ_PERMISSIONS = ['journeys:read', 'funnels:read', 'seo:read'] as const;
const PHASE3_MANAGE_PERMISSIONS = ['journeys:manage', 'funnels:manage', 'seo:manage'] as const;

export const ROLE_PERMISSIONS: Record<WorkspaceRole, ReadonlySet<Permission>> = {
  ORG_OWNER: ALL_PERMISSIONS_SET,
  WORKSPACE_ADMIN: new Set<Permission>([
    'workspace:manage',
    'workspace:read',
    'billing:read',
    'integrations:manage',
    'integrations:read',
    'brand:manage',
    'brand:read',
    'catalog:manage',
    'catalog:read',
    'ai:generate',
    'social:draft',
    'social:submit',
    'social:approve',
    'social:publish',
    'social:read',
    'ads:manage',
    'ads:read',
    'messaging:send',
    'messaging:read',
    'inbox:reply',
    'inbox:read',
    ...PHASE3_READ_PERMISSIONS,
    ...PHASE3_MANAGE_PERMISSIONS,
    'compliance:manage',
    'compliance:read',
    'analytics:read',
    'legacy:manage',
  ]),
  MARKETING_MANAGER: new Set<Permission>([
    'workspace:read',
    'billing:read',
    'integrations:read',
    'brand:manage',
    'brand:read',
    'catalog:manage',
    'catalog:read',
    'ai:generate',
    'social:draft',
    'social:submit',
    'social:approve',
    'social:publish',
    'social:read',
    'ads:manage',
    'ads:read',
    'messaging:send',
    'messaging:read',
    'inbox:reply',
    'inbox:read',
    ...PHASE3_READ_PERMISSIONS,
    ...PHASE3_MANAGE_PERMISSIONS,
    'compliance:read',
    'analytics:read',
    'legacy:manage',
  ]),
  CREATOR: new Set<Permission>([
    'workspace:read',
    'brand:read',
    'catalog:read',
    'ai:generate',
    'social:draft',
    'social:submit',
    'social:read',
    'ads:read',
    ...PHASE3_READ_PERMISSIONS,
    'analytics:read',
  ]),
  APPROVER: new Set<Permission>([
    'workspace:read',
    'brand:read',
    'catalog:read',
    'social:approve',
    'social:publish',
    'social:read',
    'ads:read',
    ...PHASE3_READ_PERMISSIONS,
    'analytics:read',
  ]),
  INBOX_AGENT: new Set<Permission>([
    'workspace:read',
    'brand:read',
    'catalog:read',
    'social:read',
    'messaging:send',
    'messaging:read',
    'inbox:reply',
    'inbox:read',
  ]),
  ANALYST_READONLY: new Set<Permission>([
    'workspace:read',
    'billing:read',
    'brand:read',
    'catalog:read',
    'social:read',
    'ads:read',
    'messaging:read',
    'inbox:read',
    ...PHASE3_READ_PERMISSIONS,
    'compliance:read',
    'analytics:read',
  ]),
};

/**
 * Checks whether a workspace RBAC role grants the requested permission.
 */
export function roleHasPermission(role: WorkspaceRole, permission: Permission): boolean {
  if (!Object.hasOwn(ROLE_PERMISSIONS, role)) {
    return false;
  }
  return ROLE_PERMISSIONS[role].has(permission);
}

export type PaymentGateway = 'stripe' | 'razorpay';
export type TaxSystem = 'stripe_tax' | 'india_gst';
export type ConsentModel = 'GDPR' | 'CCPA' | 'CASL' | 'APPs' | 'NZ_PRIVACY' | 'DPDP';
export type SmsComplianceMode = 'alphanumeric_sender_id' | 'a2p_10dlc' | 'trai_dlt';

export interface QuietHoursWindow {
  /** Local recipient hour (0-23) when promotional sends become allowed (inclusive). */
  startHour: number;
  /** Local recipient hour (0-23) when promotional sends stop (exclusive). */
  endHour: number;
}

export interface CountryRegulationProfile {
  country: TargetCountry;
  name: string;
  currency: SupportedCurrency;
  currencySymbol: string;
  dataRegion: DataRegion;
  defaultLocale: string;
  defaultTimezone: string;
  quietHours: QuietHoursWindow;
  paymentGateway: PaymentGateway;
  taxSystem: TaxSystem;
  taxLabel: string;
  consentModel: ConsentModel;
  smsMode: SmsComplianceMode;
  requiresDltSms: boolean;
  requiresA2p10Dlc: boolean;
  requiresPhysicalAddressInEmail: boolean;
  requiresAiDisclosure: boolean;
  caslImpliedExpiryMonths?: number;
}

export const COUNTRY_REGULATION_PROFILES: Record<TargetCountry, CountryRegulationProfile> = {
  GB: {
    country: 'GB',
    name: 'United Kingdom',
    currency: 'GBP',
    currencySymbol: '£',
    dataRegion: 'uk-eu',
    defaultLocale: 'en-GB',
    defaultTimezone: 'Europe/London',
    quietHours: { startHour: 8, endHour: 20 },
    paymentGateway: 'stripe',
    taxSystem: 'stripe_tax',
    taxLabel: 'UK VAT',
    consentModel: 'GDPR',
    smsMode: 'alphanumeric_sender_id',
    requiresDltSms: false,
    requiresA2p10Dlc: false,
    requiresPhysicalAddressInEmail: false,
    requiresAiDisclosure: true,
  },
  US: {
    country: 'US',
    name: 'United States',
    currency: 'USD',
    currencySymbol: '$',
    dataRegion: 'us-ca',
    defaultLocale: 'en-US',
    defaultTimezone: 'America/New_York',
    quietHours: { startHour: 8, endHour: 21 },
    paymentGateway: 'stripe',
    taxSystem: 'stripe_tax',
    taxLabel: 'US Sales Tax',
    consentModel: 'CCPA',
    smsMode: 'a2p_10dlc',
    requiresDltSms: false,
    requiresA2p10Dlc: true,
    requiresPhysicalAddressInEmail: true,
    requiresAiDisclosure: false,
  },
  AU: {
    country: 'AU',
    name: 'Australia',
    currency: 'AUD',
    currencySymbol: 'A$',
    dataRegion: 'ap-au',
    defaultLocale: 'en-AU',
    defaultTimezone: 'Australia/Sydney',
    quietHours: { startHour: 9, endHour: 20 },
    paymentGateway: 'stripe',
    taxSystem: 'stripe_tax',
    taxLabel: 'AU GST',
    consentModel: 'APPs',
    smsMode: 'alphanumeric_sender_id',
    requiresDltSms: false,
    requiresA2p10Dlc: false,
    requiresPhysicalAddressInEmail: false,
    requiresAiDisclosure: false,
  },
  CA: {
    country: 'CA',
    name: 'Canada',
    currency: 'CAD',
    currencySymbol: 'C$',
    dataRegion: 'us-ca',
    defaultLocale: 'en-CA',
    defaultTimezone: 'America/Toronto',
    quietHours: { startHour: 8, endHour: 21 },
    paymentGateway: 'stripe',
    taxSystem: 'stripe_tax',
    taxLabel: 'GST/HST/PST',
    consentModel: 'CASL',
    smsMode: 'a2p_10dlc',
    requiresDltSms: false,
    requiresA2p10Dlc: true,
    requiresPhysicalAddressInEmail: true,
    requiresAiDisclosure: false,
    caslImpliedExpiryMonths: 24,
  },
  EU: {
    country: 'EU',
    name: 'European Union',
    currency: 'EUR',
    currencySymbol: '€',
    dataRegion: 'uk-eu',
    defaultLocale: 'en-GB',
    defaultTimezone: 'Europe/Berlin',
    quietHours: { startHour: 8, endHour: 20 },
    paymentGateway: 'stripe',
    taxSystem: 'stripe_tax',
    taxLabel: 'EU VAT',
    consentModel: 'GDPR',
    smsMode: 'alphanumeric_sender_id',
    requiresDltSms: false,
    requiresA2p10Dlc: false,
    requiresPhysicalAddressInEmail: false,
    requiresAiDisclosure: true,
  },
  NZ: {
    country: 'NZ',
    name: 'New Zealand',
    currency: 'NZD',
    currencySymbol: 'NZ$',
    dataRegion: 'ap-au',
    defaultLocale: 'en-NZ',
    defaultTimezone: 'Pacific/Auckland',
    quietHours: { startHour: 9, endHour: 20 },
    paymentGateway: 'stripe',
    taxSystem: 'stripe_tax',
    taxLabel: 'NZ GST',
    consentModel: 'NZ_PRIVACY',
    smsMode: 'alphanumeric_sender_id',
    requiresDltSms: false,
    requiresA2p10Dlc: false,
    requiresPhysicalAddressInEmail: false,
    requiresAiDisclosure: false,
  },
  IN: {
    country: 'IN',
    name: 'India',
    currency: 'INR',
    currencySymbol: '₹',
    dataRegion: 'in',
    defaultLocale: 'en-IN',
    defaultTimezone: 'Asia/Kolkata',
    quietHours: { startHour: 9, endHour: 21 },
    paymentGateway: 'razorpay',
    taxSystem: 'india_gst',
    taxLabel: '18% GST (SAC 998314)',
    consentModel: 'DPDP',
    smsMode: 'trai_dlt',
    requiresDltSms: true,
    requiresA2p10Dlc: false,
    requiresPhysicalAddressInEmail: false,
    requiresAiDisclosure: false,
  },
};

/**
 * Returns the compliance, quiet-hour, tax, and payment routing profile for a target market.
 */
export function getRegulationProfile(country: TargetCountry): CountryRegulationProfile {
  return COUNTRY_REGULATION_PROFILES[country];
}
