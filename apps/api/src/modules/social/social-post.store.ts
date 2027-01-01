import mongoose from 'mongoose';
import type { AspectRatio, PublicationState, SocialProvider } from '@intellivia/shared';
import {
  SocialPostModel,
  type SocialPostDoc,
  type SocialTargetStatus,
} from '../../models/social-post.model.js';
import { isValidObjectIdValue } from '../../plugins/tenant-plugin.js';

export interface SocialPostTargetRecord {
  provider: SocialProvider;
  integrationId: string;
  status: SocialTargetStatus;
  externalPostId?: string;
  error?: string;
}

export interface StoredSocialPost {
  id: string;
  workspaceId: string;
  organizationId?: string;
  title?: string;
  caption: string;
  hashtags: string[];
  mediaUrls: string[];
  aspectRatio: AspectRatio;
  firstComment?: string;
  subjectId?: string;
  isAiGenerated: boolean;
  targets: SocialPostTargetRecord[];
  state: PublicationState;
  scheduledAt?: Date;
  approvedByUserId?: string;
  approvedAt?: Date;
  createdByUserId?: string;
  leaseToken?: string;
  leaseExpiresAt?: Date;
  publishedAt?: Date;
  reconciliationRequired: boolean;
  lastError?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface SocialPostStore {
  listByWorkspace(workspaceId: string): Promise<StoredSocialPost[]>;
  findById(workspaceId: string, postId: string): Promise<StoredSocialPost | null>;
  create(
    input: Omit<StoredSocialPost, 'id' | 'createdAt' | 'updatedAt'>
  ): Promise<StoredSocialPost>;
  updateById(
    workspaceId: string,
    postId: string,
    patch: Partial<Omit<StoredSocialPost, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'>>
  ): Promise<StoredSocialPost | null>;
  updateByIdIfState(
    workspaceId: string,
    postId: string,
    expectedState: PublicationState,
    patch: Partial<Omit<StoredSocialPost, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'>>
  ): Promise<StoredSocialPost | null>;
}

type LeanSocialPost = SocialPostDoc & { _id: { toHexString(): string } };

function mapMongoSocialPost(doc: LeanSocialPost): StoredSocialPost {
  return {
    id: doc._id.toHexString(),
    workspaceId: doc.workspaceId.toHexString(),
    organizationId: doc.organizationId?.toHexString(),
    title: doc.title,
    caption: doc.caption,
    hashtags: [...(doc.hashtags ?? [])],
    mediaUrls: [...(doc.mediaUrls ?? [])],
    aspectRatio: doc.aspectRatio,
    firstComment: doc.firstComment,
    subjectId: doc.subjectId?.toHexString(),
    isAiGenerated: doc.isAiGenerated,
    targets: (doc.targets ?? []).map((t) => ({
      provider: t.provider,
      integrationId: t.integrationId,
      status: t.status,
      ...(t.externalPostId !== undefined ? { externalPostId: t.externalPostId } : {}),
      ...(t.error !== undefined ? { error: t.error } : {}),
    })),
    state: doc.state,
    scheduledAt: doc.scheduledAt,
    approvedByUserId: doc.approvedByUserId?.toHexString(),
    approvedAt: doc.approvedAt,
    createdByUserId: doc.createdByUserId?.toHexString(),
    leaseToken: doc.leaseToken,
    leaseExpiresAt: doc.leaseExpiresAt,
    publishedAt: doc.publishedAt,
    reconciliationRequired: doc.reconciliationRequired,
    lastError: doc.lastError,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export class MongoSocialPostStore implements SocialPostStore {
  async listByWorkspace(workspaceId: string): Promise<StoredSocialPost[]> {
    if (!isValidObjectIdValue(workspaceId)) return [];
    const docs = await SocialPostModel.find({ workspaceId }).sort({ createdAt: -1 }).lean();
    return docs.map((d) => mapMongoSocialPost(d));
  }

  async findById(workspaceId: string, postId: string): Promise<StoredSocialPost | null> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(postId)) return null;
    const doc = await SocialPostModel.findOne({ workspaceId, _id: postId }).lean();
    return doc ? mapMongoSocialPost(doc) : null;
  }

  async create(
    input: Omit<StoredSocialPost, 'id' | 'createdAt' | 'updatedAt'>
  ): Promise<StoredSocialPost> {
    const created = await SocialPostModel.create({
      workspaceId: input.workspaceId,
      organizationId: input.organizationId,
      title: input.title,
      caption: input.caption,
      hashtags: input.hashtags,
      mediaUrls: input.mediaUrls,
      aspectRatio: input.aspectRatio,
      firstComment: input.firstComment,
      subjectId: input.subjectId,
      isAiGenerated: input.isAiGenerated,
      targets: input.targets,
      state: input.state,
      scheduledAt: input.scheduledAt,
      approvedByUserId: input.approvedByUserId,
      approvedAt: input.approvedAt,
      createdByUserId: input.createdByUserId,
      reconciliationRequired: input.reconciliationRequired,
    });
    return mapMongoSocialPost(created.toObject() as LeanSocialPost);
  }

  async updateById(
    workspaceId: string,
    postId: string,
    patch: Partial<Omit<StoredSocialPost, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'>>
  ): Promise<StoredSocialPost | null> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(postId)) return null;
    const updated = await SocialPostModel.findOneAndUpdate(
      { workspaceId, _id: postId },
      { $set: patch },
      { new: true }
    ).lean();
    return updated ? mapMongoSocialPost(updated) : null;
  }

  async updateByIdIfState(
    workspaceId: string,
    postId: string,
    expectedState: PublicationState,
    patch: Partial<Omit<StoredSocialPost, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'>>
  ): Promise<StoredSocialPost | null> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(postId)) return null;
    const updated = await SocialPostModel.findOneAndUpdate(
      { workspaceId, _id: postId, state: expectedState },
      { $set: patch },
      { new: true }
    ).lean();
    return updated ? mapMongoSocialPost(updated) : null;
  }
}

