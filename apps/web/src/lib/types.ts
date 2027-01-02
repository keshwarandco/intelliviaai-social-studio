import type {
  AspectRatio,
  BillingSummary,
  BrandKitInput,
  BrandTone,
  DataRegion,
  IndustryPackId,
  MarketingSubjectType,
  PaymentGatewayType,
  PublicationState,
  SocialProvider,
  SupportedCurrency,
  TargetCountry,
  WorkspaceRole,
} from '@intellivia/shared';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  defaultOrganizationId?: string;
  defaultWorkspaceId?: string;
  status: string;
}

export interface WorkspaceSummary {
  organizationId: string;
  workspaceId: string;
  name: string;
  slug: string;
  country: TargetCountry;
  currency: SupportedCurrency;
  timezone: string;
  locale: string;
  dataRegion: DataRegion;
  role: WorkspaceRole;
}

export interface AuthResponse {
  accessToken: string;
  refreshToken?: string;
  user: AuthUser;
  organization?: { id: string; name: string; slug: string };
  workspace?: WorkspaceSummary;
}

export interface BrandKitRecord extends BrandKitInput {
  id: string;
  workspaceId: string;
  contentPillars: string[];
  suggestedSequences: string[];
  aiSystemPromptTemplate?: string;
  posterArchetypes: string[];
  funnelTemplates: string[];
  createdAt: string;
  updatedAt: string;
}

export interface MarketingSubjectRecord {
  id: string;
  workspaceId: string;
  subjectType: MarketingSubjectType;
  title: string;
  subtitle?: string;
  description?: string;
  category?: string;
  pricing?: {
    amount: number;
    currency: SupportedCurrency;
    billingPeriod: 'one_time' | 'monthly' | 'annual' | 'per_session';
    discountLabel?: string;
  };
  landingUrl?: string;
  bookingUrl?: string;
  mediaAssets: string[];
  attributes: Record<string, unknown>;
  complianceFacts: string[];
  status: 'active' | 'draft' | 'archived';
  createdAt: string;
  updatedAt: string;
}

export interface SocialPostRecord {
  id: string;
  workspaceId: string;
  title?: string;
  caption: string;
  hashtags: string[];
  mediaUrls: string[];
  aspectRatio: AspectRatio;
  firstComment?: string;
  subjectId?: string;
  isAiGenerated: boolean;
  targets: Array<{ provider: SocialProvider; integrationId: string }>;
  state: PublicationState;
  scheduledAt?: string;
  approvedByUserId?: string;
  approvedAt?: string;
  publishedAt?: string;
  reconciliationRequired: boolean;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export type IntegrationHealthStatus =
  | 'HEALTHY'
  | 'TOKEN_EXPIRED'
  | 'REFRESH_REQUIRED'
  | 'DEGRADED'
  | 'UNHEALTHY'
  | 'UNCONFIGURED';

export interface IntegrationRecord {
  id: string;
  workspaceId: string;
  provider: string;
  authMode: 'platform_managed' | 'oauth_managed' | 'byo_app_credentials' | 'system_user_token';
  isByok: boolean;
  accountExternalId?: string;
  accountName?: string;
  status: 'active' | 'disconnected' | 'error' | 'pending_review';
  hasSecrets: boolean;
  configuredSecretKeys: string[];
  healthStatus: IntegrationHealthStatus;
  lastCheckedAt?: string;
  lastError?: string;
  capabilities: {
    analyticsRead: boolean;
    organicPosting?: boolean;
    pushAudience?: 'outbound_customer';
  };
  metadata?: Record<string, string>;
}

export interface IndiaGstSummaryRecord {
  baseAmountPaise: number;
  gstAmountPaise: number;
  totalPaise: number;
  sacCode: string;
  cgstPaise?: number;
  sgstPaise?: number;
  igstPaise?: number;
}

export interface CheckoutSessionRecord {
  gateway: PaymentGatewayType;
  providerReferenceId: string;
  checkoutUrl?: string;
  currency: SupportedCurrency;
  baseAmountMinor: number;
  totalAmountMinor: number;
  creditsGranted: number;
  planCode: string;
  billingCycle: 'monthly' | 'annual';
  taxSystem: 'stripe_tax' | 'india_gst';
  gstSummary?: IndiaGstSummaryRecord;
}

export interface ClaimAuditRecord {
  passed: boolean;
  violations: string[];
  matchedFacts: string[];
  unmatchedFacts: string[];
  disclaimerAppended: boolean;
  outputWithDisclaimer: string;
}

export interface AiCopyVariation {
  headline: string;
  body: string;
  cta: string;
  hashtags: string[];
  outputWithDisclaimer: string;
  isAiGenerated: true;
  claimAudit: ClaimAuditRecord;
}

export interface AiCopyResponse {
  workspaceId: string;
  organizationId: string;
  subjectId?: string;
  channel: string;
  locale: string;
  provider: string;
  model: string;
  isByok: boolean;
  isAiGenerated: true;
  costCredits: number;
  idempotencyKey: string;
  claimAudit: ClaimAuditRecord;
  variations: AiCopyVariation[];
  attempts: Array<{ provider: string; ok: boolean; error?: string }>;
}

export interface AiImageResponse {
  mode: 'edge_poster' | 'gemini_visual';
  workspaceId: string;
  subjectId?: string;
  format: AspectRatio;
  dimensions: { width: number; height: number };
  mediaUrl: string;
  isAiGenerated: boolean;
  costCredits: number;
  provider?: string;
  model?: string;
  mimeType?: string;
}

export interface PresignedUploadResponse {
  uploadUrl: string;
  method: 'PUT';
  objectKey: string;
  publicUrl?: string;
  headers: { 'Content-Type': string; 'Content-Length': string };
  expiresInSeconds: number;
  expiresAt: string;
}

export * from './ads-types';
export * from './phase3-types';

export type {
  AspectRatio,
  BillingSummary,
  BrandTone,
  IndustryPackId,
  MarketingSubjectType,
  PublicationState,
  SocialProvider,
  SupportedCurrency,
  TargetCountry,
  WorkspaceRole,
};
