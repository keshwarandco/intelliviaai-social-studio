'use client';

import React, { useEffect, useState } from 'react';
import {
  INDUSTRY_PACKS,
  INDUSTRY_PACK_IDS,
  TARGET_COUNTRIES,
  getRegulationProfile,
  type IndustryPackId,
  type TargetCountry,
} from '@intellivia/shared';
import { apiClient, ApiClientError } from '../../../lib/api-client';
import { useWorkspace } from '../../../lib/workspace-context';
import { RoleGate } from '../../../components/guard/role-gate';

export default function OnboardingPage() {
  const { activeWorkspace, authenticated } = useWorkspace();
  const [country, setCountry] = useState<TargetCountry>(activeWorkspace.country);
  const [brandName, setBrandName] = useState(activeWorkspace.name);
  const [selectedPack, setSelectedPack] = useState<IndustryPackId>('b2b_saas');
  const [overwrite, setOverwrite] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setCountry(activeWorkspace.country);
    setBrandName(activeWorkspace.name);
    setOverwrite(false);
    setStatus(null);
    setError(null);
  }, [activeWorkspace.workspaceId, activeWorkspace.country, activeWorkspace.name, authenticated]);

  const profile = getRegulationProfile(country);

  async function handleBootstrap(packId: IndustryPackId) {
    setSelectedPack(packId);
    setStatus(null);
    setError(null);
    try {
      const res = await apiClient.applyIndustryPack({
        packId,
        brandName: brandName.trim() || undefined,
        country,
        overwrite,
      });
      setStatus(`Bootstrapped "${res.brandKit.brandName}" with pack "${packId}" (${country}).`);
    } catch (err) {
      if (!authenticated && !(err instanceof ApiClientError)) {
        setStatus(`Preview mode: pack staged locally (${INDUSTRY_PACKS[packId].name})`);
        return;
      }
      setError(err instanceof Error ? err.message : 'Failed to bootstrap industry pack');
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Market & Industry Onboarding</h1>
        <p className="mt-1 text-sm text-slate-600">
          Select target market residency and 1-click bootstrap your Brand Kit across 8 industry packs.
        </p>
      </div>

      <section className="grid gap-4 rounded-xl border border-slate-200 bg-white p-5 md:grid-cols-2">
        <label className="block text-xs font-medium text-slate-700">
          Target Country & Data Residency
          <select
            value={country}
            onChange={(e) => setCountry(e.target.value as TargetCountry)}
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            {TARGET_COUNTRIES.map((code) => {
              const p = getRegulationProfile(code);
              return (
                <option key={code} value={code}>
                  {p.name} ({code}) · {p.currency} · {p.dataRegion}
                </option>
              );
            })}
          </select>
        </label>

        <label className="block text-xs font-medium text-slate-700">
          Brand Display Name
          <input
            type="text"
            value={brandName}
            onChange={(e) => setBrandName(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </label>

        <div className="rounded-lg bg-slate-50 p-3 text-xs text-slate-700 md:col-span-2">
          <div className="flex flex-wrap gap-4">
            <span>Gateway: <strong>{profile.paymentGateway.toUpperCase()}</strong> ({profile.taxLabel})</span>
            <span>Privacy: <strong>{profile.consentModel}</strong></span>
            <span>SMS Mode: <strong>{profile.smsMode}</strong></span>
            <span>AI Disclosure Required: <strong>{profile.requiresAiDisclosure ? 'Yes' : 'Optional'}</strong></span>
          </div>
          <label className="mt-3 inline-flex items-center gap-2 text-xs text-slate-600">
            <input
              type="checkbox"
              checked={overwrite}
              onChange={(e) => setOverwrite(e.target.checked)}
            />
            Overwrite existing Brand Kit tone, pillars & prohibited claims
          </label>
        </div>
      </section>

      {error ? (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900">
          {error}
        </div>
      ) : null}

      {status ? (
        <div className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
          {status}
        </div>
      ) : null}

      <div className="grid gap-4 md:grid-cols-2">
        {INDUSTRY_PACK_IDS.map((packId) => {
          const pack = INDUSTRY_PACKS[packId];
          const isSelected = selectedPack === packId;
          return (
            <div
              key={pack.id}
              className={`flex flex-col justify-between rounded-xl border bg-white p-5 shadow-sm ${
                isSelected ? 'border-sky-500 ring-1 ring-sky-500' : 'border-slate-200'
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-base font-semibold text-slate-900">{pack.name}</h2>
                  <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                    {pack.defaultSubjectType}
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-600">{pack.description}</p>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {pack.contentPillars.map((pillar) => (
                    <span
                      key={pillar}
                      className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-700"
                    >
                      {pillar}
                    </span>
                  ))}
                </div>
              </div>

              <div className="mt-4 border-t border-slate-100 pt-3">
                <RoleGate
                  role={activeWorkspace.role}
                  permission="brand:manage"
                  fallback={<span className="text-xs text-slate-400">Requires brand:manage permission</span>}
                >
                  <button
                    type="button"
                    onClick={() => void handleBootstrap(pack.id)}
                    className="w-full rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                  >
                    1-Click Bootstrap Pack
                  </button>
                </RoleGate>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
