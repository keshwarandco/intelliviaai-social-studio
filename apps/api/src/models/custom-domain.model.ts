import mongoose, { type Model, type Types } from 'mongoose';
import {
  CUSTOM_DOMAIN_PROVIDERS,
  CUSTOM_DOMAIN_PURPOSES,
  type CustomDomainProvider,
  type CustomDomainPurpose,
} from '@intellivia/shared';
import { tenantPlugin } from '../plugins/tenant-plugin.js';

export const CUSTOM_DOMAIN_STATUSES = [
  'PENDING_DNS',
  'VERIFYING',
  'ACTIVE',
  'FAILED',
] as const;
export type CustomDomainStatus = (typeof CUSTOM_DOMAIN_STATUSES)[number];

export interface CustomDomainDoc {
  workspaceId: Types.ObjectId;
  organizationId: Types.ObjectId;
  hostname: string;
  purpose: CustomDomainPurpose;
  provider: CustomDomainProvider;
  targetFunnelId?: Types.ObjectId;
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

const customDomainSchema = new mongoose.Schema<CustomDomainDoc>(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
      immutable: true,
    },
    hostname: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      maxlength: 253,
    },
    purpose: {
      type: String,
      enum: CUSTOM_DOMAIN_PURPOSES,
      required: true,
      default: 'funnel',
    },
    provider: {
      type: String,
      enum: CUSTOM_DOMAIN_PROVIDERS,
      required: true,
      default: 'cloudflare_saas',
    },
    targetFunnelId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'FunnelPage',
    },
    status: {
      type: String,
      enum: CUSTOM_DOMAIN_STATUSES,
      required: true,
      default: 'PENDING_DNS',
      index: true,
    },
    providerDomainId: {
      type: String,
      trim: true,
      maxlength: 256,
    },
    cnameTarget: {
      type: String,
      required: true,
      trim: true,
      maxlength: 253,
    },
    txtVerificationName: {
      type: String,
      trim: true,
      maxlength: 253,
    },
    txtVerificationValue: {
      type: String,
      trim: true,
      maxlength: 512,
    },
    sslStatus: {
      type: String,
      trim: true,
      maxlength: 64,
    },
    lastCheckedAt: {
      type: Date,
    },
    verifiedAt: {
      type: Date,
    },
    lastError: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
    createdByUserId: {
      type: String,
      trim: true,
      maxlength: 128,
    },
  },
  {
    timestamps: true,
    collection: 'custom_domains',
  }
);

customDomainSchema.plugin(tenantPlugin);
customDomainSchema.index({ hostname: 1 }, { unique: true });
customDomainSchema.index({ workspaceId: 1, status: 1 });
customDomainSchema.index({ workspaceId: 1, createdAt: -1 });

export const CustomDomainModel: Model<CustomDomainDoc> =
  (mongoose.models.CustomDomain as Model<CustomDomainDoc> | undefined) ??
  mongoose.model<CustomDomainDoc>('CustomDomain', customDomainSchema);
