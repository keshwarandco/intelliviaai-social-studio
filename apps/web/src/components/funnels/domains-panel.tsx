'use client';

import React, { useState } from 'react';
import {
  CUSTOM_DOMAIN_PROVIDERS,
  CUSTOM_DOMAIN_PURPOSES,
  isValidCustomDomainHost,
  type CustomDomainCreateInput,
  type CustomDomainProvider,
  type CustomDomainPurpose,
} from '@intellivia/shared';
import type { CustomDomainRecord, FunnelRecord } from '../../lib/phase3-types';

export interface DomainsPanelProps {
  domains: CustomDomainRecord[];
  funnels: FunnelRecord[];
  canManage: boolean;
  busy: boolean;
  onCreateDomain: (input: CustomDomainCreateInput) => Promise<boolean>;
  onVerifyDomain: (domainId: string) => Promise<void>;
}

export function DomainsPanel({
  domains,
  funnels,
  canManage,
  busy,
  onCreateDomain,
  onVerifyDomain,
}: DomainsPanelProps) {
  const [hostname, setHostname] = useState('');
  const [purpose, setPurpose] = useState<CustomDomainPurpose>('funnel');
  const [provider, setProvider] = useState<CustomDomainProvider>('cloudflare_saas');
  const [targetFunnelId, setTargetFunnelId] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setValidationError(null);
    const trimmed = hostname.trim().toLowerCase();
    if (!isValidCustomDomainHost(trimmed)) {
      setValidationError(
        'Enter a valid public CNAME hostname (no IPs, ports, or intelliviaai.com subdomains).'
      );
      return;
    }
    const ok = await onCreateDomain({
      hostname: trimmed,
      purpose,
      provider,
      ...(targetFunnelId ? { targetFunnelId } : {}),
    });
    if (ok) {
      setHostname('');
      setTargetFunnelId('');
    }
  }

  return (
    <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div>
        <h2 className="text-base font-semibold text-slate-900">
          Custom CNAME Domains & SSL Provisioning
        </h2>
        <p className="mt-0.5 text-xs text-slate-500">
          Connect branded funnel, portal, or blog domains via Cloudflare for SaaS or Vercel.
        </p>
      </div>

      {canManage ? (
        <form onSubmit={handleSubmit} className="space-y-3 rounded-lg border border-slate-100 bg-slate-50 p-3">
          {validationError ? (
            <div className="rounded border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs text-rose-900">
              {validationError}
            </div>
          ) : null}
          <div className="grid gap-3 md:grid-cols-4">
            <div>
              <label htmlFor="domain-hostname" className="block text-xs font-medium text-slate-700">
                Custom Hostname
              </label>
              <input
                id="domain-hostname"
                type="text"
                value={hostname}
                onChange={(e) => setHostname(e.target.value)}
                placeholder="offers.clinic.co.uk"
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
              />
            </div>
            <div>
              <label htmlFor="domain-purpose" className="block text-xs font-medium text-slate-700">
                Purpose
              </label>
              <select
                id="domain-purpose"
                value={purpose}
                onChange={(e) => setPurpose(e.target.value as CustomDomainPurpose)}
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
              >
                {CUSTOM_DOMAIN_PURPOSES.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="domain-provider" className="block text-xs font-medium text-slate-700">
                Provider
              </label>
              <select
                id="domain-provider"
                value={provider}
                onChange={(e) => setProvider(e.target.value as CustomDomainProvider)}
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
              >
                {CUSTOM_DOMAIN_PROVIDERS.map((pr) => (
                  <option key={pr} value={pr}>
                    {pr}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="domain-funnel" className="block text-xs font-medium text-slate-700">
                Target Funnel
              </label>
              <select
                id="domain-funnel"
                value={targetFunnelId}
                onChange={(e) => setTargetFunnelId(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
              >
                <option value="">Workspace Default</option>
                {funnels.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name} (/{f.slug})
                  </option>
                ))}
              </select>
            </div>
          </div>
          <button
            type="submit"
            disabled={busy || !hostname.trim()}
            className="rounded-md bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
          >
            Provision Custom Domain
          </button>
        </form>
      ) : null}

      <div className="space-y-2">
        {domains.length === 0 ? (
          <p className="text-xs text-slate-500">No custom domains provisioned yet.</p>
        ) : (
          domains.map((dom) => (
            <div
              key={dom.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2.5 text-xs"
            >
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-slate-900">{dom.hostname}</span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                      dom.status === 'ACTIVE'
                        ? 'bg-emerald-100 text-emerald-800'
                        : dom.status === 'FAILED'
                          ? 'bg-rose-100 text-rose-800'
                          : dom.status === 'VERIFYING'
                            ? 'bg-sky-100 text-sky-800'
                            : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {dom.status}
                  </span>
                </div>
                <p className="mt-0.5 text-slate-500">
                  CNAME → <code>{dom.cnameTarget}</code> · Provider: {dom.provider} · Purpose:{' '}
                  {dom.purpose}
                </p>
              </div>
              {canManage ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void onVerifyDomain(dom.id)}
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  Verify DNS
                </button>
              ) : null}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
