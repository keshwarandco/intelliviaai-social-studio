'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  ATTRIBUTION_MODELS,
  roleHasPermission,
  type AttributionModel,
  type SupportedCurrency,
} from '@intellivia/shared';
import { phase3Client } from '../../../lib/api-client';
import type { AttributionSummaryRecord } from '../../../lib/phase3-types';
import { useWorkspace } from '../../../lib/workspace-context';
import { RoleGate } from '../../../components/guard/role-gate';

function formatMinor(amountMinor: number, currency: SupportedCurrency): string {
  return `${currency} ${(amountMinor / 100).toFixed(2)}`;
}

export default function AttributionPage() {
  const { activeWorkspace, authenticated } = useWorkspace();
  const [model, setModel] = useState<AttributionModel>('linear');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [summary, setSummary] = useState<AttributionSummaryRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const activeReqRef = useRef(0);

  const canRead = roleHasPermission(activeWorkspace.role, 'analytics:read');

  useEffect(() => {
    const requestId = ++activeReqRef.current;
    const controller = new AbortController();
    setSummary(null);
    setError(null);

    if (!authenticated || !canRead) {
      return () => controller.abort();
    }

    const fromIso = fromDate ? new Date(`${fromDate}T00:00:00.000Z`).toISOString() : undefined;
    const toIso = toDate ? new Date(`${toDate}T23:59:59.999Z`).toISOString() : undefined;

    void phase3Client
      .getAttributionSummary(
        { model, from: fromIso, to: toIso },
        { signal: controller.signal }
      )
      .then((res) => {
        if (controller.signal.aborted || requestId !== activeReqRef.current) return;
        setSummary(res);
      })
      .catch((err) => {
        if (controller.signal.aborted || requestId !== activeReqRef.current) return;
        setError(err instanceof Error ? err.message : 'Failed to load attribution BI summary');
      });

    return () => controller.abort();
  }, [authenticated, canRead, activeWorkspace.workspaceId, model, fromDate, toDate]);

  const currency = summary?.currency ?? activeWorkspace.currency;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Multi-Touch Attribution & ROI BI</h1>
          <p className="mt-1 text-sm text-slate-600">
            First-Touch, Last-Touch & Linear minor-unit revenue attribution across Paid and Organic channels.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Attribution Model"
            value={model}
            onChange={(e) => setModel(e.target.value as AttributionModel)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800"
          >
            {ATTRIBUTION_MODELS.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
          <input
            aria-label="From Date"
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
          />
          <input
            aria-label="To Date"
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
          />
        </div>
      </div>

      {error ? (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-900">
          {error}
        </div>
      ) : null}

      <RoleGate
        role={activeWorkspace.role}
        permission="analytics:read"
        fallback={
          <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
            Attribution BI requires `analytics:read` permission.
          </div>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium text-slate-500">Total Revenue</p>
            <p className="mt-1 text-xl font-bold text-slate-900">
              {summary ? formatMinor(summary.totalRevenueMinor, currency) : '—'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Conversions: {summary?.conversionsCount ?? 0}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium text-slate-500">Ad + Messaging Spend</p>
            <p className="mt-1 text-xl font-bold text-slate-900">
              {summary
                ? formatMinor(summary.totalAdSpendMinor + summary.totalMessagingSpendMinor, currency)
                : '—'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              ROAS: {summary ? `${summary.roas.toFixed(2)}x` : '—'}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium text-slate-500">CPL / CAC</p>
            <p className="mt-1 text-xl font-bold text-slate-900">
              {summary ? formatMinor(summary.cplMinor, currency) : '—'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              CAC: {summary ? formatMinor(summary.cacMinor, currency) : '—'}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium text-slate-500">Paid vs Organic Pipeline</p>
            <p className="mt-1 text-sm font-bold text-slate-900">
              Paid: {summary ? formatMinor(summary.paidPipelineMinor, currency) : '—'}
            </p>
            <p className="mt-1 text-xs text-slate-600">
              Organic: {summary ? formatMinor(summary.organicPipelineMinor, currency) : '—'}
            </p>
          </div>
        </div>

        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="mb-3 text-base font-semibold text-slate-900">
            Channel Breakdown ({model})
          </h2>
          {!summary || summary.channelBreakdown.length === 0 ? (
            <p className="text-xs text-slate-500">No attributed touchpoints in this window.</p>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2 pr-4">Channel</th>
                  <th className="py-2 pr-4">Touches</th>
                  <th className="py-2 pr-4">Attributed Conversions</th>
                  <th className="py-2 pr-4">Attributed Revenue</th>
                  <th className="py-2">ROI</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-slate-800">
                {summary.channelBreakdown.map((row) => (
                  <tr key={row.channel}>
                    <td className="py-2 pr-4 font-semibold">{row.channel}</td>
                    <td className="py-2 pr-4">{row.touches}</td>
                    <td className="py-2 pr-4">{row.attributedConversions.toFixed(2)}</td>
                    <td className="py-2 pr-4">
                      {formatMinor(row.attributedRevenueMinor, currency)}
                    </td>
                    <td className="py-2">{row.roi.toFixed(2)}x</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </RoleGate>
    </div>
  );
}
