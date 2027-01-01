import mongoose, { type Model, type Types } from 'mongoose';
import {
  DATA_REGIONS,
  SUPPORTED_CURRENCIES,
  TARGET_COUNTRIES,
  type DataRegion,
  type SupportedCurrency,
  type TargetCountry,
} from '@intellivia/shared';

export type WorkspaceStatus = 'active' | 'archived';

export interface WorkspaceDoc {
  organizationId: Types.ObjectId;
  name: string;
  slug: string;
  country: TargetCountry;
  currency: SupportedCurrency;
  timezone: string;
  locale: string;
  dataRegion: DataRegion;
  isFlagship: boolean;
  status: WorkspaceStatus;
  createdAt: Date;
  updatedAt: Date;
}

const workspaceSchema = new mongoose.Schema<WorkspaceDoc>(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
    },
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
    country: {
      type: String,
      enum: TARGET_COUNTRIES,
      required: true,
      default: 'GB',
    },
    currency: {
      type: String,
      enum: SUPPORTED_CURRENCIES,
      required: true,
    },
    timezone: {
      type: String,
      required: true,
      trim: true,
    },
    locale: {
      type: String,
      required: true,
      trim: true,
    },
    dataRegion: {
      type: String,
      enum: DATA_REGIONS,
      required: true,
    },
    isFlagship: {
      type: Boolean,
      required: true,
      default: false,
    },
    status: {
      type: String,
      enum: ['active', 'archived'],
      required: true,
      default: 'active',
    },
  },
  {
    timestamps: true,
    collection: 'workspaces',
  }
);

workspaceSchema.index({ organizationId: 1, status: 1 });

export const WorkspaceModel: Model<WorkspaceDoc> =
  (mongoose.models.Workspace as Model<WorkspaceDoc> | undefined) ??
  mongoose.model<WorkspaceDoc>('Workspace', workspaceSchema);
