'use client';

import React, { useMemo, useState } from 'react';
import { ASPECT_RATIOS, type AspectRatio } from '@intellivia/shared';
import { apiClient, ApiClientError } from '../../../lib/api-client';
import { useWorkspace } from '../../../lib/workspace-context';
import type { AiCopyVariation } from '../../../lib/types';

export default function StudioPage() {
  const { activeWorkspace } = useWorkspace();
  const [channel, setChannel] = useState('linkedin');
  const [prompt, setPrompt] = useState('Launch announcement for compliant social automation');
  const [headline, setHeadline] = useState('Automate Compliant Growth');
  const [subhead, setSubhead] = useState('Built for multi-region brand teams');
  const [format, setFormat] = useState<AspectRatio>('4:5');
  const [primaryColor, setPrimaryColor] = useState('#0F172A');
  const [variations, setVariations] = useState<AiCopyVariation[]>([]);
  const [status, setStatus] = useState<string | null>(null);

  const edgePosterUrl = useMemo(() => {
    const params = new URLSearchParams({
      format,
      headline,
      subhead,
      brandName: activeWorkspace.name,
      primaryColor,
    });
    return `/api/og/creative?${params.toString()}`;
  }, [format, headline, subhead, activeWorkspace.name, primaryColor]);

  async function handleGenerateCopy() {
    setStatus(null);
    try {
      const res = await apiClient.generateCopy({
        channel,
        locale: activeWorkspace.locale,
        prompt,
        count: 2,
      });
      setVariations(res.variations);
      setStatus(`Generated via ${res.provider} (${res.model})${res.isByok ? ' [BYOK]' : ''}`);
    } catch (err) {
      setVariations([
        {
          headline,
          body: `${prompt} — tailored for ${channel} (${activeWorkspace.locale}).`,
          cta: 'Book a live walkthrough',
          hashtags: ['#BrandSafety', '#GrowthOps'],
          claimGuardFlags: [],
          disclaimerAppended: true,
          aiDisclosureAdded: true,
        },
      ]);
      setStatus(err instanceof ApiClientError ? err.message : 'Generated local preview copy');
    }
  }

  async function handlePresignSample() {
    setStatus(null);
    try {
      const res = await apiClient.presignMedia({
        filename: 'creative-poster.png',
        contentType: 'image/png',
        contentLengthBytes: 120_000,
      });
      setStatus(`R2 presigned key ready: ${res.objectKey}`);
    } catch (err) {
      setStatus(err instanceof ApiClientError ? err.message : 'Connect API to sign R2 uploads');
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">AI Copy & Edge Poster Studio</h1>
        <p className="mt-1 text-sm text-slate-600">
          ClaimGuard-filtered copywriting, zero-cost @vercel/og poster rendering, and R2 upload presigning.
        </p>
      </div>

      {status ? (
        <div className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-2 text-xs text-sky-900">
          {status}
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="text-base font-semibold text-slate-900">AI Copy Generator (ClaimGuard)</h2>
          <label className="block text-xs font-medium text-slate-700">
            Target Channel
            <select
              value={channel}
              onChange={(e) => setChannel(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="linkedin">LinkedIn</option>
              <option value="meta_ig">Instagram</option>
              <option value="meta_fb">Facebook</option>
              <option value="x_twitter">X / Twitter</option>
            </select>
          </label>
          <label className="block text-xs font-medium text-slate-700">
            Campaign Brief
            <textarea
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void handleGenerateCopy()}
              className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
            >
              Generate ClaimGuard Copy
            </button>
            <button
              type="button"
              onClick={() => void handlePresignSample()}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Presign R2 Upload
            </button>
          </div>

          <div className="space-y-3 pt-2">
            {variations.map((v, idx) => (
              <div key={idx} className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                {v.headline ? <p className="font-semibold text-slate-900">{v.headline}</p> : null}
                <p className="mt-1 text-slate-700">{v.body}</p>
                <p className="mt-1 text-sky-700">{v.hashtags.join(' ')}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="text-base font-semibold text-slate-900">@vercel/og Edge Poster Preview</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs font-medium text-slate-700">
              Aspect Ratio
              <select
                value={format}
                onChange={(e) => setFormat(e.target.value as AspectRatio)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                {ASPECT_RATIOS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Background Hex
              <input
                type="text"
                value={primaryColor}
                onChange={(e) => setPrimaryColor(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
              />
            </label>
          </div>

          <label className="block text-xs font-medium text-slate-700">
            Poster Headline
            <input
              type="text"
              value={headline}
              onChange={(e) => setHeadline(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </label>

          <label className="block text-xs font-medium text-slate-700">
            Subhead
            <input
              type="text"
              value={subhead}
              onChange={(e) => setSubhead(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </label>

          <div className="overflow-hidden rounded-lg border border-slate-200 bg-slate-100 p-2">
            <img
              src={edgePosterUrl}
              alt="Edge rendered poster preview"
              className="mx-auto max-h-80 w-auto rounded shadow-sm"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
