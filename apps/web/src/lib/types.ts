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

export interface IntegrationRecord {
  id: string;
  workspaceId: string;
  provider: string;
  authMode: 'platform_managed' | 'oauth_managed' | 'byo_app_credentials' | 'system_user_token';
  isByok: boolean;
  accountExternalId?: string;
  accountName?: string;
  status: 'active' | 'expired' | 'revoked' | 'error';
  hasSecrets: boolean;
  configuredSecretKeys: string[];
  healthStatus: 'healthy' | 'degraded' | 'expiring_soon' | 'unhealthy' | 'unknown';
  lastCheckedAt?: string;
  lastError?: string;
  capabilities: {
    analyticsEnabled: boolean;
    publishingEnabled: boolean;
    notes?: string;
  };
}

export interface CheckoutSessionRecord {
  gateway: PaymentGatewayType;
  currency: SupportedCurrency;
  checkoutUrl?: string;
  sessionId?: string;
  orderId?: string;
  amountMajor: number;
  taxLabel: string;
  gstSummary?: {
    taxRatePercent: number;
    sacCode: string;
    totalMajor: number;
  };
}

export interface AiCopyVariation {
  headline?: string;
  body: string;
  cta?: string;
  hashtags: string[];
  claimGuardFlags: string[];
  disclaimerAppended: boolean;
  aiDisclosureAdded: boolean;
}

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
