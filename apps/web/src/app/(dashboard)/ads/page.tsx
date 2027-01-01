'use client';

import React, { useEffect, useRef, useState } from 'react';
import { roleHasPermission, type AdCampaignCreateInput } from '@intellivia/shared';
import { apiClient, ApiClientError } from '../../../lib/api-client';
import type { AdCampaignRecord, ConversionEventRecord } from '../../../lib/types';
import { useWorkspace } from '../../../lib/workspace-context';
import { RoleGate } from '../../../components/guard/role-gate';
import { CampaignForm } from '../../../components/ads/campaign-form';
import { MetricsSummary } from '../../../components/ads/metrics-summary';

export default function AdsPage() {
  const { activeWorkspace, authenticated } = useWorkspace();
  const [campaigns, setCampaigns] = useState<AdCampaignRecord[]>([]);
  const [conversions, setConversions] = useState<ConversionEventRecord[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const activeRequestIdRef = useRef(0);

  useEffect(() => {
    const requestId = ++activeRequestIdRef.current;
    const controller = new AbortController();
    setFeedback(null);
    setError(null);
    setBusyId(null);

    if (!authenticated) {
      setCampaigns([]);
      setConversions([]);
      return () => controller.abort();
    }

    setCampaigns([]);
    setConversions([]);
    void Promise.all([
      apiClient.listCampaigns({ signal: controller.signal }),
      apiClient.listConversions({ signal: controller.signal }),
    ])
      .then(([campRes, convRes]) => {
        if (controller.signal.aborted || requestId !== activeRequestIdRef.current) return;
        setCampaigns(campRes.campaigns);
        setConversions(convRes.conversions);
      })
      .catch((err) => {
        if (controller.signal.aborted || requestId !== activeRequestIdRef.current) return;
        setError(err instanceof Error ? err.message : 'Failed to load Paid Ads workspace data');
      });

    return () => controller.abort();
  }, [authenticated, activeWorkspace.workspaceId]);

  const canManage = roleHasPermission(activeWorkspace.role, 'ads:manage');

  async function handleCreateCampaign(input: AdCampaignCreateInput): Promise<boolean> {
    setFeedback(null);
    setError(null);
    try {
      const { campaign } = await apiClient.createCampaign(input);
      setCampaigns((prev) => [campaign, ...prev]);
      setFeedback(`Queued ${campaign.platform} campaign "${campaign.name}".`);
      return true;
    } catch (err) {
      if (!authenticated && !(err instanceof ApiClientError)) {
        setFeedback('Connect live API to launch campaigns.');
        return false;
      }
      setError(err instanceof Error ? err.message : 'Campaign creation failed');
      return false;
    }
  }

  async function handleToggleStatus(campaign: AdCampaignRecord) {
    const nextStatus = campaign.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE';
    setBusyId(campaign.id);
    setFeedback(null);
    setError(null);
    try {
      const res = await apiClient.toggleCampaignStatus(campaign.id, nextStatus);
      setCampaigns((prev) => prev.map((c) => (c.id === campaign.id ? res.campaign : c)));
      setFeedback(`Updated "${campaign.name}" status to ${res.campaign.status}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Status toggle failed');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Paid Ads & Conversions Engine</h1>
          <p className="mt-1 text-sm text-slate-600">
            Meta, Google & LinkedIn campaign launcher, hourly metrics sync, and SHA-256 CAPI feedback.
          </p>
        </div>
        <span className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700">
          CAPI Conversions Logged: {conversions.length}
        </span>
      </div>

      {error ? (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-900">
          {error}
        </div>
      ) : null}

      {feedback ? (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs text-emerald-900">
          {feedback}
        </div>
      ) : null}

      <RoleGate role={activeWorkspace.role} permission="ads:manage">
        <CampaignForm
          key={activeWorkspace.workspaceId}
          currency={activeWorkspace.currency}
          country={activeWorkspace.country}
          onCreateCampaign={handleCreateCampaign}
        />
      </RoleGate>

      <MetricsSummary
        campaigns={campaigns}
        canManage={canManage}
        busyId={busyId}
        onToggleStatus={handleToggleStatus}
      />
    </div>
  );
}
