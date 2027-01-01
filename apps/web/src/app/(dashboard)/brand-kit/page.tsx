'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ASPECT_RATIOS,
  BRAND_TONES,
  type AspectRatio,
  type BrandTone,
} from '@intellivia/shared';
import { apiClient, ApiClientError } from '../../../lib/api-client';
import { useWorkspace } from '../../../lib/workspace-context';
import { RoleGate } from '../../../components/guard/role-gate';

export default function BrandKitPage() {
  const { activeWorkspace, authenticated } = useWorkspace();
  const [brandName, setBrandName] = useState(activeWorkspace.name);
  const [primaryColor, setPrimaryColor] = useState('#0F172A');
  const [accentColor, setAccentColor] = useState('#38BDF8');
  const [tone, setTone] = useState<BrandTone>('authoritative');
  const [spellingVariant, setSpellingVariant] = useState<'en-GB' | 'en-US'>('en-GB');
  const [defaultAspectRatios, setDefaultAspectRatios] = useState<AspectRatio[]>(['1:1', '4:5']);
  const [prohibitedClaimsText, setProhibitedClaimsText] = useState('guaranteed cure, risk-free');
  const [disclaimersText, setDisclaimersText] = useState('Individual results vary.');
  const [aiDisclosureEnabled, setAiDisclosureEnabled] = useState(true);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const activeRequestIdRef = useRef(0);

  const resetToWorkspaceDefaults = useCallback(() => {
    setBrandName(activeWorkspace.name);
    setPrimaryColor('#0F172A');
    setAccentColor('#38BDF8');
    setTone('authoritative');
    setSpellingVariant(activeWorkspace.country === 'US' ? 'en-US' : 'en-GB');
    setDefaultAspectRatios(['1:1', '4:5']);
    setProhibitedClaimsText('guaranteed cure, risk-free');
    setDisclaimersText('Individual results vary.');
    setAiDisclosureEnabled(true);
  }, [activeWorkspace.name, activeWorkspace.country]);

  useEffect(() => {
    const requestId = ++activeRequestIdRef.current;
    const controller = new AbortController();
    setStatus(null);
    setError(null);
    resetToWorkspaceDefaults();
    if (!authenticated) return () => controller.abort();

    void apiClient
      .getBrandKit({ signal: controller.signal })
      .then(({ brandKit }) => {
        if (controller.signal.aborted || requestId !== activeRequestIdRef.current) return;
        if (!brandKit) {
          resetToWorkspaceDefaults();
          return;
        }
        setBrandName(brandKit.brandName);
        setPrimaryColor(brandKit.primaryColor);
        setAccentColor(brandKit.accentColor ?? '#38BDF8');
        setTone(brandKit.tone);
        setSpellingVariant(brandKit.spellingVariant);
        setDefaultAspectRatios(brandKit.defaultAspectRatios);
        setProhibitedClaimsText(brandKit.prohibitedClaims.join(', '));
        setDisclaimersText(brandKit.mandatoryDisclaimers.join('\n'));
        setAiDisclosureEnabled(brandKit.aiDisclosureEnabled);
      })
      .catch((err) => {
        if (controller.signal.aborted || requestId !== activeRequestIdRef.current) return;
        setError(err instanceof Error ? err.message : 'Failed to load Brand Kit');
      });
    return () => controller.abort();
  }, [authenticated, activeWorkspace.workspaceId, resetToWorkspaceDefaults]);

  function toggleRatio(ratio: AspectRatio) {
    setDefaultAspectRatios((prev) =>
      prev.includes(ratio)
        ? prev.length > 1
          ? prev.filter((r) => r !== ratio)
          : prev
        : [...prev, ratio]
    );
  }

  async function handleSave(event: React.FormEvent) {
    event.preventDefault();
    setStatus(null);
    setError(null);
    const prohibitedClaims = prohibitedClaimsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const mandatoryDisclaimers = disclaimersText
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);

    try {
      await apiClient.upsertBrandKit({
        brandName,
        primaryColor,
        accentColor,
        tone,
        spellingVariant,
        primaryLanguage: activeWorkspace.locale,
        currency: activeWorkspace.currency,
        defaultAspectRatios,
        prohibitedClaims,
        mandatoryDisclaimers,
        aiDisclosureEnabled,
      });
      setStatus('Brand Kit saved and ClaimGuard rules synced.');
    } catch (err) {
      if (!authenticated && !(err instanceof ApiClientError)) {
        setStatus('Saved in local preview state.');
        return;
      }
      setError(err instanceof Error ? err.message : 'Failed to save Brand Kit');
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Brand Kit & ClaimGuard Rules</h1>
        <p className="mt-1 text-sm text-slate-600">
          Configure brand colors, locale spelling, prohibited claims, and mandatory legal disclaimers.
        </p>
      </div>

      {error ? (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900">
          {error}
        </div>
      ) : null}

      {status ? (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          {status}
        </div>
      ) : null}

      <form
        onSubmit={(e) => void handleSave(e)}
        className="space-y-5 rounded-xl border border-slate-200 bg-white p-6 shadow-sm"
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-xs font-medium text-slate-700">
            Brand Name
            <input
              required
              type="text"
              value={brandName}
              onChange={(e) => setBrandName(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </label>

          <label className="block text-xs font-medium text-slate-700">
            Voice & Tone
            <select
              value={tone}
              onChange={(e) => setTone(e.target.value as BrandTone)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              {BRAND_TONES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </label>

          <label className="block text-xs font-medium text-slate-700">
            Primary Color (Hex)
            <div className="mt-1 flex items-center gap-2">
              <input
                type="color"
                value={primaryColor}
                onChange={(e) => setPrimaryColor(e.target.value)}
                className="h-9 w-12 rounded border border-slate-300"
              />
              <input
                type="text"
                value={primaryColor}
                onChange={(e) => setPrimaryColor(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
              />
            </div>
          </label>

          <label className="block text-xs font-medium text-slate-700">
            Accent Color (Hex)
            <div className="mt-1 flex items-center gap-2">
              <input
                type="color"
                value={accentColor}
                onChange={(e) => setAccentColor(e.target.value)}
                className="h-9 w-12 rounded border border-slate-300"
              />
              <input
                type="text"
                value={accentColor}
                onChange={(e) => setAccentColor(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
              />
            </div>
          </label>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <p className="text-xs font-medium text-slate-700">Default Creative Aspect Ratios</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {ASPECT_RATIOS.map((ratio) => (
                <button
                  key={ratio}
                  type="button"
                  onClick={() => toggleRatio(ratio)}
                  className={`rounded-md border px-3 py-1.5 text-xs font-semibold ${
                    defaultAspectRatios.includes(ratio)
                      ? 'border-sky-600 bg-sky-50 text-sky-800'
                      : 'border-slate-300 bg-white text-slate-600'
                  }`}
                >
                  {ratio}
                </button>
              ))}
            </div>
          </div>

          <label className="block text-xs font-medium text-slate-700">
            Spelling & Locale Variant
            <select
              value={spellingVariant}
              onChange={(e) => setSpellingVariant(e.target.value as 'en-GB' | 'en-US')}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="en-GB">en-GB (UK / AU / NZ / IN / EU)</option>
              <option value="en-US">en-US (United States)</option>
            </select>
          </label>
        </div>

        <label className="block text-xs font-medium text-slate-700">
          Prohibited Claims (comma-separated)
          <input
            type="text"
            value={prohibitedClaimsText}
            onChange={(e) => setProhibitedClaimsText(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </label>

        <label className="block text-xs font-medium text-slate-700">
          Mandatory Disclaimers (one per line)
          <textarea
            rows={3}
            value={disclaimersText}
            onChange={(e) => setDisclaimersText(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </label>

        <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
          <input
            type="checkbox"
            checked={aiDisclosureEnabled}
            onChange={(e) => setAiDisclosureEnabled(e.target.checked)}
          />
          Auto-attach EU AI Act / UK transparency disclosure when AI copy is generated
        </label>

        <RoleGate
          role={activeWorkspace.role}
          permission="brand:manage"
          fallback={<p className="text-xs text-slate-500">Read-only view (requires brand:manage)</p>}
        >
          <button
            type="submit"
            className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800"
          >
            Save Brand Kit
          </button>
        </RoleGate>
      </form>
    </div>
  );
}
