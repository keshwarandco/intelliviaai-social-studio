'use client';

import React, { useEffect, useRef, useState } from 'react';
import { apiClient, ApiClientError } from '../../../lib/api-client';
import { useWorkspace } from '../../../lib/workspace-context';
import type { AiCopyVariation } from '../../../lib/types';
import { CreativePanel } from '../../../components/studio/creative-panel';
import { VideoStudioTab } from '../../../components/studio/video-studio-tab';

export default function StudioPage() {
  const { activeWorkspace, authenticated } = useWorkspace();
  const [channel, setChannel] = useState('linkedin');
  const [prompt, setPrompt] = useState('Launch announcement for compliant social automation');
  const [variations, setVariations] = useState<AiCopyVariation[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const activeWsRef = useRef(activeWorkspace.workspaceId);
  activeWsRef.current = activeWorkspace.workspaceId;

  useEffect(() => {
    setVariations([]);
    setStatus(null);
    setError(null);
  }, [activeWorkspace.workspaceId, authenticated]);

  async function handleGenerateCopy() {
    const targetWorkspaceId = activeWorkspace.workspaceId;
    setStatus(null);
    setError(null);
    try {
      const res = await apiClient.generateCopy({
        channel,
        locale: activeWorkspace.locale,
        prompt,
        count: 2,
      });
      if (activeWsRef.current !== targetWorkspaceId) return;
      setVariations(res.variations);
      setStatus(
        `Generated via ${res.provider} (${res.model})${res.isByok ? ' [BYOK]' : ''} · ${res.costCredits} credits`
      );
    } catch (err) {
      if (activeWsRef.current !== targetWorkspaceId) return;
      if (!authenticated && !(err instanceof ApiClientError)) {
        const body = `${prompt} — tailored for ${channel} (${activeWorkspace.locale}).`;
        const disclaimer = 'Individual results vary.';
        setVariations([
          {
            headline: 'Automate Compliant Growth',
            body,
            cta: 'Book a live walkthrough',
            hashtags: ['#BrandSafety', '#GrowthOps'],
            outputWithDisclaimer: `${body}\n\n${disclaimer}`,
            isAiGenerated: true,
            claimAudit: {
              passed: true,
              violations: [],
              matchedFacts: [],
              unmatchedFacts: [],
              disclaimerAppended: true,
              outputWithDisclaimer: `${body}\n\n${disclaimer}`,
            },
          },
        ]);
        setStatus('Generated local preview copy');
        return;
      }
      setError(err instanceof Error ? err.message : 'AI copy generation failed');
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">AI Copy & Edge Poster Studio</h1>
        <p className="mt-1 text-sm text-slate-600">
          ClaimGuard-filtered copywriting, @vercel/og & Gemini visuals, and R2 upload presigning.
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
          <button
            type="button"
            onClick={() => void handleGenerateCopy()}
            className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
          >
            Generate ClaimGuard Copy
          </button>

          <div className="space-y-3 pt-2">
            {variations.map((v, idx) => (
              <div key={idx} className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                <p className="font-semibold text-slate-900">{v.headline}</p>
                <p className="whitespace-pre-wrap text-slate-700">{v.outputWithDisclaimer || v.body}</p>
                {v.cta ? <p className="font-medium text-slate-800">CTA: {v.cta}</p> : null}
                {v.hashtags.length > 0 ? (
                  <p className="text-sky-700">{v.hashtags.join(' ')}</p>
                ) : null}
                <div className="flex flex-wrap gap-2 pt-1 text-[11px]">
                  <span
                    className={`rounded px-1.5 py-0.5 font-medium ${
                      v.claimAudit.passed
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-rose-100 text-rose-800'
                    }`}
                  >
                    ClaimGuard: {v.claimAudit.passed ? 'Passed' : 'Flagged'}
                  </span>
                  {v.claimAudit.disclaimerAppended ? (
                    <span className="rounded bg-slate-200 px-1.5 py-0.5 text-slate-700">
                      Disclaimer appended
                    </span>
                  ) : null}
                  {v.claimAudit.violations.length > 0 ? (
                    <span className="rounded bg-rose-100 px-1.5 py-0.5 text-rose-800">
                      Violations: {v.claimAudit.violations.join(', ')}
                    </span>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </div>

        <CreativePanel key={activeWorkspace.workspaceId} onStatus={setStatus} onError={setError} />
      </div>

      <VideoStudioTab key={`video-${activeWorkspace.workspaceId}`} onStatus={setStatus} onError={setError} />
    </div>
  );
}
