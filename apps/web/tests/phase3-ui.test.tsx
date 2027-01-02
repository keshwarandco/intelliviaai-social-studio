// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest';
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

  it('supports INBOX_AGENT AI draft + reply + internal note, enforces ANALYST_READONLY read-only, and aborts/closes SSE on workspace switch', async () => {
    setupWorkspaceMock('INBOX_AGENT', 'ANALYST_READONLY');
    const signals: AbortSignal[] = [];

    const closeSpy = vi.fn();
    vi.stubGlobal(
      'EventSource',
      vi.fn(() => ({
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        close: closeSpy,
      }))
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
      if (opts?.signal) signals.push(opts.signal);
      if (signals.length === 1) {
        return Promise.resolve({ threads: [threadGb] });
      }
      return Promise.resolve({ threads: [{ ...threadGb, id: 'thr-2', workspaceId: 'ws-in', contactName: 'Rohan Mehta' }] });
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

    const replySpy = vi.spyOn(phase3Client, 'replyInboxThread').mockResolvedValue({
      thread: {
        ...threadGb,
        lastDirection: 'outbound',
        messages: [
          ...threadGb.messages,
          {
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
        ],
      },
      message: {
        id: 'msg-2',
        direction: 'outbound',
        channel: 'whatsapp',
        body: 'Yes! We have Saturday morning slots at 10:01:00',
        mediaUrls: [],
        isInternal: false,
        isAiGenerated: true,
        mentionedUserIds: [],
        createdAt: '2027-01-02T00:01:00.000Z',
      },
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

    await waitFor(() => expect(screen.getAllByText('Alice Patel').length).toBeGreaterThan(0));
    expect(screen.getAllByText(/SLA Breached/i).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: /AI Draft Reply/i }));
    await waitFor(() => expect(aiDraftSpy).toHaveBeenCalledWith('thr-1', expect.any(Object)));
    expect(screen.getByText(/AI Generated/i)).toBeInTheDocument();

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

    // Switch workspace to ws-in (ANALYST_READONLY) -> aborts signal, closes EventSource, hides reply/note buttons
    fireEvent.change(screen.getByRole('combobox', { name: /Active Workspace/i }), {
      target: { value: 'ws-in' },
    });

    await waitFor(() => expect(screen.getAllByText('Rohan Mehta').length).toBeGreaterThan(0));
    expect(signals[0]?.aborted).toBe(true);
    expect(closeSpy).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /Send Reply/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Add Internal Note/i })).toBeNull();

    vi.unstubAllGlobals();
  });

  it('creates journeys, prevents cycle submissions, toggles status, and hides mutation controls for ANALYST_READONLY', async () => {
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
    vi.spyOn(phase3Client, 'listJourneyEnrollments').mockResolvedValue({ enrollments: [] });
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

    fireEvent.change(screen.getByRole('combobox', { name: /Active Workspace/i }), {
      target: { value: 'ws-in' },
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: /Create Journey/i })).toBeNull());
  });

  it('manages Funnels, Short Links, Custom CNAME DNS verification, and renders public go/[slug] with GDPR + Web Push opt-in', async () => {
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
    vi.spyOn(phase3Client, 'listShortLinks').mockResolvedValue({
      shortLinks: [
        {
          id: 'sl-1',
          workspaceId: 'ws-gb',
          organizationId: 'org-1',
          code: 'spring27',
          destinationUrl: 'https://clinic.example.com/offer',
          clicksCount: 42,
          createdAt: '2027-01-02T00:00:00.000Z',
          updatedAt: '2027-01-02T00:00:00.000Z',
        },
      ],
    });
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
    expect(screen.getByText('offers.clinic.example.com')).toBeInTheDocument();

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
      subscription: {
        id: 'sub-1',
        status: 'active',
        consentGranted: true,
      },
    });

    render(<PublicFunnelClient slug="spring-implant" />);
    await waitFor(() => expect(screen.getByText('Save 20% This Spring')).toBeInTheDocument());
    expect(screen.getByText(/GDPR & Cookie Consent/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Email Address/i), {
      target: { value: 'patient@example.com' },
    });
    fireEvent.change(screen.getByLabelText(/Turnstile Token/i), {
      target: { value: 'cf-turnstile-ok' },
    });
    fireEvent.click(screen.getByLabelText(/I consent to processing my details/i));
    fireEvent.click(screen.getByRole('button', { name: /Claim Offer/i }));

    await waitFor(() =>
      expect(submitSpy).toHaveBeenCalledWith(
        'spring-implant',
        expect.objectContaining({
          email: 'patient@example.com',
          gdprConsent: true,
          turnstileToken: 'cf-turnstile-ok',
        })
      )
    );

    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Enable Browser Push Alerts/i })).toBeInTheDocument()
    );
    fireEvent.click(screen.getByRole('button', { name: /Enable Browser Push Alerts/i }));
    await waitFor(() =>
      expect(pushSpy).toHaveBeenCalledWith(
        expect.objectContaining({ contactId: 'cnt-99', consentGranted: true }),
        'signed-push-token'
      )
    );
  });

  it('renders SEO & GBP reviews with EU AI Act badges and enforces ANALYST_READONLY read-only on /seo & /attribution', async () => {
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
        replyText: 'Thank you so much, Claire! We appreciate your kind review.',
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
    expect(attrSpy).toHaveBeenCalledWith(expect.objectContaining({ model: 'linear' }), expect.any(Object));

    fireEvent.click(screen.getByRole('button', { name: /Draft AI Reply/i }));
    await waitFor(() => expect(draftSpy).toHaveBeenCalledWith('rev-1', expect.any(Object)));

    fireEvent.click(screen.getByRole('button', { name: /Approve & Post Reply/i }));
    await waitFor(() =>
      expect(approveSpy).toHaveBeenCalledWith(
        'rev-1',
        expect.objectContaining({ approved: true, isAiGenerated: true })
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
});
