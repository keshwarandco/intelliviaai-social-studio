// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  ApprovalActionBar,
  RoleGate,
  WorkspaceRoleBadge,
} from '../src/components/guard/role-gate';

afterEach(() => {
  cleanup();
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
});
