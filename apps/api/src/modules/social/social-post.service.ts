import { z } from 'zod';
import {
  SocialPostCreateSchema,
  VALID_PUBLICATION_TRANSITIONS,
  type AspectRatio,
  type PublicationState,
  type SocialPostCreateInput,
  type SocialProvider,
} from '@intellivia/shared';
import {
  enqueueOutboxEvent,
  type EnqueueOutboxEventInput,
} from '../../models/outbox-event.model.js';
import type { SocialTargetStatus } from '../../models/social-post.model.js';
import {
  InMemorySocialPostStore,
  MongoSocialPostStore,
  type SocialPostStore,
  type SocialPostTargetRecord,
  type StoredSocialPost,
} from './social-post.store.js';

export {
  InMemorySocialPostStore,
  MongoSocialPostStore,
  type SocialPostStore,
  type SocialPostTargetRecord,
  type StoredSocialPost,
};

export class SocialPostError extends Error {
  public readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'SocialPostError';
    this.statusCode = statusCode;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface TransitionTargetEvidence {
  provider?: SocialProvider | string;
  status?: SocialTargetStatus | string;
  externalPostId?: string;
}

export interface PublicationTransitionEvidence {
  externalPostId?: string;
  targetResults?: TransitionTargetEvidence[];
}

function hasNonEmptyId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Enforces valid publication state transitions and blocks fake PUBLISHED states
 * that lack verified non-empty externalPostId evidence.
 */
export class SocialPostStateMachine {
  static transition(
    current: PublicationState,
    next: PublicationState,
    evidence?: PublicationTransitionEvidence
  ): PublicationState {
    const allowedNext = VALID_PUBLICATION_TRANSITIONS[current] ?? [];
    if (!allowedNext.includes(next)) {
      throw new SocialPostError(
        409,
        `Invalid publication state transition from ${current} to ${next}`
      );
    }

    if (next === 'PUBLISHED') {
      const targets = evidence?.targetResults;
      if (targets && targets.length > 0) {
        const allVerified = targets.every(
          (t) =>
            hasNonEmptyId(t.externalPostId) &&
            t.status !== 'FAILED' &&
            t.status !== 'DELIVERY_UNKNOWN'
        );
        if (!allVerified) {
          throw new SocialPostError(
            409,
            'Cannot transition to PUBLISHED without verified non-empty externalPostId for every target'
          );
        }
      } else if (!hasNonEmptyId(evidence?.externalPostId)) {
        throw new SocialPostError(
          409,
          'Cannot transition to PUBLISHED without verified non-empty externalPostId evidence'
        );
      }
    }

    return next;
  }
}

export const ScheduleSocialPostSchema = z.object({
  scheduledAt: z.string().datetime({ offset: true }).optional(),
});

export interface PublicSocialPost {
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
  scheduledAt?: string;
  approvedByUserId?: string;
  approvedAt?: string;
  publishedAt?: string;
  reconciliationRequired: boolean;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export function toPublicSocialPost(post: StoredSocialPost): PublicSocialPost {
  return {
    id: post.id,
    workspaceId: post.workspaceId,
    ...(post.organizationId ? { organizationId: post.organizationId } : {}),
    ...(post.title !== undefined ? { title: post.title } : {}),
    caption: post.caption,
    hashtags: [...post.hashtags],
    mediaUrls: [...post.mediaUrls],
    aspectRatio: post.aspectRatio,
    ...(post.firstComment !== undefined ? { firstComment: post.firstComment } : {}),
    ...(post.subjectId !== undefined ? { subjectId: post.subjectId } : {}),
    isAiGenerated: post.isAiGenerated,
    targets: post.targets.map((t) => ({ ...t })),
    state: post.state,
    ...(post.scheduledAt ? { scheduledAt: post.scheduledAt.toISOString() } : {}),
    ...(post.approvedByUserId ? { approvedByUserId: post.approvedByUserId } : {}),
    ...(post.approvedAt ? { approvedAt: post.approvedAt.toISOString() } : {}),
    ...(post.publishedAt ? { publishedAt: post.publishedAt.toISOString() } : {}),
    reconciliationRequired: post.reconciliationRequired,
    ...(post.lastError !== undefined ? { lastError: post.lastError } : {}),
    createdAt: post.createdAt.toISOString(),
    updatedAt: post.updatedAt.toISOString(),
  };
}

export interface SocialPostServiceOptions {
  store?: SocialPostStore;
  enqueueOutbox?: (input: EnqueueOutboxEventInput) => Promise<unknown>;
  now?: () => Date;
}

export class SocialPostService {
  private readonly store: SocialPostStore;
  private readonly enqueueOutbox: (input: EnqueueOutboxEventInput) => Promise<unknown>;
  private readonly now: () => Date;

  constructor(options: SocialPostServiceOptions = {}) {
    this.store = options.store ?? new MongoSocialPostStore();
    this.enqueueOutbox = options.enqueueOutbox ?? ((input) => enqueueOutboxEvent(input));
    this.now = options.now ?? (() => new Date());
  }

