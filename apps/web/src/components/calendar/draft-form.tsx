'use client';

import React, { useEffect, useState } from 'react';
import { SOCIAL_PROVIDERS, type SocialProvider } from '@intellivia/shared';
import type { IntegrationRecord } from '../../lib/types';

export interface DraftFormProps {
  integrations: IntegrationRecord[];
  scheduleAt: string;
  onScheduleAtChange: (value: string) => void;
  onSubmitDraft: (input: {
    title?: string;
    caption: string;
    provider: SocialProvider;
    integrationId: string;
  }) => Promise<boolean>;
}

export function DraftForm({
  integrations,
  scheduleAt,
  onScheduleAtChange,
  onSubmitDraft,
}: DraftFormProps) {
  const [title, setTitle] = useState('');
  const [caption, setCaption] = useState('');
  const [provider, setProvider] = useState<SocialProvider>('linkedin');
  const [integrationId, setIntegrationId] = useState('');

  useEffect(() => {
    setIntegrationId(integrations[0]?.id ?? '');
  }, [integrations]);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    const ok = await onSubmitDraft({
      title: title.trim() || undefined,
      caption: caption.trim(),
      provider,
      integrationId: integrationId.trim(),
    });
    if (ok) {
      setTitle('');
      setCaption('');
    }
  }

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="grid gap-3 rounded-xl border border-slate-200 bg-white p-5 sm:grid-cols-2"
    >
      <h2 className="text-sm font-semibold text-slate-900 sm:col-span-2">Create Draft</h2>
      <label className="block text-xs font-medium text-slate-700">
        Post Title (optional)
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Q2 Compliance Spotlight"
          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
      <label className="block text-xs font-medium text-slate-700">
        Social Provider
        <select
          value={provider}
          onChange={(e) => setProvider(e.target.value as SocialProvider)}
          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
        >
          {SOCIAL_PROVIDERS.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-xs font-medium text-slate-700">
        Target Integration
        {integrations.length > 0 ? (
          <select
            value={integrationId}
            onChange={(e) => setIntegrationId(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            {integrations.map((intg) => (
              <option key={intg.id} value={intg.id}>
                {intg.provider} · {intg.accountName ?? intg.id}
              </option>
            ))}
          </select>
        ) : (
          <input
            type="text"
            value={integrationId}
            onChange={(e) => setIntegrationId(e.target.value)}
            placeholder="Integration ID (connect in Integrations)"
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        )}
      </label>
      <label className="block text-xs font-medium text-slate-700">
        Schedule Date/Time (used when scheduling)
        <input
          type="datetime-local"
          value={scheduleAt}
          onChange={(e) => onScheduleAtChange(e.target.value)}
          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
      <label className="block text-xs font-medium text-slate-700 sm:col-span-2">
        Caption
        <textarea
          required
          rows={2}
          value={caption}
          onChange={(e) => setCaption(e.target.value)}
          placeholder="Write your compliant social post caption..."
          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
      <div className="sm:col-span-2">
        <button
          type="submit"
          className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
        >
          Create Draft
        </button>
      </div>
    </form>
  );
}
