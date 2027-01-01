import { randomUUID } from 'node:crypto';
import mongoose, { type ClientSession, type Model, type Types } from 'mongoose';
import { isValidObjectIdValue, tenantPlugin } from '../plugins/tenant-plugin.js';

export const OUTBOX_EVENT_STATUSES = ['pending', 'dispatched', 'failed'] as const;
export type OutboxEventStatus = (typeof OUTBOX_EVENT_STATUSES)[number];

export interface OutboxEventDoc {
  workspaceId: Types.ObjectId;
  organizationId?: Types.ObjectId;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  status: OutboxEventStatus;
  attempts: number;
  lastError?: string;
  nextAttemptAt?: Date;
  dispatchedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const outboxEventSchema = new mongoose.Schema<OutboxEventDoc>(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: false,
      index: true,
      immutable: true,
    },
    eventType: {
      type: String,
      required: true,
      index: true,
      trim: true,
      maxlength: 128,
    },
    aggregateType: {
      type: String,
      required: true,
      index: true,
      trim: true,
      maxlength: 64,
    },
    aggregateId: {
      type: String,
      required: true,
      index: true,
      trim: true,
      maxlength: 128,
    },
    idempotencyKey: {
      type: String,
      required: true,
      trim: true,
      maxlength: 256,
    },
    payload: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
      default: {},
    },
    status: {
      type: String,
      enum: OUTBOX_EVENT_STATUSES,
      required: true,
      index: true,
      default: 'pending',
    },
    attempts: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: (value: number) => Number.isInteger(value),
        message: 'attempts must be an integer',
      },
    },
    lastError: {
      type: String,
      required: false,
      maxlength: 2000,
    },
    nextAttemptAt: {
      type: Date,
      required: false,
      index: true,
    },
    dispatchedAt: {
      type: Date,
      required: false,
    },
  },
  {
    timestamps: true,
    collection: 'outbox_events',
  }
);

outboxEventSchema.plugin(tenantPlugin);
outboxEventSchema.index({ workspaceId: 1, idempotencyKey: 1 }, { unique: true });
outboxEventSchema.index({ workspaceId: 1, status: 1, nextAttemptAt: 1, createdAt: 1 });
outboxEventSchema.index({ workspaceId: 1, eventType: 1, createdAt: -1 });
outboxEventSchema.index({ workspaceId: 1, aggregateType: 1, aggregateId: 1 });

export const OutboxEventModel: Model<OutboxEventDoc> =
  (mongoose.models.OutboxEvent as Model<OutboxEventDoc> | undefined) ??
  mongoose.model<OutboxEventDoc>('OutboxEvent', outboxEventSchema);

export interface EnqueueOutboxEventInput {
  workspaceId: string;
  organizationId?: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  idempotencyKey?: string;
  payload: Record<string, unknown>;
  nextAttemptAt?: Date;
}

/**
 * Idempotently records a workspace-scoped transactional outbox event for downstream worker dispatch.
 */
export async function enqueueOutboxEvent(
  input: EnqueueOutboxEventInput,
  session?: ClientSession
): Promise<OutboxEventDoc> {
  if (!isValidObjectIdValue(input.workspaceId)) {
    throw new Error('enqueueOutboxEvent requires a valid ObjectId workspaceId');
  }

  const workspaceObjectId = new mongoose.Types.ObjectId(input.workspaceId);
  const organizationObjectId =
    input.organizationId && isValidObjectIdValue(input.organizationId)
      ? new mongoose.Types.ObjectId(input.organizationId)
      : undefined;

  const idempotencyKey =
    input.idempotencyKey?.trim() ||
    `${input.eventType}:${input.aggregateType}:${input.aggregateId}:${randomUUID()}`;

  const doc = await OutboxEventModel.findOneAndUpdate(
    {
      workspaceId: workspaceObjectId,
      idempotencyKey,
    },
    {
      $setOnInsert: {
        workspaceId: workspaceObjectId,
        ...(organizationObjectId ? { organizationId: organizationObjectId } : {}),
        eventType: input.eventType,
        aggregateType: input.aggregateType,
        aggregateId: input.aggregateId,
        idempotencyKey,
        payload: input.payload,
        status: 'pending' as const,
        attempts: 0,
        nextAttemptAt: input.nextAttemptAt ?? new Date(),
      },
    },
    {
      upsert: true,
      new: true,
      ...(session ? { session } : {}),
    }
  ).lean();

  if (!doc) {
    throw new Error(`Failed to enqueue outbox event ${input.eventType}`);
  }

  return doc;
}
