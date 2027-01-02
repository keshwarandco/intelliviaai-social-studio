import type {
  AttributionModel,
  CustomDomainProvider,
  CustomDomainPurpose,
  FunnelBlockInput,
  InboxChannel,
  InboxThreadStatus,
  JourneyEdgeInput,
  JourneyExitGoal,
  JourneyNodeInput,
  JourneyStatus,
  JourneyTrigger,
  SeoPublishTarget,
  SeoSchemaType,
  SupportedCurrency,
  TargetCountry,
} from '@intellivia/shared';

export interface InboxMessageRecord {
  id: string;
  direction: 'inbound' | 'outbound' | 'internal';
  channel: InboxChannel;
  body: string;
  subject?: string;
  mediaUrls: string[];
  isInternal: boolean;
  isAiGenerated: boolean;
  authorUserId?: string;
  authorName?: string;
  mentionedUserIds: string[];
  externalMessageId?: string;
  deliveryReceiptId?: string;
  deliveryStatus?: string;
  createdAt: string;
}

export interface InboxThreadRecord {
  id: string;
  workspaceId: string;
  organizationId: string;
  contactId?: string;
  contactName?: string;
  contactEmail?: string;
  contactPhone?: string;
  channel: InboxChannel;
  externalThreadKey: string;
  replyToAddress: string;
  status: InboxThreadStatus;
  subject?: string;
  assignedUserId?: string;
  snoozedUntil?: string;
  slaDueAt?: string;
  slaBreached: boolean;
  lastMessageAt: string;
  lastDirection: 'inbound' | 'outbound' | 'internal';
  unreadCount: number;
  messages: InboxMessageRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface InboxAiDraftResponse {
  threadId: string;
  draft: string;
  outputWithDisclaimer: string;
  isAiGenerated: true;
  provider: string;
  model: string;
  brandGrounded: boolean;
  subjectId?: string;
}

export interface JourneyRecord {
  id: string;
  workspaceId: string;
  organizationId: string;
  name: string;
  description?: string;
  trigger: JourneyTrigger;
  status: JourneyStatus;
  nodes: JourneyNodeInput[];
  edges: JourneyEdgeInput[];
  exitGoals: JourneyExitGoal[];
  createdAt: string;
  updatedAt: string;
}

export interface JourneyEnrollmentRecord {
  id: string;
  workspaceId: string;
  journeyId: string;
  contactId: string;
  triggerEvent: string;
  status: 'ACTIVE' | 'WAITING' | 'COMPLETED' | 'EXITED' | 'FAILED';
  currentNodeId?: string;
  stepsExecuted: number;
  visitedNodeIds: string[];
  exitGoal?: JourneyExitGoal;
  exitReason?: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface FunnelRecord {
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
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  submissionsCount: number;
  bookingsCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ShortLinkRecord {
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
  lastClickedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CustomDomainRecord {
  id: string;
  workspaceId: string;
  organizationId: string;
  hostname: string;
  purpose: CustomDomainPurpose;
  provider: CustomDomainProvider;
  targetFunnelId?: string;
  status: 'PENDING_DNS' | 'VERIFYING' | 'ACTIVE' | 'FAILED';
  cnameTarget: string;
  txtVerificationName?: string;
  txtVerificationValue?: string;
  sslStatus?: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PublicFunnelView {
  id: string;
  name: string;
  slug: string;
  blocks: FunnelBlockInput[];
  metaPixelId?: string;
  ga4MeasurementId?: string;
  turnstileEnabled: boolean;
  gdprConsentRequired: boolean;
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
}

export interface PublicFunnelSubmitInput {
  email: string;
  phone?: string;
  firstName?: string;
  lastName?: string;
  country?: TargetCountry;
  fields?: Record<string, unknown>;
  gdprConsent: boolean;
  turnstileToken?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
}

export interface PublicFunnelSubmitResponse {
  submitted: true;
  funnelId: string;
  contactId: string;
  conversionEventId?: string;
  webPushContactToken?: string;
}

export interface SeoArticleRecord {
  id: string;
  workspaceId: string;
  organizationId: string;
  title: string;
  slug: string;
  targetKeyword: string;
  secondaryKeywords: string[];
  metaDescription?: string;
  contentMarkdown: string;
  publishTargets: SeoPublishTarget[];
  schemaType: SeoSchemaType;
  jsonLd: Record<string, unknown>;
  isAiGenerated: boolean;
  status: 'DRAFT' | 'PUBLISHED' | 'FAILED';
  publishedAt?: string;
  targetResults: Array<{ target: SeoPublishTarget; status: string; externalUrl?: string; error?: string }>;
  createdAt: string;
  updatedAt: string;
}

export interface GbpReviewRecord {
  id: string;
  workspaceId: string;
  organizationId: string;
  externalReviewId: string;
  locationName: string;
  reviewerName: string;
  starRating: number;
  comment?: string;
  status: 'PENDING' | 'DRAFTED' | 'REPLIED' | 'FAILED';
  aiDraftText?: string;
  aiDraftIsAiGenerated?: boolean;
  aiDraftProvider?: string;
  aiDraftModel?: string;
  replyText?: string;
  replyApproved: boolean;
  replyIsAiGenerated?: boolean;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface GbpReviewAiDraftResponse {
  review: GbpReviewRecord;
  draft: string;
  outputWithDisclaimer: string;
  isAiGenerated: true;
  provider: string;
  model: string;
}

export interface AttributionChannelBreakdownItem {
  channel: string;
  touches: number;
  attributedConversions: number;
  attributedRevenueMinor: number;
  roi: number;
}

export interface AttributionSummaryRecord {
  model: AttributionModel;
  currency: SupportedCurrency;
  totalAdSpendMinor: number;
  totalMessagingSpendMinor: number;
  totalRevenueMinor: number;
  conversionsCount: number;
  cplMinor: number;
  cacMinor: number;
  roas: number;
  organicPipelineMinor: number;
  paidPipelineMinor: number;
  channelBreakdown: AttributionChannelBreakdownItem[];
}