export class InMemorySocialPostStore implements SocialPostStore {
  private readonly items = new Map<string, StoredSocialPost>();

  async listByWorkspace(workspaceId: string): Promise<StoredSocialPost[]> {
    return [...this.items.values()]
      .filter((p) => p.workspaceId === workspaceId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((p) => ({ ...p, targets: p.targets.map((t) => ({ ...t })) }));
  }

  async findById(workspaceId: string, postId: string): Promise<StoredSocialPost | null> {
    const found = this.items.get(postId);
    if (!found || found.workspaceId !== workspaceId) return null;
    return { ...found, targets: found.targets.map((t) => ({ ...t })) };
  }

  async create(
    input: Omit<StoredSocialPost, 'id' | 'createdAt' | 'updatedAt'>
  ): Promise<StoredSocialPost> {
    const id = new mongoose.Types.ObjectId().toHexString();
    const now = new Date();
    const stored: StoredSocialPost = {
      ...input,
      id,
      targets: input.targets.map((t) => ({ ...t })),
      createdAt: now,
      updatedAt: now,
    };
    this.items.set(id, stored);
    return { ...stored, targets: stored.targets.map((t) => ({ ...t })) };
  }

  async updateById(
    workspaceId: string,
    postId: string,
    patch: Partial<Omit<StoredSocialPost, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'>>
  ): Promise<StoredSocialPost | null> {
    const existing = this.items.get(postId);
    if (!existing || existing.workspaceId !== workspaceId) return null;
    const updated: StoredSocialPost = {
      ...existing,
      ...patch,
      targets: patch.targets
        ? patch.targets.map((t) => ({ ...t }))
        : existing.targets.map((t) => ({ ...t })),
      updatedAt: new Date(),
    };
    this.items.set(postId, updated);
    return { ...updated, targets: updated.targets.map((t) => ({ ...t })) };
  }

  async updateByIdIfState(
    workspaceId: string,
    postId: string,
    expectedState: PublicationState,
    patch: Partial<Omit<StoredSocialPost, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'>>
  ): Promise<StoredSocialPost | null> {
    const existing = this.items.get(postId);
    if (!existing || existing.workspaceId !== workspaceId || existing.state !== expectedState) {
      return null;
    }
    return this.updateById(workspaceId, postId, patch);
  }
}
