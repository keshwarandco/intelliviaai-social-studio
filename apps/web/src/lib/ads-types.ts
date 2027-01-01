import type {
  AdCampaignStatus,
  AdPlatform,
  AspectRatio,
  CampaignObjective,
  CapiDestination,
  ConversionSource,
  SupportedCurrency,
  TargetCountry,
} from '@intellivia/shared';

export interface AdCampaignMetricsRecord {
  spendMinor: number;
  impressions: number;
  clicks: number;
  conversions: number;
  revenueMinor: number;
  cpcMinor: number;
  cpmMinor: number;
  ctrPercent: number;
  cplMinor: number;
  roas: number;
}

export interface AdCampaignRecord {
  id: string;
  workspaceId: string;
  platform: AdPlatform;
  integrationId?: string;
  subjectId?: string;
  boostedSocialPostId?: string;
  name: string;
  objective: CampaignObjective;
  currency: SupportedCurrency;
  dailyBudgetMinor: number;
  lifetimeBudgetMinor?: number;
  maxCpaMinor?: number;
  targetCountries: TargetCountry[];
  status: AdCampaignStatus;
  externalCampaignId?: string;
  pauseReason?: string;
  lastSyncError?: string;
  latestMetrics: AdCampaignMetricsRecord;
  createdAt: string;
  updatedAt: string;
}

export interface ConversionEventRecord {
  id: string;
  workspaceId: string;
  idempotencyKey: string;
  source: ConversionSource;
  eventName: string;
  eventTimeUnix: number;
  valueMinor?: number;
  currency?: SupportedCurrency;
  destinations: CapiDestination[];
  dispatchStatus: 'queued' | 'skipped_no_destination' | 'dispatched' | 'failed';
  createdAt: string;
}

export interface AiVideoGenerateResponse {
  taskId: string;
  status: 'queued' | 'processing' | 'succeeded' | 'failed';
  provider: 'runway';
  model: 'seedance2_5';
  isAiGenerated: true;
  byokBypass: boolean;
  creditsUsed: number;
}

export interface AiVideoStatusResponse {
  taskId: string;
  status: 'queued' | 'processing' | 'succeeded' | 'failed';
  videoUrl?: string;
  errorMessage?: string;
}

export interface MultiRatioCard {
  format: AspectRatio;
  url: string;
  width: number;
  height: number;
}

export interface MultiRatioPackResponse {
  cards: MultiRatioCard[];
}