  async listPosts(workspaceId: string): Promise<PublicSocialPost[]> {
    const rows = await this.store.listByWorkspace(workspaceId);
    return rows.map(toPublicSocialPost);
  }

  async createDraft(
    workspaceId: string,
    rawInput: unknown,
    actorUserId?: string,
    organizationId?: string
  ): Promise<PublicSocialPost> {
    const parsed: SocialPostCreateInput = SocialPostCreateSchema.parse(rawInput);
    const created = await this.store.create({
      workspaceId,
      organizationId,
      title: parsed.title,
      caption: parsed.caption,
      hashtags: parsed.hashtags,
      mediaUrls: parsed.mediaUrls,
      aspectRatio: parsed.aspectRatio,
      firstComment: parsed.firstComment,
      subjectId: parsed.subjectId,
      isAiGenerated: parsed.isAiGenerated,
      targets: parsed.targets.map((t) => ({
        provider: t.provider,
        integrationId: t.integrationId,
        status: 'PENDING',
      })),
      state: 'DRAFT',
      scheduledAt: parsed.scheduledAt ? new Date(parsed.scheduledAt) : undefined,
      createdByUserId: actorUserId,
      reconciliationRequired: false,
    });
    return toPublicSocialPost(created);
  }

  async submitForApproval(workspaceId: string, postId: string): Promise<PublicSocialPost> {
    const post = await this.store.findById(workspaceId, postId);
    if (!post) {
      throw new SocialPostError(404, 'Social post not found');
    }
    const nextState = SocialPostStateMachine.transition(post.state, 'PENDING_APPROVAL');
    const updated = await this.store.updateByIdIfState(workspaceId, postId, post.state, {
      state: nextState,
    });
    if (!updated) {
      throw new SocialPostError(409, 'Social post state changed concurrently');
    }
    return toPublicSocialPost(updated);
  }

  async approvePost(
    workspaceId: string,
    postId: string,
    approverUserId: string
  ): Promise<PublicSocialPost> {
    const post = await this.store.findById(workspaceId, postId);
    if (!post) {
      throw new SocialPostError(404, 'Social post not found');
    }
    const nextState = SocialPostStateMachine.transition(post.state, 'APPROVED');
    const updated = await this.store.updateByIdIfState(workspaceId, postId, post.state, {
      state: nextState,
      approvedByUserId: approverUserId,
      approvedAt: this.now(),
    });
    if (!updated) {
      throw new SocialPostError(409, 'Social post state changed concurrently');
    }
    return toPublicSocialPost(updated);
  }

  async schedulePost(
    workspaceId: string,
    postId: string,
    rawInput: unknown,
    organizationId?: string
  ): Promise<PublicSocialPost> {
    const parsed = ScheduleSocialPostSchema.parse(rawInput ?? {});
    const post = await this.store.findById(workspaceId, postId);
    if (!post) {
      throw new SocialPostError(404, 'Social post not found');
    }

    const previousState = post.state;
    const nextState = SocialPostStateMachine.transition(previousState, 'SCHEDULED');
    const scheduledAt = parsed.scheduledAt
      ? new Date(parsed.scheduledAt)
      : post.scheduledAt ?? this.now();

    const updated = await this.store.updateByIdIfState(workspaceId, postId, previousState, {
      state: nextState,
      scheduledAt,
    });
    if (!updated) {
      throw new SocialPostError(409, 'Social post state changed concurrently');
    }

    try {
      await this.enqueueOutbox({
        workspaceId,
        organizationId: organizationId ?? post.organizationId,
        eventType: 'social.post.scheduled',
        aggregateType: 'SocialPost',
        aggregateId: post.id,
        idempotencyKey: `social.post.scheduled:${post.id}:${scheduledAt.toISOString()}`,
        nextAttemptAt: scheduledAt,
        payload: {
          postId: post.id,
          workspaceId,
          organizationId: organizationId ?? post.organizationId,
          title: post.title,
          caption: post.caption,
          hashtags: post.hashtags,
          mediaUrls: post.mediaUrls,
          firstComment: post.firstComment,
          targets: post.targets.map((t) => ({
            provider: t.provider,
            integrationId: t.integrationId,
          })),
          scheduledAt: scheduledAt.toISOString(),
        },
      });
    } catch (err) {
      try {
        await this.store.updateByIdIfState(workspaceId, postId, nextState, {
          state: previousState,
          scheduledAt: post.scheduledAt,
        });
      } catch (revertErr) {
        console.error(
          JSON.stringify({
            level: 'error',
            event: 'social_post.schedule_revert_failed',
            workspaceId,
            postId,
            error: revertErr instanceof Error ? revertErr.message : String(revertErr),
          })
        );
      }
      throw err;
    }

    return toPublicSocialPost(updated);
  }
}
