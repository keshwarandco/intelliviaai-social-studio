'use client';

import React from 'react';
import { getRegulationProfile } from '@intellivia/shared';
import { useWorkspace } from '../../lib/workspace-context';
import { WorkspaceRoleBadge } from '../guard/role-gate';

export function WorkspaceSwitcher() {
  const { workspaces, activeWorkspace, billingSummary, setActiveWorkspaceId } = useWorkspace();
  const profile = getRegulationProfile(activeWorkspace.country);

  return (
    <div className="flex flex-wrap items-center gap-3">
      <label className="flex items-center gap-2 text-xs text-slate-600">
        <span className="hidden font-medium sm:inline">Workspace</span>
        <select
          aria-label="Active Workspace"
          value={activeWorkspace.workspaceId}
          onChange={(e) => setActiveWorkspaceId(e.target.value)}
          className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-900 shadow-sm focus:border-sky-500 focus:outline-none"
        >
          {workspaces.map((ws) => (
            <option key={ws.workspaceId} value={ws.workspaceId}>
              {ws.name} ({ws.country} · {ws.currency})
            </option>
          ))}
        </select>
      </label>

      <div className="flex items-center gap-2">
        <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-1 text-xs font-semibold text-slate-800">
          {activeWorkspace.country} · {profile.currency} ({profile.dataRegion})
        </span>
        <span className="inline-flex items-center rounded-md bg-sky-50 px-2 py-1 text-xs font-semibold text-sky-800">
          {billingSummary ? `Credits: ${billingSummary.creditBalance}` : 'Credits: —'}
        </span>
        <WorkspaceRoleBadge role={activeWorkspace.role} />
      </div>
    </div>
  );
}
