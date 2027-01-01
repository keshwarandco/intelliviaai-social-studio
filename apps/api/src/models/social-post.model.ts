import mongoose, { type Model, type Types } from 'mongoose';
import {
  ASPECT_RATIOS,
  PUBLICATION_STATES,
  SOCIAL_PROVIDERS,
  type AspectRatio,
  type PublicationState,
  type SocialProvider,
} from '@intellivia/shared';
import { tenantPlugin } from '../plugins/tenant-plugin.js';

export const SOCIAL_TARGET_STATUSES = [
  'PENDING',
  'DISPATCHING',
  'PUBLISHED',
  'FAILED',
  'DELIVERY_UNKNOWN',
] as const;
export type SocialTargetStatus = (typeof SOCIAL_TARGET_STATUSES)[number];

export interface SocialPostTargetDoc {
  provider: SocialProvider;
  integrationId: string;
  status: SocialTargetStatus;
  externalPostId?: string;
  error?: string;
}

export interface SocialPostDoc {
  workspaceId: Types.ObjectId;
  organizationId?: Types.ObjectId;
  title?: string;
  caption: string;
  hashtags: string[];
  mediaUrls: string[];
  aspectRatio: AspectRatio;
  firstComment?: string;
  subjectId?: Types.ObjectId;
  isAiGenerated: boolean;
  targets: SocialPostTargetDoc[];
  state: PublicationState;
  scheduledAt?: Date;
  approvedByUserId?: Types.ObjectId;
  approvedAt?: Date;
  createdByUserId?: Types.ObjectId;
  leaseToken?: string;
  leaseExpiresAt?: Date;
  publishedAt?: Date;
  reconciliationRequired: boolean;
  lastError?: string;
  createdAt: Date;
  updatedAt: Date;
}

const socialTargetSchema = new mongoose.Schema<SocialPostTargetDoc>(
  {
    provider: {
      type: String,
      enum: SOCIAL_PROVIDERS,
      required: true,
    },
    integrationId: {
      type: String,
      required: true,
      trim: true,
      maxlength: 128,
    },
    status: {
      type: String,
      enum: SOCIAL_TARGET_STATUSES,
      required: true,
      default: 'PENDING',
    },
    externalPostId: {
      type: String,
      trim: true,
      maxlength: 256,
    },
    error: {
      type: String,
      maxlength: 2000,
    },
  },
  { _id: false }
);

const socialPostSchema = new mongoose.Schema<SocialPostDoc>(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      index: true,
      immutable: true,
    },
    title: {
      type: String,
      trim: true,
      maxlength: 200,
    },
    caption: {
      type: String,
      required: true,
      trim: true,
      maxlength: 5000,
    },
    hashtags: {
      type: [String],
      required: true,
      default: [],
    },
    mediaUrls: {
      type: [String],
      required: true,
      default: [],
    },
    aspectRatio: {
      type: String,
      enum: ASPECT_RATIOS,
      required: true,
      default: '1:1',
    },
    firstComment: {
      type: String,
      trim: true,
      maxlength: 2200,
    },
    subjectId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'MarketingSubject',
    },
    isAiGenerated: {
      type: Boolean,
      required: true,
      default: false,
    },
    targets: {
      type: [socialTargetSchema],
      required: true,
      validate: {
        validator: (value: SocialPostTargetDoc[]) => Array.isArray(value) && value.length > 0,
        message: 'At least one social target is required',
      },
    },
    state: {
      type: String,
      enum: PUBLICATION_STATES,
      required: true,
      default: 'DRAFT',
      index: true,
    },
    scheduledAt: {
      type: Date,
      index: true,
    },
    approvedByUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    approvedAt: {
      type: Date,
    },
    createdByUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    leaseToken: {
      type: String,
      trim: true,
      maxlength: 128,
    },
    leaseExpiresAt: {
      type: Date,
    },
    publishedAt: {
      type: Date,
    },
    reconciliationRequired: {
      type: Boolean,
      required: true,
      default: false,
    },
    lastError: {
      type: String,
      maxlength: 2000,
    },
  },
  {
    timestamps: true,
    collection: 'social_posts',
  }
);

socialPostSchema.plugin(tenantPlugin);
socialPostSchema.index({ workspaceId: 1, state: 1, scheduledAt: 1 });
socialPostSchema.index({ workspaceId: 1, createdAt: -1 });

export const SocialPostModel: Model<SocialPostDoc> =
  (mongoose.models.SocialPost as Model<SocialPostDoc> | undefined) ??
  mongoose.model<SocialPostDoc>('SocialPost', socialPostSchema);
