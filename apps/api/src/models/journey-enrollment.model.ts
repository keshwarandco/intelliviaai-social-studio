import mongoose, { type Model, type Types } from 'mongoose';
import { JOURNEY_EXIT_GOALS, type JourneyExitGoal } from '@intellivia/shared';
import { tenantPlugin } from '../plugins/tenant-plugin.js';

export const JOURNEY_ENROLLMENT_STATUSES = [
  'ACTIVE',
  'WAITING',
  'COMPLETED',
  'EXITED',
  'FAILED',
] as const;
export type JourneyEnrollmentStatus = (typeof JOURNEY_ENROLLMENT_STATUSES)[number];

export interface JourneyEnrollmentDoc {
  workspaceId: Types.ObjectId;
  organizationId: Types.ObjectId;
  journeyId: Types.ObjectId;
  contactId: string;
  triggerEvent: string;
  status: JourneyEnrollmentStatus;
  currentNodeId?: string;
  nextRunAt?: Date;
  stepsExecuted: number;
  visitedNodeIds: string[];
  context: Record<string, unknown>;
  exitGoal?: JourneyExitGoal;
  exitReason?: string;
  lastError?: string;
  idempotencyKey?: string;
  completedAt?: Date;
  exitedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const journeyEnrollmentSchema = new mongoose.Schema<JourneyEnrollmentDoc>(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
      immutable: true,
    },
    journeyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Journey',
      required: true,
      index: true,
    },
    contactId: {
      type: String,
      required: true,
      trim: true,
      maxlength: 128,
      index: true,
    },
    triggerEvent: {
      type: String,
      required: true,
      trim: true,
      maxlength: 128,
    },
    status: {
      type: String,
      enum: JOURNEY_ENROLLMENT_STATUSES,
      required: true,
      default: 'ACTIVE',
      index: true,
    },
    currentNodeId: {
      type: String,
      trim: true,
      maxlength: 80,
    },
    nextRunAt: {
      type: Date,
      index: true,
    },
    stepsExecuted: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    visitedNodeIds: {
      type: [String],
      required: true,
      default: [],
    },
    context: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
      default: {},
    },
    exitGoal: {
      type: String,
      enum: JOURNEY_EXIT_GOALS,
    },
    exitReason: {
      type: String,
      trim: true,
      maxlength: 500,
    },
    lastError: {
      type: String,
      maxlength: 2000,
    },
    idempotencyKey: {
      type: String,
      trim: true,
      maxlength: 256,
    },
    completedAt: {
      type: Date,
    },
    exitedAt: {
      type: Date,
    },
  },
  {
    timestamps: true,
    collection: 'journey_enrollments',
  }
);

journeyEnrollmentSchema.plugin(tenantPlugin);
journeyEnrollmentSchema.index({ workspaceId: 1, journeyId: 1, createdAt: -1 });
journeyEnrollmentSchema.index({ workspaceId: 1, contactId: 1, status: 1 });
journeyEnrollmentSchema.index(
  { workspaceId: 1, journeyId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }
);
journeyEnrollmentSchema.index({ status: 1, nextRunAt: 1 });

export const JourneyEnrollmentModel: Model<JourneyEnrollmentDoc> =
  (mongoose.models.JourneyEnrollment as Model<JourneyEnrollmentDoc> | undefined) ??
  mongoose.model<JourneyEnrollmentDoc>('JourneyEnrollment', journeyEnrollmentSchema);
