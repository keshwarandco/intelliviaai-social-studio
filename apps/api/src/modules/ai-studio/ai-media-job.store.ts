import { randomUUID } from 'node:crypto';
import type { RunwayVideoRatio } from '@intellivia/shared';
import {
  AiMediaJobModel,
  type AiMediaJobDoc,
  type AiMediaJobStatus,
} from '../../models/ai-media-job.model.js';
import { isValidObjectIdValue } from '../../plugins/tenant-plugin.js';

export interface StoredAiMediaJob {
  id: string;
  workspaceId: string;
  organizationId: string;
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
  isAiGenerated: true;
  idempotencyKey?: string;
  videoUrl?: string;
  errorMessage?: string;
  createdAt: Date;
  updatedAt: Date;
}

export type CreateAiMediaJobInput = Omit<StoredAiMediaJob, 'id' | 'createdAt' | 'updatedAt'>;
export type UpdateAiMediaJobPatch = Partial<
  Pick<StoredAiMediaJob, 'status' | 'videoUrl' | 'errorMessage'>
>;

export interface AiMediaJobStore {
  create(input: CreateAiMediaJobInput): Promise<StoredAiMediaJob>;
  findByTaskId(workspaceId: string, taskId: string): Promise<StoredAiMediaJob | null>;
  findByIdempotencyKey(workspaceId: string, idempotencyKey: string): Promise<StoredAiMediaJob | null>;
  updateByTaskId(
    workspaceId: string,
    taskId: string,
    patch: UpdateAiMediaJobPatch
  ): Promise<StoredAiMediaJob | null>;
}

type LeanAiMediaJob = AiMediaJobDoc & { _id: { toHexString(): string } };

function mapMongoAiMediaJob(doc: LeanAiMediaJob): StoredAiMediaJob {
  return {
    id: doc._id.toHexString(),
    workspaceId: doc.workspaceId.toHexString(),
    organizationId: doc.organizationId.toHexString(),
    ...(doc.subjectId !== undefined ? { subjectId: doc.subjectId } : {}),
    ...(doc.createdByUserId !== undefined ? { createdByUserId: doc.createdByUserId } : {}),
    taskId: doc.taskId,
    provider: doc.provider,
    model: doc.model,
    status: doc.status,
    imageUrl: doc.imageUrl,
    ...(doc.prompt !== undefined ? { prompt: doc.prompt } : {}),
    ratio: doc.ratio,
    durationSec: doc.durationSec,
    costCredits: doc.costCredits,
    byokBypass: doc.byokBypass,
    isAiGenerated: true,
    ...(doc.idempotencyKey !== undefined ? { idempotencyKey: doc.idempotencyKey } : {}),
    ...(doc.videoUrl !== undefined ? { videoUrl: doc.videoUrl } : {}),
    ...(doc.errorMessage !== undefined ? { errorMessage: doc.errorMessage } : {}),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/**
 * MongoDB-backed tenant-scoped store for Runway video generation jobs.
 */
export class MongoAiMediaJobStore implements AiMediaJobStore {
  async create(input: CreateAiMediaJobInput): Promise<StoredAiMediaJob> {
    const created = await AiMediaJobModel.create({
      workspaceId: input.workspaceId,
      organizationId: input.organizationId,
      subjectId: input.subjectId,
      createdByUserId: input.createdByUserId,
      taskId: input.taskId,
      provider: input.provider,
      model: input.model,
      status: input.status,
      imageUrl: input.imageUrl,
      prompt: input.prompt,
      ratio: input.ratio,
      durationSec: input.durationSec,
      costCredits: input.costCredits,
      byokBypass: input.byokBypass,
      isAiGenerated: input.isAiGenerated,
      idempotencyKey: input.idempotencyKey,
      videoUrl: input.videoUrl,
      errorMessage: input.errorMessage,
    });
    return mapMongoAiMediaJob(created.toObject() as LeanAiMediaJob);
  }

  async findByTaskId(workspaceId: string, taskId: string): Promise<StoredAiMediaJob | null> {
    if (!isValidObjectIdValue(workspaceId)) return null;
    const doc = await AiMediaJobModel.findOne({ workspaceId, taskId }).lean();
    return doc ? mapMongoAiMediaJob(doc) : null;
  }

  async findByIdempotencyKey(
    workspaceId: string,
    idempotencyKey: string
  ): Promise<StoredAiMediaJob | null> {
    if (!isValidObjectIdValue(workspaceId) || !idempotencyKey.trim()) return null;
    const doc = await AiMediaJobModel.findOne({ workspaceId, idempotencyKey }).lean();
    return doc ? mapMongoAiMediaJob(doc) : null;
  }

  async updateByTaskId(
    workspaceId: string,
    taskId: string,
    patch: UpdateAiMediaJobPatch
  ): Promise<StoredAiMediaJob | null> {
    if (!isValidObjectIdValue(workspaceId)) return null;
    const updated = await AiMediaJobModel.findOneAndUpdate(
      { workspaceId, taskId },
      { $set: patch },
      { new: true }
    ).lean();
    return updated ? mapMongoAiMediaJob(updated) : null;
  }
}

/**
 * In-memory fallback store for Runway video generation jobs used in unit tests.
 */
export class InMemoryAiMediaJobStore implements AiMediaJobStore {
  private readonly records = new Map<string, StoredAiMediaJob>();

  private key(workspaceId: string, taskId: string): string {
    return `${workspaceId}:${taskId}`;
  }

  async create(input: CreateAiMediaJobInput): Promise<StoredAiMediaJob> {
    const now = new Date();
    const record: StoredAiMediaJob = {
      ...input,
      id: randomUUID(),
      createdAt: now,
      updatedAt: now,
    };
    this.records.set(this.key(input.workspaceId, input.taskId), record);
    return { ...record };
  }

  async findByTaskId(workspaceId: string, taskId: string): Promise<StoredAiMediaJob | null> {
    const found = this.records.get(this.key(workspaceId, taskId));
    return found ? { ...found } : null;
  }

  async findByIdempotencyKey(
    workspaceId: string,
    idempotencyKey: string
  ): Promise<StoredAiMediaJob | null> {
    for (const rec of this.records.values()) {
      if (rec.workspaceId === workspaceId && rec.idempotencyKey === idempotencyKey) {
        return { ...rec };
      }
    }
    return null;
  }

  async updateByTaskId(
    workspaceId: string,
    taskId: string,
    patch: UpdateAiMediaJobPatch
  ): Promise<StoredAiMediaJob | null> {
    const key = this.key(workspaceId, taskId);
    const existing = this.records.get(key);
    if (!existing) return null;
    const updated: StoredAiMediaJob = {
      ...existing,
      ...patch,
      updatedAt: new Date(),
    };
    this.records.set(key, updated);
    return { ...updated };
  }
}
