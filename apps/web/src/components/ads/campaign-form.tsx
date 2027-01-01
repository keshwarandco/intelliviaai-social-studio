'use client';

import React, { useState } from 'react';
import type {
  AdCampaignCreateInput,
  AdPlatform,
  CampaignObjective,
  SupportedCurrency,
  TargetCountry,
} from '@intellivia/shared';

export interface CampaignFormProps {
  currency: SupportedCurrency;
  country: TargetCountry;
  onCreateCampaign: (input: AdCampaignCreateInput) => Promise<boolean>;
}

export function CampaignForm({ currency, country, onCreateCampaign }: CampaignFormProps) {
  const [platform, setPlatform] = useState<AdPlatform>('meta_ads');
  const [name, setName] = useState('');
  const [objective, setObjective] = useState<CampaignObjective>('LEAD_GENERATION');
  const [dailyBudgetMajor, setDailyBudgetMajor] = useState('50');
  const [maxCpaMajor, setMaxCpaMajor] = useState('25');
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const budgetMinor = Math.max(100, Math.round(Number(dailyBudgetMajor || '0') * 100));
    const cpaMinorRaw = Number(maxCpaMajor || '0');
    setBusy(true);
    try {
      const ok = await onCreateCampaign({
        platform,
        name: name.trim() || `${platform} ${objective} Campaign`,
        objective,
        currency,
        dailyBudgetMinor: budgetMinor,
        ...(cpaMinorRaw > 0 ? { maxCpaMinor: Math.round(cpaMinorRaw * 100) } : {}),
        targetCountries: [country],
      });
      if (ok) setName('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-slate-900">Launch Paid Ad Campaign</h2>
        <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-700">
          Ad spend billed to client ad account (0 Intellivia credits)
        </span>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="block text-xs font-medium text-slate-700">
          Ad Platform
          <select
            value={platform}
            onChange={(e) => setPlatform(e.target.value as AdPlatform)}
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            <option value="meta_ads">Meta Ads</option>
            <option value="google_ads">Google Ads</option>
            <option value="linkedin_ads">LinkedIn Ads</option>
          </select>
        </label>

        <label className="block text-xs font-medium text-slate-700">
          Objective
          <select
            value={objective}
            onChange={(e) => setObjective(e.target.value as CampaignObjective)}
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            <option value="LEAD_GENERATION">Lead Generation</option>
            <option value="SALES_CONVERSIONS">Conversions</option>
            <option value="ENGAGEMENT">Engagement</option>
            <option value="TRAFFIC">Traffic</option>
            <option value="AWARENESS">Awareness</option>
          </select>
        </label>

        <label className="block text-xs font-medium text-slate-700">
          Daily Budget ({currency})
          <input
            type="number"
            min="1"
            step="1"
            value={dailyBudgetMajor}
            onChange={(e) => setDailyBudgetMajor(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </label>

        <label className="block text-xs font-medium text-slate-700">
          Auto-Pause Max CPA ({currency})
          <input
            type="number"
            min="0"
            step="1"
            value={maxCpaMajor}
            onChange={(e) => setMaxCpaMajor(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </label>
      </div>

      <label className="block text-xs font-medium text-slate-700">
        Campaign Name
        <input
          type="text"
          value={name}
          placeholder={`Q2 ${country} Growth Campaign`}
          onChange={(e) => setName(e.target.value)}
          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
        />
      </label>

      <button
        type="submit"
        disabled={busy}
        className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
      >
        Launch Ad Campaign
      </button>
    </form>
  );
}
