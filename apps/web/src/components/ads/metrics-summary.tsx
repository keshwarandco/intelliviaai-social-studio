'use client';

import React from 'react';
import type { AdCampaignRecord } from '../../lib/types';

export interface MetricsSummaryProps {
  campaigns: AdCampaignRecord[];
  canManage: boolean;
  busyId: string | null;
  onToggleStatus: (campaign: AdCampaignRecord) => Promise<void>;
}

function formatMoney(minor: number, currency: string): string {
  return `${currency} ${(minor / 100).toFixed(2)}`;
}

export function MetricsSummary({
  campaigns,
  canManage,
  busyId,
  onToggleStatus,
}: MetricsSummaryProps) {
  const totalSpend = campaigns.reduce((acc, c) => acc + c.latestMetrics.spendMinor, 0);
  const totalConversions = campaigns.reduce((acc, c) => acc + c.latestMetrics.conversions, 0);
  const totalRevenue = campaigns.reduce((acc, c) => acc + c.latestMetrics.revenueMinor, 0);
  const blendedRoas = totalSpend > 0 ? (totalRevenue / totalSpend).toFixed(2) : '0.00';
  const currency = campaigns[0]?.currency ?? 'GBP';

  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Synced Ad Spend</p>
          <p className="mt-1 text-xl font-bold text-slate-900">{formatMoney(totalSpend, currency)}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Attributed Conversions</p>
          <p className="mt-1 text-xl font-bold text-slate-900">{totalConversions}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Blended ROAS</p>
          <p className="mt-1 text-xl font-bold text-emerald-700">{blendedRoas}x</p>
        </div>
      </div>

      <div className="space-y-3">
        {campaigns.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-xs text-slate-500">
            No paid ad campaigns yet for this workspace.
          </div>
        ) : (
          campaigns.map((camp) => (
            <div
              key={camp.id}
              className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
            >
              <div>
                <div className="flex items-center gap-2">
                  <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-800">
                    {camp.platform}
                  </span>
                  <span className="rounded-full bg-sky-100 px-2.5 py-0.5 text-[11px] font-semibold text-sky-900">
                    {camp.status}
                  </span>
                </div>
                <h3 className="mt-1.5 text-sm font-semibold text-slate-900">{camp.name}</h3>
                <p className="mt-1 text-xs text-slate-600">
                  Daily Cap: {formatMoney(camp.dailyBudgetMinor, camp.currency)} · Spend:{' '}
                  {formatMoney(camp.latestMetrics.spendMinor, camp.currency)} · CPL:{' '}
                  {formatMoney(camp.latestMetrics.cplMinor, camp.currency)} · ROAS:{' '}
                  {camp.latestMetrics.roas.toFixed(2)}x
                </p>
              </div>

              {canManage &&
              (camp.status === 'ACTIVE' || camp.status === 'PAUSED' || camp.status === 'AUTO_PAUSED_CPA') ? (
                <button
                  type="button"
                  disabled={busyId === camp.id}
                  onClick={() => void onToggleStatus(camp)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                >
                  {camp.status === 'ACTIVE' ? 'Pause Campaign' : 'Resume Campaign'}
                </button>
              ) : null}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
