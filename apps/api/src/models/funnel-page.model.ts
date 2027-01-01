import mongoose, { type Model, type Types } from 'mongoose';
import { FUNNEL_BLOCK_TYPES, type FunnelBlockType } from '@intellivia/shared';
import { tenantPlugin } from '../plugins/tenant-plugin.js';

export const FUNNEL_STATUSES = ['DRAFT', 'PUBLISHED', 'ARCHIVED'] as const;
export type FunnelStatus = (typeof FUNNEL_STATUSES)[number];

export interface FunnelBlockDoc {
  id: string;
  type: FunnelBlockType;
  props: Record<string, unknown>;
}

export interface FunnelPageDoc {
  workspaceId: Types.ObjectId;
  organizationId: Types.ObjectId;
  name: string;
  slug: string;
  subjectId?: Types.ObjectId;
  blocks: FunnelBlockDoc[];
  metaPixelId?: string;
  ga4MeasurementId?: string;
  turnstileEnabled: boolean;
  gdprConsentRequired: boolean;
  customDomainId?: Types.ObjectId;
  status: FunnelStatus;
  submissionsCount: number;
  bookingsCount: number;
  createdByUserId?: string;
  createdAt: Date;
  updatedAt: Date;
}

const funnelBlockSchema = new mongoose.Schema<FunnelBlockDoc>(
  {
    id: { type: String, required: true, trim: true, maxlength: 80 },
    type: { type: String, enum: FUNNEL_BLOCK_TYPES, required: true },
    props: { type: mongoose.Schema.Types.Mixed, required: true, default: {} },
  },
  { _id: false }
);

const funnelPageSchema = new mongoose.Schema<FunnelPageDoc>(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
      immutable: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    slug: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      maxlength: 120,
    },
    subjectId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'MarketingSubject',
    },
    blocks: {
      type: [funnelBlockSchema],
      required: true,
      default: [],
    },
    metaPixelId: {
      type: String,
      trim: true,
      maxlength: 64,
    },
    ga4MeasurementId: {
      type: String,
      trim: true,
      maxlength: 64,
    },
    turnstileEnabled: {
      type: Boolean,
      required: true,
      default: true,
    },
    gdprConsentRequired: {
      type: Boolean,
      required: true,
      default: true,
    },
    customDomainId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'CustomDomain',
    },
    status: {
      type: String,
      enum: FUNNEL_STATUSES,
      required: true,
      default: 'DRAFT',
      index: true,
    },
    submissionsCount: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    bookingsCount: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    createdByUserId: {
      type: String,
      trim: true,
      maxlength: 128,
    },
  },
  {
    timestamps: true,
    collection: 'funnel_pages',
  }
);

funnelPageSchema.plugin(tenantPlugin);
funnelPageSchema.index({ slug: 1 }, { unique: true });
funnelPageSchema.index({ workspaceId: 1, status: 1, createdAt: -1 });

export const FunnelPageModel: Model<FunnelPageDoc> =
  (mongoose.models.FunnelPage as Model<FunnelPageDoc> | undefined) ??
  mongoose.model<FunnelPageDoc>('FunnelPage', funnelPageSchema);
