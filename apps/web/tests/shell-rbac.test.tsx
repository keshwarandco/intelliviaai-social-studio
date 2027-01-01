// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  ApprovalActionBar,
  RoleGate,
  WorkspaceRoleBadge,
} from '../src/components/guard/role-gate';
import { WorkspaceSwitcher } from '../src/components/workspace-switcher/workspace-switcher';
import ApprovalsPage from '../src/app/(dashboard)/approvals/page';
import IntegrationsPage from '../src/app/(dashboard)/integrations/page';
import StudioPage from '../src/app/(dashboard)/studio/page';
import { WorkspaceProvider } from '../src/lib/workspace-context';
import { ApiClientError, apiClient } from '../src/lib/api-client';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe('Modular Web Shell RBAC & Branded Client Approver View', () => {
  it('hides destructive publish buttons for CREATOR and shows 1-click Approve for client APPROVER', () => {
    render(<ApprovalActionBar role="CREATOR" postStatus="PENDING_APPROVAL" onApprove={() => {}} />);
    expect(screen.queryByRole('button', { name: /Approve & Schedule/i })).toBeNull();

    render(<ApprovalActionBar role="APPROVER" postStatus="PENDING_APPROVAL" onApprove={() => {}} />);
    expect(screen.getByRole('button', { name: /Approve & Schedule/i })).toBeInTheDocument();
  });

  it('hides Approve & Schedule for ANALYST_READONLY and non-pending statuses, and invokes onApprove', () => {
    const onApprove = vi.fn();
    render(
      <ApprovalActionBar role="ANALYST_READONLY" postStatus="PENDING_APPROVAL" onApprove={onApprove} />
    );
    expect(screen.queryByRole('button', { name: /Approve & Schedule/i })).toBeNull();

    render(<ApprovalActionBar role="APPROVER" postStatus="PUBLISHED" onApprove={onApprove} />);
    expect(screen.queryByRole('button', { name: /Approve & Schedule/i })).toBeNull();

    render(<ApprovalActionBar role="ORG_OWNER" postStatus="PENDING_APPROVAL" onApprove={onApprove} />);
    fireEvent.click(screen.getByRole('button', { name: /Approve & Schedule/i }));
    expect(onApprove).toHaveBeenCalledTimes(1);
  });

  it('gates UI sections with RoleGate and displays WorkspaceRoleBadge', () => {
    render(
      <div>
        <WorkspaceRoleBadge role="APPROVER" />
        <RoleGate role="CREATOR" permission="billing:manage" fallback={<span>Restricted</span>}>
          <button type="button">Manage Billing</button>
        </RoleGate>
        <RoleGate role="ORG_OWNER" permission="billing:manage">
          <button type="button">Upgrade Plan</button>
        </RoleGate>
      </div>
    );

    expect(screen.getByText(/APPROVER/i)).toBeInTheDocument();
    expect(screen.getByText('Restricted')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Manage Billing/i })).toBeNull();
    expect(screen.getByRole('button', { name: /Upgrade Plan/i })).toBeInTheDocument();
  });

  it('renders WorkspaceSwitcher and keeps billingSummary null when authenticated getBillingSummary fails', async () => {
    apiClient.setSession('tok-creator', 'ws-creator-1');
    vi.spyOn(apiClient, 'listWorkspaces').mockResolvedValue({
      workspaces: [
        {
          organizationId: 'org-1',
          workspaceId: 'ws-creator-1',
          name: 'Creator Desk',
          slug: 'creator-desk',
          country: 'GB',
          currency: 'GBP',
          timezone: 'Europe/London',
          locale: 'en-GB',
          dataRegion: 'uk-eu',
          role: 'CREATOR',
        },
      ],
    });
    vi.spyOn(apiClient, 'getBillingSummary').mockRejectedValue(
      new ApiClientError(403, 'Forbidden: billing:read required')
    );

    render(
      <WorkspaceProvider>
        <WorkspaceSwitcher />
      </WorkspaceProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('CREATOR')).toBeInTheDocument();
    });
    expect(screen.queryByText(/Credits: 1200/)).toBeNull();
    expect(screen.getByText(/Credits: —/)).toBeInTheDocument();
  });

  it('does not optimistically flip approval state or inject mock AI copy when authenticated API fails', async () => {
    apiClient.setSession('tok-approver', 'ws-1');
    vi.spyOn(apiClient, 'listWorkspaces').mockResolvedValue({
      workspaces: [
        {
          organizationId: 'org-1',
          workspaceId: 'ws-1',
          name: 'Client Workspace',
          slug: 'client-ws',
          country: 'GB',
          currency: 'GBP',
          timezone: 'Europe/London',
          locale: 'en-GB',
          dataRegion: 'uk-eu',
          role: 'APPROVER',
        },
      ],
    });
    vi.spyOn(apiClient, 'getBillingSummary').mockResolvedValue({
      organizationId: 'org-1',
      gateway: 'stripe',
      currency: 'GBP',
      creditBalance: 50,
      planCode: 'starter',
      subscriptionStatus: 'active',
    });
    vi.spyOn(apiClient, 'listPosts').mockResolvedValue({
      posts: [
        {
          id: 'post-1',
          workspaceId: 'ws-1',
          title: 'Live Pending Post',
          caption: 'Real server caption',
          hashtags: ['#Live'],
          mediaUrls: [],
          aspectRatio: '1:1',
          isAiGenerated: false,
          targets: [{ provider: 'linkedin', integrationId: 'int-1' }],
          state: 'PENDING_APPROVAL',
          reconciliationRequired: false,
          createdAt: '2027-01-01T00:00:00.000Z',
          updatedAt: '2027-01-01T00:00:00.000Z',
        },
      ],
    });
    vi.spyOn(apiClient, 'approvePost').mockRejectedValue(
      new ApiClientError(409, 'Transition blocked by server')
    );
    vi.spyOn(apiClient, 'generateCopy').mockRejectedValue(
      new ApiClientError(402, 'Insufficient credits')
    );

    render(
      <WorkspaceProvider>
        <ApprovalsPage />
        <StudioPage />
      </WorkspaceProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Live Pending Post')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Approve & Schedule/i }));
    await waitFor(() => {
      expect(screen.getByText('Transition blocked by server')).toBeInTheDocument();
    });
    expect(screen.getByText('State: PENDING_APPROVAL')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Generate ClaimGuard Copy/i }));
    await waitFor(() => {
      expect(screen.getByText('Insufficient credits')).toBeInTheDocument();
    });
    expect(screen.queryByText(/#BrandSafety/)).toBeNull();
  });

  it('resets CreativePanel generated/uploaded URLs on workspace switch and ignores stale billing fetches', async () => {
    apiClient.setSession('tok-owner', 'ws-gb');
    vi.spyOn(apiClient, 'listWorkspaces').mockResolvedValue({
      workspaces: [
        {
          organizationId: 'org-1',
          workspaceId: 'ws-gb',
          name: 'UK Desk',
          slug: 'uk-desk',
          country: 'GB',
          currency: 'GBP',
          timezone: 'Europe/London',
          locale: 'en-GB',
          dataRegion: 'uk-eu',
          role: 'ORG_OWNER',
        },
        {
          organizationId: 'org-2',
          workspaceId: 'ws-in',
          name: 'India Desk',
          slug: 'india-desk',
          country: 'IN',
          currency: 'INR',
          timezone: 'Asia/Kolkata',
          locale: 'en-IN',
          dataRegion: 'in',
          role: 'ORG_OWNER',
        },
      ],
    });

    let resolveWs1Billing!: (val: never) => void;
    let billingCall = 0;
    vi.spyOn(apiClient, 'getBillingSummary').mockImplementation(async () => {
      billingCall += 1;
      if (billingCall === 1) {
        return {
          organizationId: 'org-1',
          gateway: 'stripe',
          currency: 'GBP',
          creditBalance: 500,
          planCode: 'growth',
          subscriptionStatus: 'active',
        };
      }
      if (billingCall === 2) {
        return new Promise((resolve) => {
          resolveWs1Billing = resolve as (val: never) => void;
        });
      }
      return {
        organizationId: 'org-2',
        gateway: 'razorpay',
        currency: 'INR',
        creditBalance: 999,
        planCode: 'scale',
        subscriptionStatus: 'active',
      };
    });

    vi.spyOn(apiClient, 'generateImage').mockResolvedValue({
      mode: 'edge_poster',
      workspaceId: 'ws-gb',
      format: '4:5',
      dimensions: { width: 1080, height: 1350 },
      mediaUrl: 'https://cdn.example.test/ws-gb-poster.png',
      isAiGenerated: false,
      costCredits: 0,
    });

    render(
      <WorkspaceProvider>
        <WorkspaceSwitcher />
        <StudioPage />
      </WorkspaceProvider>
    );

    await waitFor(() => {
      expect(screen.getByText(/Credits: 500/)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Render Edge Poster/i }));
    await waitFor(() => {
      expect(screen.getByAltText('Creative visual preview')).toHaveAttribute(
        'src',
        'https://cdn.example.test/ws-gb-poster.png'
      );
    });

    const wsSelect = screen.getByLabelText(/Active Workspace/i);
    // Rapidly switch ws-gb -> ws-gb (triggers slow call #2) -> ws-in (triggers fast call #3)
    fireEvent.change(wsSelect, { target: { value: 'ws-gb' } });
    fireEvent.change(wsSelect, { target: { value: 'ws-in' } });

    await waitFor(() => {
      expect(screen.getByText(/Credits: 999/)).toBeInTheDocument();
    });

    // Resolve stale WS1 billing response with 111; WS2's 999 must not be overwritten
    resolveWs1Billing({
      organizationId: 'org-1',
      gateway: 'stripe',
      currency: 'GBP',
      creditBalance: 111,
      planCode: 'starter',
      subscriptionStatus: 'active',
    } as never);

    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByText(/Credits: 999/)).toBeInTheDocument();
    expect(screen.queryByText(/Credits: 111/)).toBeNull();
    expect(screen.getByAltText('Creative visual preview').getAttribute('src')).toMatch(
      /^\/api\/og\/creative\?/
    );
  });

  it('submits compliance metadata fields from IntegrationsPage', async () => {
    apiClient.setSession('tok-admin', 'ws-in');
    vi.spyOn(apiClient, 'listWorkspaces').mockResolvedValue({
      workspaces: [
        {
          organizationId: 'org-in',
          workspaceId: 'ws-in',
          name: 'India Desk',
          slug: 'india-desk',
          country: 'IN',
          currency: 'INR',
          timezone: 'Asia/Kolkata',
          locale: 'en-IN',
          dataRegion: 'in',
          role: 'WORKSPACE_ADMIN',
        },
      ],
    });
    vi.spyOn(apiClient, 'getBillingSummary').mockResolvedValue({
      organizationId: 'org-in',
      gateway: 'razorpay',
      currency: 'INR',
      creditBalance: 250,
      planCode: 'growth',
      subscriptionStatus: 'active',
    });
    vi.spyOn(apiClient, 'listIntegrations').mockResolvedValue({ integrations: [] });
    const createSpy = vi.spyOn(apiClient, 'createIntegration').mockResolvedValue({
      integration: {
        id: 'int-email-1',
        workspaceId: 'ws-in',
        provider: 'resend_email',
        authMode: 'byo_app_credentials',
        isByok: true,
        status: 'active',
        hasSecrets: true,
        configuredSecretKeys: ['apiKey', 'fromEmail'],
        healthStatus: 'DEGRADED',
        capabilities: { analyticsRead: true },
        metadata: {
          emailDkimVerified: 'true',
          physicalAddress: '42 Residency Rd, Bengaluru 560025',
        },
      },
    });

    render(
      <WorkspaceProvider>
        <IntegrationsPage />
      </WorkspaceProvider>
    );

    await waitFor(() => {
      expect(screen.getByLabelText(/Provider/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText(/Provider/i), { target: { value: 'resend_email' } });
    fireEvent.change(screen.getByLabelText(/Resend API Key/i), { target: { value: 're_live_123' } });
    fireEvent.change(screen.getByLabelText(/Verified From Email/i), {
      target: { value: 'team@brand.in' },
    });
    fireEvent.change(screen.getByLabelText(/DKIM Domain Verified/i), { target: { value: 'true' } });
    fireEvent.change(screen.getByLabelText(/Physical Mailing Address/i), {
      target: { value: '42 Residency Rd, Bengaluru 560025' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Encrypt & Save Integration/i }));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'resend_email',
          metadata: {
            emailDkimVerified: 'true',
            physicalAddress: '42 Residency Rd, Bengaluru 560025',
          },
        })
      );
    });
  });
});
