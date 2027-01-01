import mongoose, { type Model, type Types } from 'mongoose';
import { tenantPlugin } from '../plugins/tenant-plugin.js';
import {
  INTEGRATION_HEALTH_STATUSES,
  type EncryptedBlob,
  type IntegrationHealthStatus,
} from '../modules/integrations/vault-crypto.js';

export const AUTH_MODES = [
  'platform_managed',
  'oauth_managed',
  'byo_app_credentials',
  'system_user_token',
] as const;
export type AuthMode = (typeof AUTH_MODES)[number];

/**
 * Outbound/workspace integration providers stored in WorkspaceIntegration.
 * Intentionally excludes internal mobile team push notifications (`expo_push`).
 */
export const INTEGRATION_PROVIDERS = [
  // Social & Content
  'meta',
  'linkedin',
  'google_business',
  'youtube',
  'tiktok',
  'x_twitter',
  'pinterest',
  // Paid Ads
  'meta_ads',
  'google_ads',
  'linkedin_ads',
  'tiktok_ads',
  // Direct Messaging (web_push is outbound customer VAPID push)
  'meta_whatsapp_cloud',
  'resend_email',
  'aws_ses',
  'resend_inbound_mx',
  'ses_inbound_mx',
  'twilio_sms',
  'smsgatewayhub_dlt',
  'msg91_dlt',
  'gupshup_rcs',
  'web_push',
  // E-Commerce / Booking / Web
  'shopify',
  'woocommerce',
  'cal_com',
  'google_calendar',
  'google_search_console',
  'wordpress',
  'webflow',
  // AI Providers (BYOK)
  'openai',
  'anthropic',
  'google_gemini',
  'runway',
] as const;
export type IntegrationProvider = (typeof INTEGRATION_PROVIDERS)[number];

/**
 * Reserved exclusively for internal IntelliviaAI team alerts inside `apps/mobile`.
 * Never accepted as a WorkspaceIntegration outbound marketing provider.
 */
export const INTERNAL_MOBILE_PUSH_PROVIDER = 'expo_push' as const;

export const INTEGRATION_STATUSES = [
  'active',
  'disconnected',
  'error',
  'pending_review',
] as const;
export type IntegrationStatus = (typeof INTEGRATION_STATUSES)[number];

export interface IntegrationCapabilities {
  analyticsRead: boolean;
  organicPosting?: boolean;
  pushAudience?: 'outbound_customer';
}

/**
 * Computes provider capability flags.
 * X (`x_twitter`) read analytics is gated unless `tier === 'basic_plus' || authMode === 'byo_app_credentials'`.
 */
export function computeIntegrationCapabilities(input: {
  provider: IntegrationProvider;
  authMode: AuthMode;
  tier?: string;
}): IntegrationCapabilities {
  if (input.provider === 'x_twitter') {
    return {
      analyticsRead: input.tier === 'basic_plus' || input.authMode === 'byo_app_credentials',
      organicPosting: true,
    };
  }
  if (input.provider === 'web_push') {
    return {
      analyticsRead: true,
      pushAudience: 'outbound_customer',
    };
  }
  return {
    analyticsRead: true,
  };
}

export interface WorkspaceIntegrationDoc {
  workspaceId: Types.ObjectId;
  provider: IntegrationProvider;
  authMode: AuthMode;
  isByok: boolean;
  tier?: string;
  accountExternalId?: string;
  accountName?: string;
  status: IntegrationStatus;
  encryptedSecrets?: EncryptedBlob;
  configuredSecretKeys: string[];
  tokenExpiresAt?: Date;
  refreshExpiresAt?: Date;
  scopes: string[];
  healthStatus: IntegrationHealthStatus;
  lastCheckedAt?: Date;
  lastError?: string;
  metadata?: Map<string, string>;
  createdByUserId?: Types.ObjectId;
  updatedByUserId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const encryptedBlobSchema = new mongoose.Schema<EncryptedBlob>(
  {
    ciphertext: { type: String, required: true },
    iv: { type: String, required: true },
    authTag: { type: String, required: true },
    keyVersion: { type: Number, required: true, min: 1 },
  },
  { _id: false }
);

const workspaceIntegrationSchema = new mongoose.Schema<WorkspaceIntegrationDoc>(
  {
    provider: {
      type: String,
      enum: INTEGRATION_PROVIDERS,
      required: true,
      index: true,
    },
    authMode: {
      type: String,
      enum: AUTH_MODES,
      required: true,
    },
    isByok: {
      type: Boolean,
      required: true,
      default: false,
    },
    tier: {
      type: String,
      trim: true,
      maxlength: 64,
    },
    accountExternalId: {
      type: String,
      trim: true,
      maxlength: 256,
    },
    accountName: {
      type: String,
      trim: true,
      maxlength: 256,
    },
    status: {
      type: String,
      enum: INTEGRATION_STATUSES,
      required: true,
      default: 'active',
    },
    encryptedSecrets: {
      type: encryptedBlobSchema,
      select: false,
    },
    configuredSecretKeys: {
      type: [String],
      required: true,
      default: [],
    },
    tokenExpiresAt: {
      type: Date,
    },
    refreshExpiresAt: {
      type: Date,
    },
    scopes: {
      type: [String],
      required: true,
      default: [],
    },
    healthStatus: {
      type: String,
      enum: INTEGRATION_HEALTH_STATUSES,
      required: true,
      default: 'UNCONFIGURED',
    },
    lastCheckedAt: {
      type: Date,
    },
    lastError: {
      type: String,
      maxlength: 1000,
    },
    metadata: {
      type: Map,
      of: String,
    },
    createdByUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    updatedByUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
  },
  {
    timestamps: true,
    collection: 'workspace_integrations',
    toJSON: {
      transform(_doc, ret: Record<string, unknown>) {
        delete ret.encryptedSecrets;
        return ret;
      },
    },
    toObject: {
      transform(_doc, ret: Record<string, unknown>) {
        delete ret.encryptedSecrets;
        return ret;
      },
    },
  }
);

workspaceIntegrationSchema.plugin(tenantPlugin);
workspaceIntegrationSchema.index(
  { workspaceId: 1, provider: 1, accountExternalId: 1 },
  {
    unique: true,
    partialFilterExpression: { accountExternalId: { $type: 'string' } },
  }
);
workspaceIntegrationSchema.index({ workspaceId: 1, provider: 1, status: 1 });

export const WorkspaceIntegrationModel: Model<WorkspaceIntegrationDoc> =
  (mongoose.models.WorkspaceIntegration as Model<WorkspaceIntegrationDoc> | undefined) ??
  mongoose.model<WorkspaceIntegrationDoc>('WorkspaceIntegration', workspaceIntegrationSchema);
