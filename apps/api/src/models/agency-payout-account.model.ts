import mongoose, { type Model, type Types } from 'mongoose';
import {
  AGENCY_PAYOUT_PROVIDERS,
  DATA_REGIONS,
  SUPPORTED_CURRENCIES,
  type AgencyPayoutProvider,
  type DataRegion,
  type SupportedCurrency,
} from '@intellivia/shared';
import { tenantPlugin } from '../plugins/tenant-plugin.js';

export const AGENCY_PAYOUT_ACCOUNT_STATUSES = [
  'PENDING_KYC',
  'ACTIVE',
  'SUSPENDED',
] as const;
export type AgencyPayoutAccountStatus = (typeof AGENCY_PAYOUT_ACCOUNT_STATUSES)[number];

export interface AgencyPayoutAccountDoc {
  workspaceId: Types.ObjectId;
  organizationId: Types.ObjectId;
  provider: AgencyPayoutProvider;
  displayName: string;
  contactEmail: string;
  currency: SupportedCurrency;
  externalAccountId?: string;
  defaultPlatformFeeBps: number;
  gstin?: string;
  dataRegion?: DataRegion;
  status: AgencyPayoutAccountStatus;
  createdAt: Date;
  updatedAt: Date;
}

const agencyPayoutAccountSchema = new mongoose.Schema<AgencyPayoutAccountDoc>(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
      immutable: true,
    },
    provider: {
      type: String,
      enum: AGENCY_PAYOUT_PROVIDERS,
      required: true,
    },
    displayName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 160,
    },
    contactEmail: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      maxlength: 320,
    },
    currency: {
      type: String,
      enum: SUPPORTED_CURRENCIES,
      required: true,
    },
    externalAccountId: {
      type: String,
      trim: true,
      maxlength: 160,
    },
    defaultPlatformFeeBps: {
      type: Number,
      required: true,
      min: 0,
      max: 5000,
      default: 1000,
    },
    gstin: {
      type: String,
      trim: true,
      uppercase: true,
      maxlength: 15,
    },
    dataRegion: {
      type: String,
      enum: DATA_REGIONS,
    },
    status: {
      type: String,
      enum: AGENCY_PAYOUT_ACCOUNT_STATUSES,
      required: true,
      default: 'PENDING_KYC',
      index: true,
    },
  },
  {
    timestamps: true,
    collection: 'agency_payout_accounts',
  }
);

agencyPayoutAccountSchema.plugin(tenantPlugin);
agencyPayoutAccountSchema.index(
  { workspaceId: 1, provider: 1, externalAccountId: 1 },
  { unique: true, partialFilterExpression: { externalAccountId: { $type: 'string' } } }
);

export const AgencyPayoutAccountModel: Model<AgencyPayoutAccountDoc> =
  (mongoose.models.AgencyPayoutAccount as Model<AgencyPayoutAccountDoc> | undefined) ??
  mongoose.model<AgencyPayoutAccountDoc>('AgencyPayoutAccount', agencyPayoutAccountSchema);
