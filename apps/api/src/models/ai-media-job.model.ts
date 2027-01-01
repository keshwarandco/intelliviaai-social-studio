import mongoose, { type Model, type Types } from 'mongoose';
import { RUNWAY_VIDEO_RATIOS, type RunwayVideoRatio } from '@intellivia/shared';
import { tenantPlugin } from '../plugins/tenant-plugin.js';

export const AI_MEDIA_JOB_STATUSES = ['queued', 'processing', 'succeeded', 'failed'] as const;
export type AiMediaJobStatus = (typeof AI_MEDIA_JOB_STATUSES)[number];

export interface AiMediaJobDoc {
  workspaceId: Types.ObjectId;
  organizationId: Types.ObjectId;
  subjectId?: string;
  createdByUserId?: string;
  taskId: string;
  provider: 'runway';
  model: 'seedance2_5';
  status: AiMediaJobStatus;
  imageUrl: string;
  prompt?: string;
  ratio: RunwayVideoRatio;
  durationSec: 5 | 10;
  costCredits: number;
  byokBypass: boolean;
  isAiGenerated: boolean;
  idempotencyKey?: string;
  videoUrl?: string;
  errorMessage?: string;
  createdAt: Date;
  updatedAt: Date;
}

const aiMediaJobSchema = new mongoose.Schema<AiMediaJobDoc>(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
      immutable: true,
    },
    subjectId: {
      type: String,
      trim: true,
      maxlength: 128,
    },
    createdByUserId: {
      type: String,
      trim: true,
      maxlength: 128,
    },
    taskId: {
      type: String,
      required: true,
      trim: true,
      maxlength: 256,
    },
    provider: {
      type: String,
      enum: ['runway'],
      required: true,
      default: 'runway',
    },
    model: {
      type: String,
      enum: ['seedance2_5'],
      required: true,
      default: 'seedance2_5',
    },
    status: {
      type: String,
      enum: AI_MEDIA_JOB_STATUSES,
      required: true,
      default: 'queued',
      index: true,
    },
    imageUrl: {
      type: String,
      required: true,
      maxlength: 2048,
    },
    prompt: {
      type: String,
      maxlength: 1000,
    },
    ratio: {
      type: String,
      enum: RUNWAY_VIDEO_RATIOS,
      required: true,
    },
    durationSec: {
      type: Number,
      enum: [5, 10],
      required: true,
    },
    costCredits: {
      type: Number,
      required: true,
      min: 0,
    },
    byokBypass: {
      type: Boolean,
      required: true,
      default: false,
    },
    isAiGenerated: {
      type: Boolean,
      required: true,
      default: true,
    },
    idempotencyKey: {
      type: String,
      trim: true,
      maxlength: 256,
    },
    videoUrl: {
      type: String,
      maxlength: 2048,
    },
    errorMessage: {
      type: String,
      maxlength: 2000,
    },
  },
  {
    timestamps: true,
    collection: 'ai_media_jobs',
  }
);

aiMediaJobSchema.plugin(tenantPlugin);
aiMediaJobSchema.index({ workspaceId: 1, taskId: 1 }, { unique: true });
aiMediaJobSchema.index(
  { workspaceId: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: 'string' } },
  }
);
aiMediaJobSchema.index({ workspaceId: 1, createdAt: -1 });

export const AiMediaJobModel: Model<AiMediaJobDoc> =
  (mongoose.models.AiMediaJob as Model<AiMediaJobDoc> | undefined) ??
  mongoose.model<AiMediaJobDoc>('AiMediaJob', aiMediaJobSchema);
