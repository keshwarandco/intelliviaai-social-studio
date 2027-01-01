import mongoose, { type Model, type Types } from 'mongoose';
import {
  DATA_REGIONS,
  SUPPORTED_CURRENCIES,
  TARGET_COUNTRIES,
  type DataRegion,
  type SupportedCurrency,
  type TargetCountry,
} from '@intellivia/shared';

export type OrganizationStatus = 'active' | 'suspended' | 'deleted';

export interface OrganizationDoc {
  name: string;
  slug: string;
  dataRegion: DataRegion;
  billingCountry: TargetCountry;
  primaryCurrency: SupportedCurrency;
  creditBalance: number;
  status: OrganizationStatus;
  ownerUserId: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const organizationSchema = new mongoose.Schema<OrganizationDoc>(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 160,
    },
    slug: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      match: /^[a-z0-9-]+$/,
      maxlength: 100,
    },
    dataRegion: {
      type: String,
      enum: DATA_REGIONS,
      required: true,
      index: true,
    },
    billingCountry: {
      type: String,
      enum: TARGET_COUNTRIES,
      required: true,
    },
    primaryCurrency: {
      type: String,
      enum: SUPPORTED_CURRENCIES,
      required: true,
    },
    creditBalance: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    status: {
      type: String,
      enum: ['active', 'suspended', 'deleted'],
      required: true,
      default: 'active',
    },
    ownerUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
  },
  {
    timestamps: true,
    collection: 'organizations',
  }
);

export const OrganizationModel: Model<OrganizationDoc> =
  (mongoose.models.Organization as Model<OrganizationDoc> | undefined) ??
  mongoose.model<OrganizationDoc>('Organization', organizationSchema);
