import type { PublicationState } from '@intellivia/shared';
import type { MobileSessionController } from '../lib/mobile-state.js';

export interface MobileSocialPostItem {
  id: string;
  workspaceId: string;
  title?: string;
  caption: string;
  state: PublicationState;
  isAiGenerated?: boolean;
  scheduledAt?: string;
}

/**
 * Screen 2: 1-Tap Approval Queue controller (PENDING_APPROVAL posts, approve, and schedule)
 * strictly gated on `social:read` and `social:approve`.
 */
export class ApprovalsQueueScreen {
  private posts: MobileSocialPostItem[] = [];
  private loadedWorkspaceId: string | null = null;

  constructor(private readonly session: MobileSessionController) {}

  getSnapshot(): { workspaceId: string | null; posts: MobileSocialPostItem[] } {
    return { workspaceId: this.loadedWorkspaceId, posts: [...this.posts] };
  }

  async loadPendingPosts(): Promise<MobileSocialPostItem[]> {
    this.session.requirePermission('social:read', 'loading approval queue');
    const outcome = await this.session.runWorkspaceScoped(async (signal, workspace) => {
      const res = await this.session.client.request<{ posts: MobileSocialPostItem[] }>(
        '/api/v1/social/posts',
        { signal }
      );
      return {
        workspaceId: workspace.workspaceId,
        posts: res.posts.filter((p) => p.state === 'PENDING_APPROVAL'),
      };
    });

    if (outcome.stale) {
      return [...this.posts];
    }
    this.loadedWorkspaceId = outcome.data.workspaceId;
    this.posts = outcome.data.posts;
    return [...this.posts];
  }

  async approvePost(postId: string): Promise<MobileSocialPostItem> {
    this.session.requirePermission('social:approve', 'approving social post');
    const res = await this.session.client.request<{ post: MobileSocialPostItem }>(
      `/api/v1/social/posts/${encodeURIComponent(postId)}/approve`,
      { method: 'POST', body: {} }
    );
    this.posts = this.posts.map((p) => (p.id === postId ? res.post : p));
    return res.post;
  }

  async approveAndSchedule(postId: string, scheduledAtIso: string): Promise<MobileSocialPostItem> {
    this.session.requirePermission('social:approve', 'approving social post');
    await this.approvePost(postId);
    const res = await this.session.client.request<{ post: MobileSocialPostItem }>(
      `/api/v1/social/posts/${encodeURIComponent(postId)}/schedule`,
      {
        method: 'POST',
        body: { scheduledAt: scheduledAtIso },
      }
    );
    this.posts = this.posts.map((p) => (p.id === postId ? res.post : p));
    return res.post;
  }
}
