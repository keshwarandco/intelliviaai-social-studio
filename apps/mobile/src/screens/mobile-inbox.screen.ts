import type { InboxChannel } from '@intellivia/shared';
import type { MobileSessionController } from '../lib/mobile-state.js';

export interface MobileInboxThreadItem {
  id: string;
  workspaceId: string;
  channel: InboxChannel;
  status: string;
  slaBreached: boolean;
  unreadCount: number;
}

/**
 * Screen 4: Unified Social, WhatsApp & Review Inbox controller
 * strictly gated on `inbox:read` and `inbox:reply`.
 */
export class MobileInboxScreen {
  private threads: MobileInboxThreadItem[] = [];
  private loadedWorkspaceId: string | null = null;

  constructor(private readonly session: MobileSessionController) {}

  getSnapshot(): { workspaceId: string | null; threads: MobileInboxThreadItem[] } {
    return { workspaceId: this.loadedWorkspaceId, threads: [...this.threads] };
  }

  async loadThreads(slaBreachedOnly = false): Promise<MobileInboxThreadItem[]> {
    this.session.requirePermission('inbox:read', 'loading mobile inbox');
    const query = slaBreachedOnly ? '?slaBreached=true' : '';
    const outcome = await this.session.runWorkspaceScoped(async (signal, workspace) => {
      const res = await this.session.client.request<{ threads: MobileInboxThreadItem[] }>(
        `/api/v1/inbox/threads${query}`,
        { signal }
      );
      return { workspaceId: workspace.workspaceId, threads: res.threads };
    });
    if (outcome.stale) return [...this.threads];
    this.loadedWorkspaceId = outcome.data.workspaceId;
    this.threads = outcome.data.threads;
    return [...this.threads];
  }

  async generateAiDraft(threadId: string): Promise<{ draft: string; isAiGenerated: boolean; provider: string }> {
    this.session.requirePermission('inbox:reply', 'generating AI inbox reply draft');
    return this.session.client.request(`/api/v1/inbox/threads/${encodeURIComponent(threadId)}/ai-draft`, {
      method: 'POST',
      body: {},
    });
  }

  async sendReply(
    threadId: string,
    input: { body: string; channel?: InboxChannel; isAiGenerated?: boolean }
  ): Promise<{ message: { id: string; body: string } }> {
    this.session.requirePermission('inbox:reply', 'replying to inbox thread');
    return this.session.client.request(`/api/v1/inbox/threads/${encodeURIComponent(threadId)}/reply`, {
      method: 'POST',
      body: input,
    });
  }

  async addInternalNote(
    threadId: string,
    body: string
  ): Promise<{ note: { id: string; body: string; isInternal: true } }> {
    this.session.requirePermission('inbox:reply', 'adding internal team note');
    return this.session.client.request(`/api/v1/inbox/threads/${encodeURIComponent(threadId)}/notes`, {
      method: 'POST',
      body: { body, isInternal: true },
    });
  }
}
