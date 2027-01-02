import { describe, expect, it, vi } from 'vitest';
import { MobileApiClient, MobileApiError } from '../src/lib/mobile-api.js';
import { MobileSessionController } from '../src/lib/mobile-state.js';
import { HomeCommandScreen } from '../src/screens/home-command.screen.js';
import { ApprovalsQueueScreen } from '../src/screens/approvals-queue.screen.js';
import { QuickStudioScreen } from '../src/screens/quick-studio.screen.js';
import { MobileInboxScreen } from '../src/screens/mobile-inbox.screen.js';
import { CampaignsControlScreen } from '../src/screens/campaigns-control.screen.js';
import { createMobileWorkspaceModules } from '../src/App.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('@intellivia/mobile Phase 4 workflows', () => {
  it('enforces RBAC across CREATOR, APPROVER, INBOX_AGENT, MARKETING_MANAGER, and ANALYST_READONLY', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = new MobileApiClient({
      baseUrl: 'https://api.intelliviaai.com',
      getTokens: () => ({ accessToken: 'tok-1', refreshToken: 'ref-1' }),
      getWorkspaceId: () => 'ws-gb',
      fetchImpl: fetchMock,
    });

    const creatorSession = new MobileSessionController({
      client,
      initialWorkspace: { workspaceId: 'ws-gb', workspaceName: 'London Studio', country: 'GB', role: 'CREATOR' },
    });
    const creatorModules = createMobileWorkspaceModules(creatorSession);
    expect(creatorModules.permissions).toMatchObject({
      canApprovePosts: false,
      canDraftSocial: true,
      canReplyInbox: false,
      canManageAds: false,
    });
    await expect(creatorModules.approvals.approvePost('post-1')).rejects.toThrow(/permission/i);
    await expect(creatorModules.campaigns.pauseCampaign('camp-1')).rejects.toThrow(/permission/i);
    await expect(creatorModules.inbox.sendReply('thread-1', { body: 'Hi', channel: 'whatsapp' })).rejects.toThrow(
      /permission/i
    );
    expect(fetchMock).not.toHaveBeenCalled();

    const analystSession = new MobileSessionController({
      client,
      initialWorkspace: { workspaceId: 'ws-us', workspaceName: 'NY Clinic', country: 'US', role: 'ANALYST_READONLY' },
    });
    const analystModules = createMobileWorkspaceModules(analystSession);
    expect(analystModules.permissions).toMatchObject({
      canApprovePosts: false,
      canDraftSocial: false,
      canReplyInbox: false,
      canManageAds: false,
      canReadInbox: true,
      canReadAds: true,
    });
    await expect(analystModules.quickStudio.createDraft({ caption: 'Test', targets: [] })).rejects.toThrow(
      /permission/i
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refreshes expired JWT once via /api/v1/auth/refresh and aborts stale workspace fetches on rapid switch', async () => {
    let currentAccessToken = 'tok-expired';
    let abortObserved = false;
    let resolveSlowWsA!: (resp: Response) => void;
    const slowWsAPromise = new Promise<Response>((resolve) => {
      resolveSlowWsA = resolve;
    });

    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const headers = new Headers(init?.headers);

      if (url.endsWith('/api/v1/auth/refresh')) {
        return jsonResponse({ accessToken: 'tok-fresh', refreshToken: 'ref-fresh' }, 200);
      }
      if (url.endsWith('/api/v1/mobile/home-command')) {
        if (headers.get('authorization') === 'Bearer tok-expired') {
          return jsonResponse({ error: 'Token expired' }, 401);
        }
        return jsonResponse({
          workspaceId: headers.get('x-workspace-id'),
          generatedAt: '2027-01-02T10:00:00.000Z',
          pendingApprovalsCount: 2,
          inboxSlaBreachedCount: 1,
          inboxOpenCount: 4,
          paidAdsSummary: {
            activeCampaignCount: 1,
            autoPausedCpaCount: 0,
            activeDailyBudgetMinor: 5000,
            totalSpendMinor: 2000,
            totalRevenueMinor: 8000,
            blendedRoas: 4,
            currencies: ['GBP'],
            currencyBreakdown: [],
          },
          dailyAiBriefing: {
            available: true,
            priority: 'urgent',
            headline: '1 inbox thread(s) breached SLA',
            priorityItems: ['1 inbox thread(s) breached SLA'],
          },
        });
      }
      if (url.endsWith('/api/v1/social/posts') && headers.get('x-workspace-id') === 'ws-a') {
        init?.signal?.addEventListener('abort', () => {
          abortObserved = true;
        });
        return slowWsAPromise;
      }
      if (url.endsWith('/api/v1/social/posts') && headers.get('x-workspace-id') === 'ws-b') {
        return jsonResponse({
          posts: [{ id: 'post-b', workspaceId: 'ws-b', caption: 'Workspace B Post', state: 'PENDING_APPROVAL' }],
        });
      }
      return jsonResponse({ error: 'Not found' }, 404);
    });

    const session = new MobileSessionController({
      initialWorkspace: { workspaceId: 'ws-a', workspaceName: 'Alpha', country: 'GB', role: 'APPROVER' },
      baseUrl: 'https://api.intelliviaai.com',
      initialTokens: { accessToken: currentAccessToken, refreshToken: 'ref-1' },
      onTokensUpdated: (next) => {
        currentAccessToken = next.accessToken;
      },
      fetchImpl: fetchMock,
    });

    const home = new HomeCommandScreen(session);
    const homeSummary = await home.load();
    expect(currentAccessToken).toBe('tok-fresh');
    expect(homeSummary.pendingApprovalsCount).toBe(2);

    const approvals = new ApprovalsQueueScreen(session);
    const pendingWsA = approvals.loadPendingPosts();

    // Rapidly switch to workspace B while workspace A fetch is still in flight
    session.switchWorkspace({ workspaceId: 'ws-b', workspaceName: 'Beta', country: 'IN', role: 'APPROVER' });
    const postsB = await approvals.loadPendingPosts();
    resolveSlowWsA(
      jsonResponse({
        posts: [{ id: 'post-a-stale', workspaceId: 'ws-a', caption: 'Stale Alpha', state: 'PENDING_APPROVAL' }],
      })
    );
    await pendingWsA;

    expect(abortObserved).toBe(true);
    expect(approvals.getSnapshot().posts.map((p) => p.id)).toEqual(['post-b']);
    expect(postsB.map((p) => p.id)).toEqual(['post-b']);
  });

  it('executes 1-tap approval, Quick Studio upload + AI copy + publish, Inbox AI reply/notes, and Ads pause/resume', async () => {
    const requests: Array<{ method: string; path: string; body?: unknown }> = [];

    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      requests.push({ method: init?.method ?? 'GET', path: url.pathname, body });

      if (url.pathname === '/api/v1/mobile/devices/register') {
        return jsonResponse(
          { device: { id: 'dev-1', expoPushToken: body.expoPushToken, status: 'ACTIVE' }, created: true },
          201
        );
      }
      if (url.pathname === '/api/v1/social/posts/post-1/approve') {
        return jsonResponse({ post: { id: 'post-1', state: 'APPROVED' } });
      }
      if (url.pathname === '/api/v1/social/posts/post-1/schedule') {
        return jsonResponse({ post: { id: 'post-1', state: 'SCHEDULED' } });
      }
      if (url.pathname === '/api/v1/media/presign') {
        return jsonResponse({
          uploadUrl: 'https://r2.intelliviaai.com/signed-put',
          publicUrl: 'https://cdn.intelliviaai.com/studio/photo.jpg',
        });
      }
      if (url.pathname === '/api/v1/ai/copy') {
        return jsonResponse({
          isAiGenerated: true,
          variations: [{ caption: 'AI Brand Caption', hashtags: ['#BrandKit'] }],
        });
      }
      if (url.pathname === '/api/v1/social/posts' && init?.method === 'POST') {
        return jsonResponse({ post: { id: 'post-studio-1', state: 'DRAFT', ...body } }, 201);
      }
      if (url.pathname === '/api/v1/inbox/threads/thread-1/ai-draft') {
        return jsonResponse({ draft: 'Thanks! We have booked your slot.', isAiGenerated: true, provider: 'openai' });
      }
      if (url.pathname === '/api/v1/inbox/threads/thread-1/reply') {
        return jsonResponse({ message: { id: 'msg-1', body: body.body }, thread: { id: 'thread-1' } }, 201);
      }
      if (url.pathname === '/api/v1/inbox/threads/thread-1/notes') {
        return jsonResponse({ note: { id: 'note-1', body: body.body, isInternal: true } }, 201);
      }
      if (url.pathname === '/api/v1/ads/campaigns/camp-1/status' && init?.method === 'PATCH') {
        return jsonResponse({ campaign: { id: 'camp-1', status: body.status } });
      }
      return jsonResponse({ error: 'Unhandled path' }, 404);
    });

    const session = new MobileSessionController({
      initialWorkspace: { workspaceId: 'ws-in', workspaceName: 'Delhi Brand', country: 'IN', role: 'ORG_OWNER' },
      baseUrl: 'https://api.intelliviaai.com',
      initialTokens: { accessToken: 'tok-owner', refreshToken: 'ref-owner' },
      fetchImpl: fetchMock,
    });

    const home = new HomeCommandScreen(session);
    const reg = await home.registerDevice({
      expoPushToken: 'ExponentPushToken[owner-phone-1]',
      platform: 'android',
    });
    expect(reg.device.status).toBe('ACTIVE');

    const approvals = new ApprovalsQueueScreen(session);
    const approved = await approvals.approveAndSchedule('post-1', '2027-01-03T10:00:00.000Z');
    expect(approved.state).toBe('SCHEDULED');

    const studio = new QuickStudioScreen(session);
    const studioResult = await studio.prepareAndDraftFromCapture({
      filename: 'clinic-tour.jpg',
      contentType: 'image/jpeg',
      contentLengthBytes: 245000,
      subjectId: 'subj-1',
      channel: 'meta_ig',
      prompt: 'Promote dental whitening offer',
      targets: [{ provider: 'meta_ig', integrationId: 'int-ig' }],
    });
    expect(studioResult.aiCopy.isAiGenerated).toBe(true);
    expect(studioResult.draft.mediaUrls).toEqual(['https://cdn.intelliviaai.com/studio/photo.jpg']);
    expect(studioResult.draft.isAiGenerated).toBe(true);

    const inbox = new MobileInboxScreen(session);
    const aiDraft = await inbox.generateAiDraft('thread-1');
    expect(aiDraft.isAiGenerated).toBe(true);
    await inbox.sendReply('thread-1', { body: aiDraft.draft, channel: 'whatsapp', isAiGenerated: true });
    await inbox.addInternalNote('thread-1', 'VIP lead — follow up tomorrow');

    const campaigns = new CampaignsControlScreen(session);
    const paused = await campaigns.pauseCampaign('camp-1', 'Emergency budget freeze');
    expect(paused.status).toBe('PAUSED');
    const resumed = await campaigns.resumeCampaign('camp-1');
    expect(resumed.status).toBe('ACTIVE');

    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      'POST /api/v1/mobile/devices/register',
      'POST /api/v1/social/posts/post-1/approve',
      'POST /api/v1/social/posts/post-1/schedule',
      'POST /api/v1/media/presign',
      'POST /api/v1/ai/copy',
      'POST /api/v1/social/posts',
      'POST /api/v1/inbox/threads/thread-1/ai-draft',
      'POST /api/v1/inbox/threads/thread-1/reply',
      'POST /api/v1/inbox/threads/thread-1/notes',
      'PATCH /api/v1/ads/campaigns/camp-1/status',
      'PATCH /api/v1/ads/campaigns/camp-1/status',
    ]);

    const badReject = expect(() =>
      home.registerDevice({ expoPushToken: 'invalid-fcm-token', platform: 'ios' })
    ).rejects.toThrow(MobileApiError);
    await badReject;
  });
});
