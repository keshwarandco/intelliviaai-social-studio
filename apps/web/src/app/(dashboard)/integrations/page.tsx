'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { apiClient, ApiClientError } from '../../../lib/api-client';
import {
  INTEGRATION_PROVIDER_OPTIONS,
  buildValidatedMetadata,
  buildValidatedSecrets,
  getProviderComplianceMetadataFields,
  getProviderCredentialFields,
} from '../../../lib/provider-credentials';
import { useWorkspace } from '../../../lib/workspace-context';
import type { IntegrationRecord } from '../../../lib/types';
import { RoleGate } from '../../../components/guard/role-gate';

export default function IntegrationsPage() {
  const { activeWorkspace, authenticated } = useWorkspace();
  const [integrations, setIntegrations] = useState<IntegrationRecord[]>([]);
  const [provider, setProvider] = useState<string>('meta');
  const [authMode, setAuthMode] = useState<IntegrationRecord['authMode']>('byo_app_credentials');
  const [accountName, setAccountName] = useState('');
  const [credentialValues, setCredentialValues] = useState<Record<string, string>>({});
  const [metadataValues, setMetadataValues] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const activeRequestIdRef = useRef(0);

  const credentialFields = useMemo(() => getProviderCredentialFields(provider), [provider]);
  const metadataFields = useMemo(() => getProviderComplianceMetadataFields(provider), [provider]);

  useEffect(() => {
    const requestId = ++activeRequestIdRef.current;
    const controller = new AbortController();
    setIntegrations([]);
    setAccountName('');
    setCredentialValues({});
    setMetadataValues({});
    setStatus(null);
    setError(null);
    if (!authenticated) return () => controller.abort();

    void apiClient
      .listIntegrations({ signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted || requestId !== activeRequestIdRef.current) return;
        setIntegrations(res.integrations);
      })
      .catch((err) => {
        if (controller.signal.aborted || requestId !== activeRequestIdRef.current) return;
        setError(err instanceof Error ? err.message : 'Failed to load integrations');
      });
    return () => controller.abort();
  }, [authenticated, activeWorkspace.workspaceId]);

  function handleProviderChange(nextProvider: string) {
    setProvider(nextProvider);
    setCredentialValues({});
    setMetadataValues({});
    setError(null);
  }

  async function handleConnect(event: React.FormEvent) {
    event.preventDefault();
    setStatus(null);
    setError(null);

    const validation = buildValidatedSecrets(provider, authMode, credentialValues);
    if (!validation.ok) {
      setError(validation.error);
      return;
    }
    const metadata = buildValidatedMetadata(provider, metadataValues, validation.secrets);

    try {
      const { integration } = await apiClient.createIntegration({
        provider,
        authMode,
        accountName: accountName.trim() || undefined,
        secrets: validation.secrets,
        metadata,
      });
      setIntegrations((prev) => [integration, ...prev]);
      setCredentialValues({});
      setMetadataValues({});
      setAccountName('');
      setStatus(`Connected ${integration.provider} (${integration.authMode}) — secrets encrypted & redacted.`);
    } catch (err) {
      if (!authenticated && !(err instanceof ApiClientError)) {
        setStatus('Preview: sign in to encrypt and store workspace credentials.');
        return;
      }
      setError(err instanceof Error ? err.message : 'Failed to save integration');
    }
  }

  async function handleHealthProbe(id: string) {
    setStatus(null);
    setError(null);
    try {
      const health = await apiClient.checkIntegrationHealth(id);
      setIntegrations((prev) =>
        prev.map((item) =>
          item.id === id
            ? {
                ...item,
                healthStatus: health.healthStatus,
                lastError: health.lastError,
              }
            : item
        )
      );
      setStatus(`Health probe: ${health.healthStatus}${health.lastError ? ` — ${health.lastError}` : ''}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Health probe failed');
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

      {error ? (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-900">
          {error}
        </div>
      ) : null}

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
              onChange={(e) => handleProviderChange(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              {INTEGRATION_PROVIDER_OPTIONS.map((p) => (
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

          <label className="block text-xs font-medium text-slate-700 sm:col-span-2">
            Account Label
            <input
              type="text"
              value={accountName}
              onChange={(e) => setAccountName(e.target.value)}
              placeholder="e.g. Official Brand Page"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </label>

          {credentialFields.map((field) => (
            <label key={field.key} className="block text-xs font-medium text-slate-700">
              {field.label}
              {field.required && authMode !== 'platform_managed' && authMode !== 'oauth_managed'
                ? ' *'
                : ''}
              <input
                type={field.secret ? 'password' : 'text'}
                value={credentialValues[field.key] ?? ''}
                onChange={(e) =>
                  setCredentialValues((prev) => ({ ...prev, [field.key]: e.target.value }))
                }
                placeholder={field.placeholder}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </label>
          ))}

          {metadataFields.map((field) => (
            <label key={field.key} className="block text-xs font-medium text-slate-700">
              {field.label}
              {field.kind === 'boolean' ? (
                <select
                  value={metadataValues[field.key] ?? 'false'}
                  onChange={(e) =>
                    setMetadataValues((prev) => ({ ...prev, [field.key]: e.target.value }))
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="false">false</option>
                  <option value="true">true</option>
                </select>
              ) : (
                <input
                  type="text"
                  value={metadataValues[field.key] ?? ''}
                  onChange={(e) =>
                    setMetadataValues((prev) => ({ ...prev, [field.key]: e.target.value }))
                  }
                  placeholder={field.placeholder}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              )}
            </label>
          ))}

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
                  {item.lastError ? ` · ${item.lastError}` : ''}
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
