// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AppShell } from '../src/components/shell/app-shell';
import InboxPage from '../src/app/(dashboard)/inbox/page';
import JourneysPage from '../src/app/(dashboard)/journeys/page';
import FunnelsPage from '../src/app/(dashboard)/funnels/page';
import SeoPage from '../src/app/(dashboard)/seo/page';
import AttributionPage from '../src/app/(dashboard)/attribution/page';
import { PublicFunnelClient } from '../src/components/funnels/public-funnel-client';
import { WorkspaceSwitcher } from '../src/components/workspace-switcher/workspace-switcher';
import { WorkspaceProvider } from '../src/lib/workspace-context';
import { apiClient, phase3Client } from '../src/lib/api-client';

vi.mock('next/navigation', () => ({
  usePathname: () => '/inbox',
}));

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (window as unknown as { turnstile?: unknown }).turnstile;
});

function setupWorkspaceMock(
  role: 'INBOX_AGENT' | 'ANALYST_READONLY' | 'MARKETING_MANAGER' | 'ORG_OWNER',
  secondRole?: 'INBOX_AGENT' | 'ANALYST_READONLY' | 'MARKETING_MANAGER'
) {
  apiClient.setSession('tok-phase3', 'ws-gb');
  vi.spyOn(apiClient, 'getBillingSummary').mockRejectedValue(new Error('skip billing'));
  vi.spyOn(apiClient, 'listWorkspaces').mockResolvedValue({
    workspaces: [
      {
        organizationId: 'org-1',
        workspaceId: 'ws-gb',
        name: 'UK Clinic',
        slug: 'uk-clinic',
        country: 'GB',
        currency: 'GBP',
        timezone: 'Europe/London',
        locale: 'en-GB',
        dataRegion: 'uk-eu',
        role,
      },
      ...(secondRole
        ? [
            {
              organizationId: 'org-1',
              workspaceId: 'ws-in',
              name: 'India Clinic',
              slug: 'india-clinic',
              country: 'IN' as const,
              currency: 'INR' as const,
              timezone: 'Asia/Kolkata',
              locale: 'en-IN',
              dataRegion: 'in' as const,
              role: secondRole,
            },
          ]
        : []),
    ],
  });
}

