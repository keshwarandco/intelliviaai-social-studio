'use client';

import React, { useEffect, useState } from 'react';
import { TARGET_COUNTRIES, getRegulationProfile } from '@intellivia/shared';
import { apiClient, ApiClientError } from '../../../lib/api-client';
import { useWorkspace } from '../../../lib/workspace-context';
import { RoleGate } from '../../../components/guard/role-gate';

export default function CompliancePage() {
  const { activeWorkspace, authenticated } = useWorkspace();
  const [dsarEmail, setDsarEmail] = useState('');
  const [dsarResult, setDsarResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDsarEmail('');
    setDsarResult(null);
    setError(null);
  }, [activeWorkspace.workspaceId, authenticated]);

  async function handleDsar(action: 'export' | 'erase') {
    setDsarResult(null);
    setError(null);
    if (!dsarEmail.trim()) {
      setError('Enter a contact email to run a DSAR request.');
      return;
    }
    try {
      const res =
        action === 'export'
          ? await apiClient.exportDsar({ email: dsarEmail.trim() })
          : await apiClient.eraseDsar({ email: dsarEmail.trim() });
      setDsarResult(`${action.toUpperCase()} completed: ${JSON.stringify(res)}`);
    } catch (err) {
      if (!authenticated && !(err instanceof ApiClientError)) {
        setDsarResult('Preview: connect live API to execute DSAR requests.');
        return;
      }
      setError(err instanceof Error ? err.message : 'DSAR request failed');
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">7-Country Compliance & DSAR Desk</h1>
        <p className="mt-1 text-sm text-slate-600">
          Enforced quiet hours, A2P 10DLC / TRAI DLT / CASL rules, and append-only DSAR export/erasure.
        </p>
      </div>

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
            <tr>
              <th className="px-4 py-3 font-semibold">Market</th>
              <th className="px-4 py-3 font-semibold">Residency</th>
              <th className="px-4 py-3 font-semibold">Consent Model</th>
              <th className="px-4 py-3 font-semibold">Quiet Hours</th>
              <th className="px-4 py-3 font-semibold">SMS / Email / AI Rules</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {TARGET_COUNTRIES.map((code) => {
              const p = getRegulationProfile(code);
              const isCurrent = code === activeWorkspace.country;
              return (
                <tr key={code} className={isCurrent ? 'bg-sky-50/60' : ''}>
                  <td className="px-4 py-3 font-semibold text-slate-900">
                    {p.name} ({p.country})
                  </td>
                  <td className="px-4 py-3 text-slate-700">{p.dataRegion}</td>
                  <td className="px-4 py-3 text-slate-700">{p.consentModel}</td>
                  <td className="px-4 py-3 text-slate-700">
                    {p.quietHours.startHour}:00 – {p.quietHours.endHour}:00
                  </td>
                  <td className="px-4 py-3 text-slate-600">
                    {p.smsMode}
                    {p.requiresDltSms ? ' · TRAI DLT' : ''}
                    {p.requiresA2p10Dlc ? ' · A2P 10DLC' : ''}
                    {p.caslImpliedExpiryMonths ? ` · CASL ${p.caslImpliedExpiryMonths}m` : ''}
                    {p.requiresAiDisclosure ? ' · AI Disclosure' : ''}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <RoleGate
        role={activeWorkspace.role}
        permission="compliance:manage"
        fallback={
          <div className="rounded-xl border border-slate-200 bg-white p-4 text-xs text-slate-600">
            DSAR Export & Erasure requires <strong>compliance:manage</strong> permission.
          </div>
        }
      >
        <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="text-base font-semibold text-slate-900">DSAR Export & Erasure Desk</h2>
          <div className="flex flex-wrap gap-3">
            <input
              type="email"
              value={dsarEmail}
              onChange={(e) => setDsarEmail(e.target.value)}
              placeholder="subject@example.com"
              className="min-w-64 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <button
              type="button"
              onClick={() => void handleDsar('export')}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              Export DSAR Bundle
            </button>
            <button
              type="button"
              onClick={() => void handleDsar('erase')}
              className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-700"
            >
              Execute Erasure (Anonymize PII)
            </button>
          </div>
          {error ? (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900">
              {error}
            </div>
          ) : null}
          {dsarResult ? (
            <pre className="overflow-x-auto rounded-lg bg-slate-900 p-3 text-[11px] text-slate-100">
              {dsarResult}
            </pre>
          ) : null}
        </section>
      </RoleGate>
    </div>
  );
}
