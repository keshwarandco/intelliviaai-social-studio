'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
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
  const refreshSeqRef = useRef(0);
  const billingSeqRef = useRef(0);
  const refreshAbortRef = useRef<AbortController | null>(null);
  const billingAbortRef = useRef<AbortController | null>(null);

  const refreshWorkspaces = useCallback(async () => {
    refreshAbortRef.current?.abort();
    billingAbortRef.current?.abort();
    const requestId = ++refreshSeqRef.current;
    const controller = new AbortController();
    refreshAbortRef.current = controller;

    const token = apiClient.getAccessToken();
    if (!token) {
      setAuthenticated(false);
      setBillingSummary(null);
      return;
    }

    setLoading(true);
    try {
      const res = await apiClient.listWorkspaces({ signal: controller.signal });
      if (controller.signal.aborted || requestId !== refreshSeqRef.current) return;
      if (res.workspaces.length > 0) {
        setWorkspaces(res.workspaces);
        const storedId = apiClient.getActiveWorkspaceId();
        const chosen =
          res.workspaces.find((ws) => ws.workspaceId === storedId)?.workspaceId ??
          res.workspaces[0].workspaceId;
        setActiveId(chosen);
        apiClient.setActiveWorkspaceId(chosen);
        setAuthenticated(true);
        const billingRequestId = ++billingSeqRef.current;
        const summary = await apiClient
          .getBillingSummary({ signal: controller.signal })
          .catch(() => null);
        if (
          controller.signal.aborted ||
          requestId !== refreshSeqRef.current ||
          billingRequestId !== billingSeqRef.current
        ) {
          return;
        }
        setBillingSummary(summary);
      } else {
        setAuthenticated(false);
        setBillingSummary(null);
      }
    } catch {
      if (controller.signal.aborted || requestId !== refreshSeqRef.current) return;
      setAuthenticated(false);
      setBillingSummary(null);
    } finally {
      if (requestId === refreshSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void refreshWorkspaces();
    return () => {
      refreshAbortRef.current?.abort();
      billingAbortRef.current?.abort();
    };
  }, [refreshWorkspaces]);

  const setActiveWorkspaceId = useCallback(
    (workspaceId: string) => {
      billingAbortRef.current?.abort();
      const billingRequestId = ++billingSeqRef.current;
      const controller = new AbortController();
      billingAbortRef.current = controller;

      setActiveId(workspaceId);
      apiClient.setActiveWorkspaceId(workspaceId);
      if (authenticated) {
        setBillingSummary(null);
        void apiClient
          .getBillingSummary({ signal: controller.signal })
          .then((summary) => {
            if (controller.signal.aborted || billingRequestId !== billingSeqRef.current) return;
            setBillingSummary(summary);
          })
          .catch(() => {
            if (controller.signal.aborted || billingRequestId !== billingSeqRef.current) return;
            setBillingSummary(null);
          });
      }
    },
    [authenticated]
  );

  const logout = useCallback(async () => {
    refreshAbortRef.current?.abort();
    billingAbortRef.current?.abort();
    refreshSeqRef.current += 1;
    billingSeqRef.current += 1;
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
