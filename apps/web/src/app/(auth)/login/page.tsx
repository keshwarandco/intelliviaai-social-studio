'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { TARGET_COUNTRIES, getRegulationProfile, type TargetCountry } from '@intellivia/shared';
import { apiClient, ApiClientError } from '../../../lib/api-client';
import { useWorkspace } from '../../../lib/workspace-context';

export default function LoginPage() {
  const router = useRouter();
  const { refreshWorkspaces } = useWorkspace();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [organizationName, setOrganizationName] = useState('');
  const [country, setCountry] = useState<TargetCountry>('GB');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const profile = getRegulationProfile(country);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      if (mode === 'login') {
        await apiClient.login({ email, password });
      } else {
        await apiClient.register({
          email,
          password,
          name,
          organizationName: organizationName || undefined,
          country,
        });
      }
      await refreshWorkspaces();
      router.push('/');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Authentication failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-950 p-4">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-white p-6 shadow-xl">
        <div className="mb-6 flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-sky-600">
              app.intelliviaai.com
            </p>
            <h1 className="mt-1 text-xl font-bold text-slate-900">
              {mode === 'login' ? 'Sign in to Studio' : 'Create Organization & Workspace'}
            </h1>
          </div>
          <Link href="/" className="text-xs font-medium text-slate-500 hover:text-slate-900">
            Preview Shell
          </Link>
        </div>

        <div className="mb-5 grid grid-cols-2 rounded-lg bg-slate-100 p-1 text-xs font-semibold">
          <button
            type="button"
            onClick={() => setMode('login')}
            className={`rounded-md py-1.5 ${
              mode === 'login' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => setMode('register')}
            className={`rounded-md py-1.5 ${
              mode === 'register' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Register
          </button>
        </div>

        {error ? (
          <div className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
            {error}
          </div>
        ) : null}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          {mode === 'register' ? (
            <>
              <label className="block text-xs font-medium text-slate-700">
                Full Name
                <input
                  required
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  placeholder="Alex Morgan"
                />
              </label>
              <label className="block text-xs font-medium text-slate-700">
                Organization Name
                <input
                  type="text"
                  value={organizationName}
                  onChange={(e) => setOrganizationName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  placeholder="Northstar Ventures Ltd"
                />
              </label>
              <label className="block text-xs font-medium text-slate-700">
                Market & Data Residency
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
                <span className="mt-1 block text-[11px] text-slate-500">
                  Billing: {profile.paymentGateway.toUpperCase()} ({profile.taxLabel}) · Privacy:{' '}
                  {profile.consentModel}
                </span>
              </label>
            </>
          ) : null}

          <label className="block text-xs font-medium text-slate-700">
            Work Email
            <input
              required
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              placeholder="founder@company.com"
            />
          </label>

          <label className="block text-xs font-medium text-slate-700">
            Password
            <input
              required
              minLength={8}
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </label>

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-lg bg-slate-900 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting
              ? 'Authenticating...'
              : mode === 'login'
                ? 'Sign In'
                : 'Create Workspace'}
          </button>
        </form>
      </div>
    </div>
  );
}
