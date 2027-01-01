import mongoose, { type Model, type Types } from 'mongoose';
import {
  JOURNEY_EXIT_GOALS,
  JOURNEY_NODE_TYPES,
  JOURNEY_STATUSES,
  JOURNEY_TRIGGERS,
  type JourneyExitGoal,
  type JourneyNodeType,
  type JourneyStatus,
  type JourneyTrigger,
} from '@intellivia/shared';
import { tenantPlugin } from '../plugins/tenant-plugin.js';

export interface JourneyNodeDoc {
  id: string;
  type: JourneyNodeType;
  label?: string;
  config: Record<string, unknown>;
  position?: { x: number; y: number };
}

export interface JourneyEdgeDoc {
  id?: string;
  source: string;
  target: string;
  conditionBranch?: string;
}

export interface JourneyDoc {
  workspaceId: Types.ObjectId;
  organizationId: Types.ObjectId;
  name: string;
  description?: string;
  trigger: JourneyTrigger;
  status: JourneyStatus;
  nodes: JourneyNodeDoc[];
  edges: JourneyEdgeDoc[];
  exitGoals: JourneyExitGoal[];
  createdByUserId?: string;
  createdAt: Date;
  updatedAt: Date;
}

const journeyNodeSchema = new mongoose.Schema<JourneyNodeDoc>(
  {
    id: { type: String, required: true, trim: true, maxlength: 80 },
    type: { type: String, enum: JOURNEY_NODE_TYPES, required: true },
    label: { type: String, trim: true, maxlength: 160 },
    config: { type: mongoose.Schema.Types.Mixed, required: true, default: {} },
    position: {
      type: {
        x: { type: Number, required: true },
        y: { type: Number, required: true },
      },
      required: false,
      _id: false,
    },
  },
  { _id: false }
);

const journeyEdgeSchema = new mongoose.Schema<JourneyEdgeDoc>(
  {
    id: { type: String, trim: true, maxlength: 80 },
    source: { type: String, required: true, trim: true, maxlength: 80 },
    target: { type: String, required: true, trim: true, maxlength: 80 },
    conditionBranch: { type: String, trim: true, maxlength: 40 },
  },
  { _id: false }
);

const journeySchema = new mongoose.Schema<JourneyDoc>(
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
    description: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
    trigger: {
      type: String,
      enum: JOURNEY_TRIGGERS,
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: JOURNEY_STATUSES,
      required: true,
      default: 'DRAFT',
      index: true,
    },
    nodes: {
      type: [journeyNodeSchema],
      required: true,
      default: [],
    },
    edges: {
      type: [journeyEdgeSchema],
      required: true,
      default: [],
    },
    exitGoals: {
      type: [String],
      enum: JOURNEY_EXIT_GOALS,
      required: true,
      default: ['converted', 'unsubscribed'],
    },
    createdByUserId: {
      type: String,
      trim: true,
      maxlength: 128,
    },
  },
  {
    timestamps: true,
    collection: 'journeys',
  }
);

journeySchema.plugin(tenantPlugin);
journeySchema.index({ workspaceId: 1, status: 1, trigger: 1 });
journeySchema.index({ workspaceId: 1, createdAt: -1 });

export const JourneyModel: Model<JourneyDoc> =
  (mongoose.models.Journey as Model<JourneyDoc> | undefined) ??
  mongoose.model<JourneyDoc>('Journey', journeySchema);
