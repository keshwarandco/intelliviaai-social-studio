'use client';

import React from 'react';
import {
  roleHasPermission,
  type Permission,
  type PublicationState,
  type WorkspaceRole,
} from '@intellivia/shared';

const ROLE_BADGE_STYLES: Record<WorkspaceRole, string> = {
  ORG_OWNER: 'bg-indigo-100 text-indigo-800 border-indigo-200',
  WORKSPACE_ADMIN: 'bg-blue-100 text-blue-800 border-blue-200',
  MARKETING_MANAGER: 'bg-sky-100 text-sky-800 border-sky-200',
  CREATOR: 'bg-amber-100 text-amber-800 border-amber-200',
  APPROVER: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  INBOX_AGENT: 'bg-violet-100 text-violet-800 border-violet-200',
  ANALYST_READONLY: 'bg-slate-100 text-slate-700 border-slate-200',
};

export function WorkspaceRoleBadge({ role }: { role: WorkspaceRole }) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold tracking-wide ${ROLE_BADGE_STYLES[role]}`}
    >
      {role}
    </span>
  );
}

export interface RoleGateProps {
  role: WorkspaceRole;
  permission: Permission;
  fallback?: React.ReactNode;
  children: React.ReactNode;
}

export function RoleGate({ role, permission, fallback = null, children }: RoleGateProps) {
  if (!roleHasPermission(role, permission)) {
    return <>{fallback}</>;
  }
  return <>{children}</>;
}

export interface ApprovalActionBarProps {
  role: WorkspaceRole;
  postStatus: PublicationState;
  onApprove: () => void;
  onApproveOnly?: () => void;
  onSchedule?: () => void;
  onRequestChanges?: () => void;
  loading?: boolean;
}

export function ApprovalActionBar({
  role,
  postStatus,
  onApprove,
  onApproveOnly,
  onSchedule,
  onRequestChanges,
  loading = false,
}: ApprovalActionBarProps) {
  const canApprove = roleHasPermission(role, 'social:approve');
  const canSchedule = canApprove || roleHasPermission(role, 'social:publish');
  const isPending = postStatus === 'PENDING_APPROVAL';
  const isApproved = postStatus === 'APPROVED';

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
      <div className="flex items-center gap-2 text-xs text-slate-600">
        <span className="font-medium text-slate-900">State: {postStatus}</span>
        <WorkspaceRoleBadge role={role} />
      </div>

      {canApprove && isPending ? (
        <div className="flex flex-wrap items-center gap-2">
          {onRequestChanges ? (
            <button
              type="button"
              disabled={loading}
              onClick={onRequestChanges}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
            >
              Request Changes
            </button>
          ) : null}
          {onApproveOnly ? (
            <button
              type="button"
              disabled={loading}
              onClick={onApproveOnly}
              className="rounded-md border border-emerald-600 bg-white px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 disabled:opacity-50"
            >
              Approve Only
            </button>
          ) : null}
          <button
            type="button"
            disabled={loading}
            onClick={onApprove}
            className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
          >
            {loading ? 'Processing...' : 'Approve & Schedule'}
          </button>
        </div>
      ) : canSchedule && isApproved && onSchedule ? (
        <button
          type="button"
          disabled={loading}
          onClick={onSchedule}
          className="rounded-md bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-sky-700 disabled:opacity-50"
        >
          {loading ? 'Scheduling...' : 'Schedule Approved Post'}
        </button>
      ) : (
        <span className="text-xs text-slate-500">
          {isPending ? 'Awaiting client approver sign-off' : 'No approval action required'}
        </span>
      )}
    </div>
  );
}
