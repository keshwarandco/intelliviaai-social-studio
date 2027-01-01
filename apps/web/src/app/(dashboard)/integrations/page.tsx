'use client';

import React, { useEffect, useState } from 'react';
import { apiClient, ApiClientError } from '../../../lib/api-client';
import { useWorkspace } from '../../../lib/workspace-context';
import type { IntegrationRecord } from '../../../lib/types';
import { RoleGate } from '../../../components/guard/role-gate';

const PROVIDER_OPTIONS = [
  'meta',
  'linkedin',
  'google_business',
  'youtube',
  'x_twitter',
  'meta_whatsapp_cloud',
  'twilio_sms',
  'msg91_dlt',
  'resend_email',
  'web_push',
  'openai',
  'anthropic',
  'google_gemini',
] as const;

export default function IntegrationsPage() {
  const { activeWorkspace, authenticated } = useWorkspace();
  const [integrations, setIntegrations] = useState<IntegrationRecord[]>([]);
  const [provider, setProvider] = useState<string>('meta');
  const [authMode, setAuthMode] = useState<IntegrationRecord['authMode']>('byo_app_credentials');
  const [accountName, setAccountName] = useState('');
  const [apiKeyOrToken, setApiKeyOrToken] = useState('');
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    if (!authenticated) return;
    void apiClient
      .listIntegrations()
      .then((res) => setIntegrations(res.integrations))
      .catch(() => undefined);
  }, [authenticated, activeWorkspace.workspaceId]);

  async function handleConnect(event: React.FormEvent) {
    event.preventDefault();
    setStatus(null);
    const secrets =
      authMode === 'byo_app_credentials' || authMode === 'system_user_token'
        ? { apiKey: apiKeyOrToken }
        : undefined;
    try {
      const { integration } = await apiClient.createIntegration({
        provider,
        authMode,
        accountName: accountName || undefined,
        secrets,
      });
      setIntegrations((prev) => [integration, ...prev]);
      setApiKeyOrToken('');
      setStatus(`Connected ${integration.provider} (${integration.authMode}) — secrets redacted.`);
    } catch (err) {
      setStatus(err instanceof ApiClientError ? err.message : 'Preview: integration staged');
    }
  }

  async function handleHealthProbe(id: string) {
    setStatus(null);
    try {
      const health = await apiClient.checkIntegrationHealth(id);
      setIntegrations((prev) =>
        prev.map((item) =>
          item.id === id
            ? {
                ...item,
                healthStatus: health.healthStatus as IntegrationRecord['healthStatus'],
                lastError: health.lastError,
              }
            : item
        )
      );
      setStatus(`Health probe: ${health.healthStatus}${health.lastError ? ` — ${health.lastError}` : ''}`);
    } catch (err) {
      setStatus(err instanceof ApiClientError ? err.message : 'Probe failed');
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Dual-Mode Integration Vault & AI BYOK</h1>
        <p className="mt-1 text-sm text-slate-600">
          Connect 1-click OAuth or BYO App Credentials / System User Tokens & AI BYOK keys encrypted per workspace with AES-256-GCM.
        </p>
      </div>

      {status ? (
        <div className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-2 text-xs text-sky-900">
          {status}
        </div>
      ) : null}

      <RoleGate role={activeWorkspace.role} permission="integrations:manage">
        <form
          onSubmit={(e) => void handleConnect(e)}
          className="grid gap-4 rounded-xl border border-slate-200 bg-white p-5 sm:grid-cols-2"
        >
          <label className="block text-xs font-medium text-slate-700">
            Provider (Social, Messaging, Customer web_push, or AI BYOK)
            <select
              value={provider}
              onChange={(e) => setProvider(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              {PROVIDER_OPTIONS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </label>

          <label className="block text-xs font-medium text-slate-700">
            Auth Mode
            <select
              value={authMode}
              onChange={(e) => setAuthMode(e.target.value as IntegrationRecord['authMode'])}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="oauth_managed">OAuth Managed (1-Click)</option>
              <option value="byo_app_credentials">BYO App Credentials / AI BYOK</option>
              <option value="system_user_token">System User Token</option>
              <option value="platform_managed">Platform Managed</option>
            </select>
          </label>

          <label className="block text-xs font-medium text-slate-700">
            Account Label
            <input
              type="text"
              value={accountName}
              onChange={(e) => setAccountName(e.target.value)}
              placeholder="e.g. Official Brand Page"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </label>

          <label className="block text-xs font-medium text-slate-700">
            Secret Token / API Key (write-only, never returned)
            <input
              type="password"
              value={apiKeyOrToken}
              onChange={(e) => setApiKeyOrToken(e.target.value)}
              placeholder="sk-... or EAAG..."
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </label>

          <div className="sm:col-span-2">
            <button
              type="submit"
              className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
            >
              Encrypt & Save Integration
            </button>
          </div>
        </form>
      </RoleGate>

      <div className="space-y-3">
        {integrations.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-xs text-slate-500">
            No workspace integrations saved yet. Use Dual-Mode OAuth or BYO credentials above.
          </div>
        ) : (
          integrations.map((item) => (
            <div
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4"
            >
              <div>
                <p className="text-sm font-semibold text-slate-900">
                  {item.provider} · {item.accountName ?? 'Connected Account'}
                </p>
                <p className="text-xs text-slate-500">
                  Mode: {item.authMode} · Health: <strong>{item.healthStatus}</strong>
                  {item.capabilities.notes ? ` · ${item.capabilities.notes}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleHealthProbe(item.id)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Run Health Probe
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
