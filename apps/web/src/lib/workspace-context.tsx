'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { getRegulationProfile } from '@intellivia/shared';
import { apiClient } from './api-client';
import type { BillingSummary, WorkspaceSummary } from './types';

const PREVIEW_WORKSPACES: WorkspaceSummary[] = [
  {
    organizationId: 'preview-org',
    workspaceId: 'preview-ws-gb',
    name: 'Intellivia HQ (UK)',
    slug: 'intellivia-hq',
    country: 'GB',
    currency: 'GBP',
    timezone: 'Europe/London',
    locale: 'en-GB',
    dataRegion: 'uk-eu',
    role: 'ORG_OWNER',
  },
  {
    organizationId: 'preview-org',
    workspaceId: 'preview-ws-in',
    name: 'India Growth Desk',
    slug: 'india-growth',
    country: 'IN',
    currency: 'INR',
    timezone: 'Asia/Kolkata',
    locale: 'en-IN',
    dataRegion: 'in',
    role: 'APPROVER',
  },
];

export interface WorkspaceContextValue {
  workspaces: WorkspaceSummary[];
  activeWorkspace: WorkspaceSummary;
  billingSummary: BillingSummary | null;
  authenticated: boolean;
  loading: boolean;
  setActiveWorkspaceId: (workspaceId: string) => void;
  refreshWorkspaces: () => Promise<void>;
  logout: () => Promise<void>;
}

const WorkspaceCtx = createContext<WorkspaceContextValue | null>(null);

export function WorkspaceProvider({ children }: { children: React.ReactNode }) {
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>(PREVIEW_WORKSPACES);
  const [activeId, setActiveId] = useState<string>(PREVIEW_WORKSPACES[0].workspaceId);
  const [billingSummary, setBillingSummary] = useState<BillingSummary | null>(null);
  const [authenticated, setAuthenticated] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(false);

  const refreshWorkspaces = useCallback(async () => {
    const token = apiClient.getAccessToken();
    if (!token) {
      setAuthenticated(false);
      setBillingSummary(null);
      return;
    }

    setLoading(true);
    try {
      const res = await apiClient.listWorkspaces();
      if (res.workspaces.length > 0) {
        setWorkspaces(res.workspaces);
        const storedId = apiClient.getActiveWorkspaceId();
        const chosen =
          res.workspaces.find((ws) => ws.workspaceId === storedId)?.workspaceId ??
          res.workspaces[0].workspaceId;
        setActiveId(chosen);
        apiClient.setActiveWorkspaceId(chosen);
        setAuthenticated(true);
        const summary = await apiClient.getBillingSummary().catch(() => null);
        setBillingSummary(summary);
      } else {
        setAuthenticated(false);
        setBillingSummary(null);
      }
    } catch {
      setAuthenticated(false);
      setBillingSummary(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshWorkspaces();
  }, [refreshWorkspaces]);

  const setActiveWorkspaceId = useCallback(
    (workspaceId: string) => {
      setActiveId(workspaceId);
      apiClient.setActiveWorkspaceId(workspaceId);
      if (authenticated) {
        setBillingSummary(null);
        void apiClient.getBillingSummary().then(setBillingSummary).catch(() => setBillingSummary(null));
      }
    },
    [authenticated]
  );

  const logout = useCallback(async () => {
    await apiClient.logout();
    setAuthenticated(false);
    setWorkspaces(PREVIEW_WORKSPACES);
    setActiveId(PREVIEW_WORKSPACES[0].workspaceId);
    setBillingSummary(null);
  }, []);

  const activeWorkspace = useMemo(
    () => workspaces.find((ws) => ws.workspaceId === activeId) ?? workspaces[0],
    [workspaces, activeId]
  );

  const resolvedBilling: BillingSummary | null = useMemo(() => {
    if (authenticated) {
      return billingSummary;
    }
    const profile = getRegulationProfile(activeWorkspace.country);
    return {
      organizationId: activeWorkspace.organizationId,
      gateway: profile.paymentGateway,
      currency: profile.currency,
      creditBalance: 1200,
      planCode: 'growth',
      subscriptionStatus: 'active',
    };
  }, [authenticated, activeWorkspace, billingSummary]);

  const value = useMemo<WorkspaceContextValue>(
    () => ({
      workspaces,
      activeWorkspace,
      billingSummary: resolvedBilling,
      authenticated,
      loading,
      setActiveWorkspaceId,
      refreshWorkspaces,
      logout,
    }),
    [
      workspaces,
      activeWorkspace,
      resolvedBilling,
      authenticated,
      loading,
      setActiveWorkspaceId,
      refreshWorkspaces,
      logout,
    ]
  );

  return <WorkspaceCtx.Provider value={value}>{children}</WorkspaceCtx.Provider>;
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceCtx);
  if (!ctx) {
    throw new Error('useWorkspace must be used inside WorkspaceProvider');
  }
  return ctx;
}
