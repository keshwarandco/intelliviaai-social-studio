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
});