describe('Phase 3 Web UI — Inbox, Journeys, Funnels/CNAMEs, Public go/[slug], SEO/GBP & Attribution', () => {
  it('renders Phase 3 navigation links in AppShell', () => {
    render(
      <WorkspaceProvider>
        <AppShell>
          <div>Child Content</div>
        </AppShell>
      </WorkspaceProvider>
    );

    expect(screen.getByRole('link', { name: /Inbox/i })).toHaveAttribute('href', '/inbox');
    expect(screen.getByRole('link', { name: /Journeys/i })).toHaveAttribute('href', '/journeys');
    expect(screen.getByRole('link', { name: /Funnels/i })).toHaveAttribute('href', '/funnels');
    expect(screen.getByRole('link', { name: /SEO/i })).toHaveAttribute('href', '/seo');
    expect(screen.getByRole('link', { name: /Attribution/i })).toHaveAttribute('href', '/attribution');
  });

  it('uses fetch SSE with Authorization + X-Workspace-Id headers, handles AI draft/reply/note, and aborts stream & stale mutations on workspace switch', async () => {
    setupWorkspaceMock('INBOX_AGENT', 'ANALYST_READONLY');
    const listSignals: AbortSignal[] = [];
    const sseCalls: Array<{ url: string; headers: Headers; signal?: AbortSignal | null }> = [];

    const ssePayload =
      'event: thread.updated\ndata: {"thread":{"id":"thr-1","workspaceId":"ws-gb","organizationId":"org-1","contactName":"Alice Patel (Live)","channel":"whatsapp","externalThreadKey":"wa-1","replyToAddress":"reply+tok1@inbound.intelliviaai.com","status":"OPEN","slaBreached":false,"lastMessageAt":"2027-01-02T00:00:00.000Z","lastDirection":"inbound","unreadCount":1,"messages":[],"createdAt":"2027-01-02T00:00:00.000Z","updatedAt":"2027-01-02T00:00:00.000Z"}}\n\n';

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/v1/inbox/stream')) {
          sseCalls.push({
            url,
            headers: new Headers(init?.headers),
            signal: init?.signal,
          });
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(ssePayload));
              init?.signal?.addEventListener('abort', () => {
                try {
                  controller.close();
                } catch {
                  // already closed
                }
              });
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          });
        }
        return new Response('{}', { status: 200 });
      })
    );

    const threadGb = {
      id: 'thr-1',
      workspaceId: 'ws-gb',
      organizationId: 'org-1',
      contactId: 'cnt-1',
      contactName: 'Alice Patel',
      channel: 'whatsapp' as const,
      externalThreadKey: 'wa-1',
      replyToAddress: 'reply+tok1@inbound.intelliviaai.com',
      status: 'OPEN' as const,
      slaBreached: true,
      lastMessageAt: '2027-01-02T00:00:00.000Z',
      lastDirection: 'inbound' as const,
      unreadCount: 1,
      messages: [
        {
          id: 'msg-1',
          direction: 'inbound' as const,
          channel: 'whatsapp' as const,
          body: 'Do you have weekend slots?',
          mediaUrls: [],
          isInternal: false,
          isAiGenerated: false,
          mentionedUserIds: [],
          createdAt: '2027-01-02T00:00:00.000Z',
        },
      ],
      createdAt: '2027-01-02T00:00:00.000Z',
      updatedAt: '2027-01-02T00:00:00.000Z',
    };

    vi.spyOn(phase3Client, 'listInboxThreads').mockImplementation((_filter, opts) => {
      if (opts?.signal) listSignals.push(opts.signal);
      if (listSignals.length === 1) {
        return Promise.resolve({ threads: [threadGb] });
      }
      return Promise.resolve({
        threads: [{ ...threadGb, id: 'thr-2', workspaceId: 'ws-in', contactName: 'Rohan Mehta' }],
      });
    });

    const aiDraftSpy = vi.spyOn(phase3Client, 'generateInboxAiDraft').mockResolvedValue({
      threadId: 'thr-1',
      draft: 'Yes! We have Saturday morning slots at 10:00 AM.',
      outputWithDisclaimer: 'Yes! We have Saturday morning slots at 10:00 AM.',
      isAiGenerated: true,
      provider: 'openai',
      model: 'gpt-4o-mini',
      brandGrounded: true,
    });

    let resolveSlowReply!: (val: { thread: typeof threadGb; message: typeof threadGb.messages[number] }) => void;
    let replyCall = 0;
    const replySpy = vi.spyOn(phase3Client, 'replyInboxThread').mockImplementation(() => {
      replyCall += 1;
      if (replyCall === 1) {
        return Promise.resolve({
          thread: { ...threadGb, lastDirection: 'outbound' },
          message: {
            id: 'msg-2',
            direction: 'outbound',
            channel: 'whatsapp',
            body: 'Yes! We have Saturday morning slots at 10:00 AM.',
            mediaUrls: [],
            isInternal: false,
            isAiGenerated: true,
            mentionedUserIds: [],
            createdAt: '2027-01-02T00:01:00.000Z',
          },
        });
      }
      return new Promise((resolve) => {
        resolveSlowReply = resolve;
      });
    });

    const noteSpy = vi.spyOn(phase3Client, 'addInboxNote').mockResolvedValue({
      thread: threadGb,
      note: {
        id: 'note-1',
        direction: 'internal',
        channel: 'whatsapp',
        body: 'VIP patient — check priority slot',
        mediaUrls: [],
        isInternal: true,
        isAiGenerated: false,
        mentionedUserIds: [],
        createdAt: '2027-01-02T00:02:00.000Z',
      },
    });

    render(
      <WorkspaceProvider>
        <WorkspaceSwitcher />
        <InboxPage />
      </WorkspaceProvider>
    );

    await waitFor(() => expect(screen.getAllByText(/Alice Patel/i).length).toBeGreaterThan(0));
    await waitFor(() => expect(sseCalls.length).toBeGreaterThanOrEqual(1));
    expect(sseCalls[0]?.headers.get('Authorization')).toBe('Bearer tok-phase3');
    expect(sseCalls[0]?.headers.get('X-Workspace-Id')).toBe('ws-gb');

    fireEvent.click(screen.getByRole('button', { name: /AI Draft Reply/i }));
    await waitFor(() => expect(aiDraftSpy).toHaveBeenCalledWith('thr-1', expect.any(Object)));
    expect(screen.getByText('AI Generated')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Send Reply/i }));
    await waitFor(() =>
      expect(replySpy).toHaveBeenCalledWith(
        'thr-1',
        expect.objectContaining({
          body: 'Yes! We have Saturday morning slots at 10:00 AM.',
          isAiGenerated: true,
        })
      )
    );

    fireEvent.change(screen.getByLabelText(/Internal Note/i), {
      target: { value: 'VIP patient — check priority slot' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Add Internal Note/i }));
    await waitFor(() =>
      expect(noteSpy).toHaveBeenCalledWith(
        'thr-1',
        expect.objectContaining({ body: 'VIP patient — check priority slot', isInternal: true })
      )
    );

    // Start slow mutation then immediately switch workspace before it settles
    fireEvent.change(screen.getByLabelText(/Customer Reply/i), {
      target: { value: 'Stale reply from ws-gb' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Send Reply/i }));

    fireEvent.change(screen.getByRole('combobox', { name: /Active Workspace/i }), {
      target: { value: 'ws-in' },
    });

    await waitFor(() => expect(screen.getAllByText('Rohan Mehta').length).toBeGreaterThan(0));
    expect(listSignals[0]?.aborted).toBe(true);
    expect(sseCalls[0]?.signal?.aborted).toBe(true);

    // Resolve stale ws-gb reply: must NOT overwrite ws-in threads or show ws-gb feedback
    resolveSlowReply?.({
      thread: { ...threadGb, contactName: 'Stale Alice Leak' },
      message: threadGb.messages[0]!,
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(/Stale Alice Leak/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /Send Reply/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Add Internal Note/i })).toBeNull();
  });

  it('creates journeys, toggles status, guards stale workspace mutations, and hides mutation controls for ANALYST_READONLY', async () => {
    setupWorkspaceMock('MARKETING_MANAGER', 'ANALYST_READONLY');
    vi.spyOn(phase3Client, 'listJourneys').mockResolvedValue({
      journeys: [
        {
          id: 'jrn-1',
          workspaceId: 'ws-gb',
          organizationId: 'org-1',
          name: 'Lead Welcome Flow',
          trigger: 'form.submitted',
          status: 'DRAFT',
          nodes: [
            { id: 'n1', type: 'trigger', label: 'Form Submitted', config: {} },
            { id: 'n2', type: 'send_message', label: 'Send Welcome', config: { channel: 'email' } },
          ],
          edges: [{ source: 'n1', target: 'n2' }],
          exitGoals: ['converted', 'unsubscribed'],
          createdAt: '2027-01-02T00:00:00.000Z',
          updatedAt: '2027-01-02T00:00:00.000Z',
        },
      ],
    });
    let resolveSlowEnrollments!: (val: { enrollments: never[] }) => void;
    vi.spyOn(phase3Client, 'listJourneyEnrollments').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSlowEnrollments = resolve as (val: { enrollments: never[] }) => void;
        })
    );
    const createSpy = vi.spyOn(phase3Client, 'createJourney').mockResolvedValue({
      journey: {
        id: 'jrn-2',
        workspaceId: 'ws-gb',
        organizationId: 'org-1',
        name: 'VIP Follow-up',
        trigger: 'contact.created',
        status: 'DRAFT',
        nodes: [{ id: 't1', type: 'trigger', config: {} }],
        edges: [],
        exitGoals: ['converted'],
        createdAt: '2027-01-02T00:00:00.000Z',
        updatedAt: '2027-01-02T00:00:00.000Z',
      },
    });
    const statusSpy = vi.spyOn(phase3Client, 'updateJourneyStatus').mockResolvedValue({
      journey: {
        id: 'jrn-1',
        workspaceId: 'ws-gb',
        organizationId: 'org-1',
        name: 'Lead Welcome Flow',
        trigger: 'form.submitted',
        status: 'ACTIVE',
        nodes: [{ id: 'n1', type: 'trigger', config: {} }],
        edges: [],
        exitGoals: ['converted'],
        createdAt: '2027-01-02T00:00:00.000Z',
        updatedAt: '2027-01-02T00:00:00.000Z',
      },
    });

    render(
      <WorkspaceProvider>
        <WorkspaceSwitcher />
        <JourneysPage />
      </WorkspaceProvider>
    );

    await waitFor(() => expect(screen.getByText('Lead Welcome Flow')).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText(/Journey Name/i), { target: { value: 'VIP Follow-up' } });
    fireEvent.click(screen.getByRole('button', { name: /Create Journey/i }));
    await waitFor(() => expect(createSpy).toHaveBeenCalled());

    const activateBtns = screen.getAllByRole('button', { name: /Activate Journey/i });
    fireEvent.click(activateBtns[1]!);
    await waitFor(() => expect(statusSpy).toHaveBeenCalledWith('jrn-1', 'ACTIVE'));

    // Trigger enrollment fetch then immediately switch workspace -> stale result must be ignored
    fireEvent.click(screen.getAllByRole('button', { name: /View Enrollments/i })[0]!);
    fireEvent.change(screen.getByRole('combobox', { name: /Active Workspace/i }), {
      target: { value: 'ws-in' },
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: /Create Journey/i })).toBeNull());
    resolveSlowEnrollments?.({ enrollments: [] });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(/Enrollments loaded:/i)).toBeNull();
  });

  it('manages Funnels/CNAMEs and enforces separate GDPR consent, Turnstile widget, and real VAPID Push API on public go/[slug]', async () => {
    setupWorkspaceMock('MARKETING_MANAGER');
    vi.spyOn(phase3Client, 'listFunnels').mockResolvedValue({
      funnels: [
        {
          id: 'fun-1',
          workspaceId: 'ws-gb',
          organizationId: 'org-1',
          name: 'Spring Implant Offer',
          slug: 'spring-implant',
          blocks: [{ id: 'b1', type: 'hero', props: { headline: 'Spring Offer' } }],
          turnstileEnabled: true,
          gdprConsentRequired: true,
          status: 'PUBLISHED',
          submissionsCount: 12,
          bookingsCount: 4,
          createdAt: '2027-01-02T00:00:00.000Z',
          updatedAt: '2027-01-02T00:00:00.000Z',
        },
      ],
    });
    vi.spyOn(phase3Client, 'listShortLinks').mockResolvedValue({ shortLinks: [] });
    vi.spyOn(phase3Client, 'listDomains').mockResolvedValue({
      domains: [
        {
          id: 'dom-1',
          workspaceId: 'ws-gb',
          organizationId: 'org-1',
          hostname: 'offers.clinic.example.com',
          purpose: 'funnel',
          provider: 'cloudflare_saas',
          status: 'PENDING_DNS',
          cnameTarget: 'cname.intelliviaai.com',
          createdAt: '2027-01-02T00:00:00.000Z',
          updatedAt: '2027-01-02T00:00:00.000Z',
        },
      ],
    });
    const verifySpy = vi.spyOn(phase3Client, 'verifyDomain').mockResolvedValue({
      domain: {
        id: 'dom-1',
        workspaceId: 'ws-gb',
        organizationId: 'org-1',
        hostname: 'offers.clinic.example.com',
        purpose: 'funnel',
        provider: 'cloudflare_saas',
        status: 'ACTIVE',
        cnameTarget: 'cname.intelliviaai.com',
        createdAt: '2027-01-02T00:00:00.000Z',
        updatedAt: '2027-01-02T00:00:00.000Z',
      },
    });

    render(
      <WorkspaceProvider>
        <FunnelsPage />
      </WorkspaceProvider>
    );

    await waitFor(() => expect(screen.getByText('Spring Implant Offer')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Verify DNS/i }));
    await waitFor(() => expect(verifySpy).toHaveBeenCalledWith('dom-1'));

    cleanup();

    vi.spyOn(phase3Client, 'getPublicFunnel').mockResolvedValue({
      funnel: {
        id: 'fun-1',
        name: 'Spring Implant Offer',
        slug: 'spring-implant',
        blocks: [
          { id: 'b1', type: 'hero', props: { headline: 'Save 20% This Spring', subheadline: 'Book a free consult' } },
          { id: 'b2', type: 'lead_form', props: { ctaLabel: 'Claim Offer' } },
        ],
        turnstileEnabled: true,
        gdprConsentRequired: true,
        status: 'PUBLISHED',
      },
    });
    const submitSpy = vi.spyOn(phase3Client, 'submitPublicFunnel').mockResolvedValue({
      submitted: true,
      funnelId: 'fun-1',
      contactId: 'cnt-99',
      webPushContactToken: 'signed-push-token',
    });
    const pushSpy = vi.spyOn(phase3Client, 'subscribeWebPush').mockResolvedValue({
      subscription: { id: 'sub-1', status: 'active', consentGranted: true },
    });

    // Mock Turnstile widget SDK
    (window as unknown as { turnstile?: unknown }).turnstile = {
      render: (_el: HTMLElement, opts: { callback: (tok: string) => void }) => {
        opts.callback('cf-turnstile-verified');
        return 'widget-1';
      },
      remove: vi.fn(),
    };

    // First verify honest unavailable state when PushManager/VAPID missing
    render(
      <PublicFunnelClient slug="spring-implant" turnstileSiteKey="1x00000000000000000000AA" />
    );
    await waitFor(() => expect(screen.getByText('Save 20% This Spring')).toBeInTheDocument());
    expect(screen.queryByLabelText(/Turnstile Token/i)).toBeNull();
    expect(screen.getByTestId('turnstile-widget-container')).toBeInTheDocument();

    // Clicking Essential Only on cookie banner must NOT check form gdprConsent
    fireEvent.click(screen.getByRole('button', { name: /Essential Only/i }));
    const consentCheckbox = screen.getByLabelText(/I consent to processing my details/i) as HTMLInputElement;
    expect(consentCheckbox.checked).toBe(false);

    fireEvent.change(screen.getByLabelText(/Email Address/i), {
      target: { value: 'patient@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Claim Offer/i }));
    expect(submitSpy).not.toHaveBeenCalled();

    fireEvent.click(consentCheckbox);
    fireEvent.click(screen.getByRole('button', { name: /Claim Offer/i }));
    await waitFor(() =>
      expect(submitSpy).toHaveBeenCalledWith(
        'spring-implant',
        expect.objectContaining({
          email: 'patient@example.com',
          gdprConsent: true,
          turnstileToken: 'cf-turnstile-verified',
        })
      )
    );

    // Without VAPID/PushManager, fake push payload must NEVER be sent
    expect(screen.getByText(/push notifications are unavailable/i)).toBeInTheDocument();
    expect(pushSpy).not.toHaveBeenCalled();

    // Now test first-time visitor with real browser PushManager + ServiceWorker (/sw.js registration) + VAPID key
    cleanup();
    expect(existsSync(path.resolve(process.cwd(), 'public/sw.js'))).toBe(true);
    const realSubscribe = vi.fn().mockResolvedValue({
      toJSON: () => ({
        endpoint: 'https://fcm.googleapis.com/fcm/send/real-sub-id',
        keys: {
          p256dh: 'BRealPublicKeyValueAtLeast16CharsLongForTest',
          auth: 'RealAuthSecret12',
        },
      }),
    });
    const registerSpy = vi.fn().mockResolvedValue({
      pushManager: { subscribe: realSubscribe },
    });
    vi.stubGlobal('Notification', { requestPermission: vi.fn().mockResolvedValue('granted') });
    vi.stubGlobal('PushManager', function PushManagerMock() {});
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: vi.fn().mockResolvedValue(undefined),
        register: registerSpy,
      },
    });

    render(
      <PublicFunnelClient
        slug="spring-implant"
        turnstileSiteKey="1x00000000000000000000AA"
        vapidPublicKey="BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8"
      />
    );
    await waitFor(() => expect(screen.getByLabelText(/Email Address/i)).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText(/Email Address/i), {
      target: { value: 'push@example.com' },
    });
    fireEvent.click(screen.getByLabelText(/I consent to processing my details/i));
    fireEvent.click(screen.getByRole('button', { name: /Claim Offer/i }));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Enable Browser Push Alerts/i })).toBeInTheDocument()
    );
    fireEvent.click(screen.getByRole('button', { name: /Enable Browser Push Alerts/i }));

    await waitFor(() => expect(registerSpy).toHaveBeenCalledWith('/sw.js'));
    await waitFor(() => expect(realSubscribe).toHaveBeenCalled());
    expect(registerSpy.mock.invocationCallOrder[0]).toBeLessThan(
      realSubscribe.mock.invocationCallOrder[0]!
    );
    await waitFor(() =>
      expect(pushSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          endpoint: 'https://fcm.googleapis.com/fcm/send/real-sub-id',
          keys: {
            p256dh: 'BRealPublicKeyValueAtLeast16CharsLongForTest',
            auth: 'RealAuthSecret12',
          },
          contactId: 'cnt-99',
          consentGranted: true,
        }),
        'signed-push-token'
      )
    );
  });

  it('preserves EU AI Act provenance on minor edits to GBP AI drafts and enforces ANALYST_READONLY on /seo & /attribution', async () => {
    setupWorkspaceMock('MARKETING_MANAGER', 'ANALYST_READONLY');
    vi.spyOn(phase3Client, 'listSeoArticles').mockResolvedValue({
      articles: [
        {
          id: 'art-1',
          workspaceId: 'ws-gb',
          organizationId: 'org-1',
          title: 'Dental Implants Guide 2027',
          slug: 'dental-implants-guide-2027',
          targetKeyword: 'dental implants london',
          secondaryKeywords: ['tooth replacement'],
          contentMarkdown: '# Guide',
          publishTargets: ['intellivia_blog'],
          schemaType: 'Article',
          jsonLd: {},
          isAiGenerated: true,
          status: 'PUBLISHED',
          targetResults: [],
          createdAt: '2027-01-02T00:00:00.000Z',
          updatedAt: '2027-01-02T00:00:00.000Z',
        },
      ],
    });
    vi.spyOn(phase3Client, 'listGbpReviews').mockResolvedValue({
      reviews: [
        {
          id: 'rev-1',
          workspaceId: 'ws-gb',
          organizationId: 'org-1',
          externalReviewId: 'ext-rev-1',
          locationName: 'accounts/1/locations/2',
          reviewerName: 'Claire Evans',
          starRating: 5,
          comment: 'Wonderful care and gentle team!',
          status: 'PENDING',
          replyApproved: false,
          createdAt: '2027-01-02T00:00:00.000Z',
          updatedAt: '2027-01-02T00:00:00.000Z',
        },
      ],
    });
    const draftSpy = vi.spyOn(phase3Client, 'generateGbpReviewAiDraft').mockResolvedValue({
      review: {
        id: 'rev-1',
        workspaceId: 'ws-gb',
        organizationId: 'org-1',
        externalReviewId: 'ext-rev-1',
        locationName: 'accounts/1/locations/2',
        reviewerName: 'Claire Evans',
        starRating: 5,
        comment: 'Wonderful care and gentle team!',
        status: 'DRAFTED',
        aiDraftText: 'Thank you so much, Claire! We appreciate your kind review.',
        aiDraftIsAiGenerated: true,
        replyApproved: false,
        createdAt: '2027-01-02T00:00:00.000Z',
        updatedAt: '2027-01-02T00:00:00.000Z',
      },
      draft: 'Thank you so much, Claire! We appreciate your kind review.',
      outputWithDisclaimer: 'Thank you so much, Claire! We appreciate your kind review.',
      isAiGenerated: true,
      provider: 'openai',
      model: 'gpt-4o-mini',
    });
    const approveSpy = vi.spyOn(phase3Client, 'approveGbpReviewReply').mockResolvedValue({
      review: {
        id: 'rev-1',
        workspaceId: 'ws-gb',
        organizationId: 'org-1',
        externalReviewId: 'ext-rev-1',
        locationName: 'accounts/1/locations/2',
        reviewerName: 'Claire Evans',
        starRating: 5,
        comment: 'Wonderful care and gentle team!',
        status: 'REPLIED',
        replyText: 'Thank you so much, Claire! Edited lightly.',
        replyApproved: true,
        replyIsAiGenerated: true,
        createdAt: '2027-01-02T00:00:00.000Z',
        updatedAt: '2027-01-02T00:00:00.000Z',
      },
    });
    const attrSpy = vi.spyOn(phase3Client, 'getAttributionSummary').mockResolvedValue({
      model: 'linear',
      currency: 'GBP',
      totalAdSpendMinor: 10000,
      totalMessagingSpendMinor: 500,
      totalRevenueMinor: 42000,
      conversionsCount: 6,
      cplMinor: 1750,
      cacMinor: 1750,
      roas: 4,
      organicPipelineMinor: 12000,
      paidPipelineMinor: 30000,
      channelBreakdown: [
        {
          channel: 'meta_ads',
          touches: 12,
          attributedConversions: 4,
          attributedRevenueMinor: 30000,
          roi: 2,
        },
      ],
    });

    render(
      <WorkspaceProvider>
        <WorkspaceSwitcher />
        <SeoPage />
        <AttributionPage />
      </WorkspaceProvider>
    );

    await waitFor(() => expect(screen.getByText('Dental Implants Guide 2027')).toBeInTheDocument());
    expect(screen.getByText('AI Generated')).toBeInTheDocument();
    expect(screen.getByText('Claire Evans')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Draft AI Reply/i }));
    await waitFor(() => expect(draftSpy).toHaveBeenCalledWith('rev-1', expect.any(Object)));

    // Edit AI draft lightly -> AI Generated provenance MUST remain intact
    const replyArea = screen.getByLabelText(/Reply for Claire Evans/i);
    fireEvent.change(replyArea, { target: { value: 'Thank you so much, Claire! Edited lightly.' } });
    expect(screen.getAllByText('AI Generated').length).toBe(2);

    fireEvent.click(screen.getByRole('button', { name: /Approve & Post Reply/i }));
    await waitFor(() =>
      expect(approveSpy).toHaveBeenCalledWith(
        'rev-1',
        expect.objectContaining({
          replyText: 'Thank you so much, Claire! Edited lightly.',
          approved: true,
          isAiGenerated: true,
        })
      )
    );

    // Switch to ANALYST_READONLY workspace -> attribution remains visible, SEO mutation controls hidden
    fireEvent.change(screen.getByRole('combobox', { name: /Active Workspace/i }), {
      target: { value: 'ws-in' },
    });

    await waitFor(() => expect(screen.queryByRole('button', { name: /Sync GBP Reviews/i })).toBeNull());
    fireEvent.change(screen.getByLabelText(/Attribution Model/i), {
      target: { value: 'first_touch' },
    });
    await waitFor(() =>
      expect(attrSpy).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'first_touch' }),
        expect.any(Object)
      )
    );
  });

  it('handles SSE message.received and thread.note_added events, refreshes expired tokens on 401, and surfaces persistent stream errors', async () => {
    setupWorkspaceMock('INBOX_AGENT');

    const initialThread = {
      id: 'thr-1',
      workspaceId: 'ws-gb',
      organizationId: 'org-1',
      contactId: 'cnt-1',
      contactName: 'Alice Patel',
      channel: 'whatsapp' as const,
      externalThreadKey: 'wa-1',
      replyToAddress: 'reply+tok1@inbound.intelliviaai.com',
      status: 'OPEN' as const,
      slaBreached: false,
      lastMessageAt: '2027-01-02T00:00:00.000Z',
      lastDirection: 'inbound' as const,
      unreadCount: 1,
      messages: [
        {
          id: 'msg-1',
          direction: 'inbound' as const,
          channel: 'whatsapp' as const,
          body: 'Initial inquiry',
          mediaUrls: [],
          isInternal: false,
          isAiGenerated: false,
          mentionedUserIds: [],
          createdAt: '2027-01-02T00:00:00.000Z',
        },
      ],
      createdAt: '2027-01-02T00:00:00.000Z',
      updatedAt: '2027-01-02T00:00:00.000Z',
    };

    const incomingThread = {
      ...initialThread,
      contactName: 'Alice Patel',
      messages: [
        ...initialThread.messages,
        {
          id: 'msg-2',
          direction: 'inbound' as const,
          channel: 'whatsapp' as const,
          body: 'Live webhook message received',
          mediaUrls: [],
          isInternal: false,
          isAiGenerated: false,
          mentionedUserIds: [],
          createdAt: '2027-01-02T00:01:00.000Z',
        },
      ],
      lastMessageAt: '2027-01-02T00:01:00.000Z',
    };

    const brandNewThread = {
      ...initialThread,
      id: 'thr-new',
      contactName: 'Zara Khan',
      externalThreadKey: 'wa-2',
      messages: [
        {
          id: 'msg-new-1',
          direction: 'inbound' as const,
          channel: 'whatsapp' as const,
          body: 'Brand new thread arrived',
          mediaUrls: [],
          isInternal: false,
          isAiGenerated: false,
          mentionedUserIds: [],
          createdAt: '2027-01-02T00:02:00.000Z',
        },
      ],
    };

    const sseFrames = [
      `event: message.received\ndata: ${JSON.stringify({ thread: incomingThread })}\n\n`,
      `event: message.received\ndata: ${JSON.stringify({ thread: brandNewThread })}\n\n`,
      `event: thread.note_added\ndata: ${JSON.stringify({
        threadId: 'thr-1',
        note: {
          id: 'note-live-1',
          direction: 'internal',
          channel: 'whatsapp',
          body: 'Live team note via SSE',
          mediaUrls: [],
          isInternal: true,
          isAiGenerated: false,
          mentionedUserIds: [],
          createdAt: '2027-01-02T00:03:00.000Z',
        },
      })}\n\n`,
    ].join('');

    let streamAttempt = 0;
    const authHeadersSeen: Array<string | null> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/v1/auth/refresh')) {
          return new Response(JSON.stringify({ accessToken: 'tok-refreshed' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (url.includes('/api/v1/inbox/stream')) {
          streamAttempt += 1;
          authHeadersSeen.push(new Headers(init?.headers).get('Authorization'));
          if (streamAttempt === 1) {
            return new Response(JSON.stringify({ error: 'Expired' }), { status: 401 });
          }
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(sseFrames));
              controller.close();
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          });
        }
        return new Response('{}', { status: 200 });
      })
    );

    vi.spyOn(phase3Client, 'listInboxThreads').mockResolvedValue({ threads: [initialThread] });

    render(
      <WorkspaceProvider>
        <InboxPage />
      </WorkspaceProvider>
    );

    await waitFor(() =>
      expect(screen.getByText('Live webhook message received')).toBeInTheDocument()
    );
    expect(screen.getByText('Live team note via SSE')).toBeInTheDocument();
    expect(screen.getByText('Zara Khan')).toBeInTheDocument();
    expect(authHeadersSeen).toEqual(['Bearer tok-phase3', 'Bearer tok-refreshed']);

    // Verify persistent SSE failure surfaces cleanly in UI error banner
    cleanup();
    setupWorkspaceMock('INBOX_AGENT');
    vi.spyOn(phase3Client, 'listInboxThreads').mockResolvedValue({ threads: [initialThread] });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/inbox/stream')) {
          return new Response(JSON.stringify({ error: 'Stream unavailable' }), { status: 503 });
        }
        return new Response('{}', { status: 200 });
      })
    );

    render(
      <WorkspaceProvider>
        <InboxPage />
      </WorkspaceProvider>
    );

    await waitFor(() => expect(screen.getByText(/SSE stream failed \(503\)/i)).toBeInTheDocument());
  });

  it('JourneyBuilder emits delayMinutes (not minutes) and allows editing send_message, delay, and webhook configs', async () => {
    setupWorkspaceMock('MARKETING_MANAGER');
    const listSpy = vi.spyOn(phase3Client, 'listJourneys').mockResolvedValue({ journeys: [] });
    const createSpy = vi.spyOn(phase3Client, 'createJourney').mockResolvedValue({
      journey: {
        id: 'jrn-custom',
        workspaceId: 'ws-gb',
        organizationId: 'org-1',
        name: 'Edited Nurture',
        trigger: 'form.submitted',
        status: 'DRAFT',
        nodes: [],
        edges: [],
        exitGoals: ['converted'],
        createdAt: '2027-01-02T00:00:00.000Z',
        updatedAt: '2027-01-02T00:00:00.000Z',
      },
    });

    render(
      <WorkspaceProvider>
        <JourneysPage />
      </WorkspaceProvider>
    );

    await waitFor(() => expect(listSpy).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByLabelText(/Journey Name/i)).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText(/Journey Name/i), {
      target: { value: 'Edited Nurture' },
    });

    // Edit default send_message node config
    fireEvent.change(screen.getByLabelText(/Message Body/i), {
      target: { value: 'Hello from edited journey step!' },
    });
    fireEvent.change(screen.getByLabelText(/Email Subject/i), {
      target: { value: 'Custom Subject Line' },
    });

    // Append delay node and verify it uses delayMinutes
    fireEvent.change(screen.getByLabelText(/Add Step Type/i), { target: { value: 'delay' } });
    fireEvent.click(screen.getByRole('button', { name: /Append Node/i }));
    const delayInput = screen.getByLabelText(/Delay Minutes/i) as HTMLInputElement;
    expect(delayInput.value).toBe('60');
    fireEvent.change(delayInput, { target: { value: '15' } });

    // Append webhook node and configure URL
    fireEvent.change(screen.getByLabelText(/Add Step Type/i), { target: { value: 'webhook' } });
    fireEvent.click(screen.getByRole('button', { name: /Append Node/i }));
    fireEvent.change(screen.getByLabelText(/Webhook URL/i), {
      target: { value: 'https://hooks.clinic.example.com/events' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Create Journey/i }));

    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));
    const submitted = createSpy.mock.calls[0]![0];
    const sendNode = submitted.nodes.find((n) => n.type === 'send_message');
    const delayNode = submitted.nodes.find((n) => n.type === 'delay');
    const webhookNode = submitted.nodes.find((n) => n.type === 'webhook');

    expect(sendNode?.config).toEqual(
      expect.objectContaining({
        channel: 'email',
        subject: 'Custom Subject Line',
        body: 'Hello from edited journey step!',
      })
    );
    expect(delayNode?.config).toEqual({ delayMinutes: 15 });
    expect(delayNode?.config).not.toHaveProperty('minutes');
    expect(webhookNode?.config).toEqual(
      expect.objectContaining({ url: 'https://hooks.clinic.example.com/events' })
    );
  });

  it('Service Worker sw.js handles clickUrl, iconUrl, and tag safely on push and notificationclick', async () => {
    const swSource = readFileSync(path.resolve(process.cwd(), 'public/sw.js'), 'utf8');
    const listeners = new Map<string, (event: unknown) => void>();
    const showNotification = vi.fn().mockResolvedValue(undefined);
    const openWindow = vi.fn().mockResolvedValue(undefined);
    const mockSelf = {
      location: { origin: 'https://app.intelliviaai.com' },
      addEventListener: (name: string, fn: (event: unknown) => void) => {
        listeners.set(name, fn);
      },
      registration: { showNotification },
      clients: { openWindow },
    };

    new Function('self', swSource)(mockSelf);

    const pushHandler = listeners.get('push')!;
    const clickHandler = listeners.get('notificationclick')!;
    expect(pushHandler).toBeTypeOf('function');
    expect(clickHandler).toBeTypeOf('function');

    const waitPromises: Promise<unknown>[] = [];
    pushHandler({
      data: {
        json: () => ({
          title: 'Appointment Confirmed',
          body: 'Your consultation is tomorrow.',
          clickUrl: 'https://offers.clinic.example.com/booking/123',
          iconUrl: 'https://cdn.clinic.example.com/logo.png',
          tag: 'booking-123',
        }),
      },
      waitUntil: (p: Promise<unknown>) => waitPromises.push(p),
    });

    expect(showNotification).toHaveBeenCalledWith(
      'Appointment Confirmed',
      expect.objectContaining({
        body: 'Your consultation is tomorrow.',
        icon: 'https://cdn.clinic.example.com/logo.png',
        tag: 'booking-123',
        data: { url: 'https://offers.clinic.example.com/booking/123' },
      })
    );

    clickHandler({
      notification: {
        close: vi.fn(),
        data: { url: 'https://offers.clinic.example.com/booking/123' },
      },
      waitUntil: (p: Promise<unknown>) => waitPromises.push(p),
    });
    expect(openWindow).toHaveBeenCalledWith('https://offers.clinic.example.com/booking/123');

    // Reject unsafe schemes (javascript:, http: cross-origin)
    clickHandler({
      notification: {
        close: vi.fn(),
        data: { clickUrl: 'javascript:alert(1)' },
      },
      waitUntil: (p: Promise<unknown>) => waitPromises.push(p),
    });
    expect(openWindow).toHaveBeenLastCalledWith('/');
    await Promise.all(waitPromises);
  });
});
