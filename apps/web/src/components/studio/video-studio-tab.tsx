'use client';

import React, { useState } from 'react';
import { apiClient, ApiClientError } from '../../lib/api-client';
import type { MultiRatioCard } from '../../lib/types';

export interface VideoStudioTabProps {
  onStatus: (message: string | null) => void;
  onError: (message: string | null) => void;
}

export function VideoStudioTab({ onStatus, onError }: VideoStudioTabProps) {
  const [tab, setTab] = useState<'video' | 'pack'>('video');
  const [imageUrl, setImageUrl] = useState('https://cdn.intelliviaai.com/seed-hero.png');
  const [videoPrompt, setVideoPrompt] = useState('Smooth orbital camera pan over brand showcase');
  const [durationSec, setDurationSec] = useState<5 | 10>(5);
  const [videoRatio, setVideoRatio] = useState<'9:16' | '16:9' | '1:1'>('9:16');
  const [taskInfo, setTaskInfo] = useState<string | null>(null);
  const [headline, setHeadline] = useState('Compliant 360 Growth');
  const [subhead, setSubhead] = useState('Built for 7 global markets');
  const [packCards, setPackCards] = useState<MultiRatioCard[]>([]);
  const [busy, setBusy] = useState(false);

  async function handleGenerateVideo() {
    onStatus(null);
    onError(null);
    setBusy(true);
    try {
      const res = await apiClient.generateVideo({
        imageUrl,
        prompt: videoPrompt,
        durationSec,
        ratio: videoRatio,
      });
      setTaskInfo(`Task ${res.taskId} (${res.model}) · ${res.status}`);
      onStatus(`Queued Runway ${res.model} video (${res.creditsUsed} credits${res.byokBypass ? ', BYOK' : ''}).`);
    } catch (err) {
      if (err instanceof ApiClientError || err instanceof Error) {
        onError(err.message);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleGeneratePack() {
    onStatus(null);
    onError(null);
    setBusy(true);
    try {
      const res = await apiClient.generateCreativePack({
        headline,
        subhead,
        ratios: ['1:1', '4:5', '9:16', '16:9'],
      });
      setPackCards(res.cards);
      onStatus(`Generated ${res.cards.length} zero-RAM multi-ratio cards.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Multi-ratio pack failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-slate-900">Phase 2 Video & Multi-Ratio Studio</h2>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setTab('video')}
            className={`rounded-md px-3 py-1 text-xs font-semibold ${
              tab === 'video' ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'
            }`}
          >
            Video (seedance2_5)
          </button>
          <button
            type="button"
            onClick={() => setTab('pack')}
            className={`rounded-md px-3 py-1 text-xs font-semibold ${
              tab === 'pack' ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'
            }`}
          >
            Multi-Ratio Pack
          </button>
        </div>
      </div>

      {tab === 'video' ? (
        <div className="space-y-3">
          <label className="block text-xs font-medium text-slate-700">
            Source Image URL
            <input
              type="url"
              value={imageUrl}
              onChange={(e) => setImageUrl(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs font-medium text-slate-700">
              Video Ratio
              <select
                value={videoRatio}
                onChange={(e) => setVideoRatio(e.target.value as '9:16' | '16:9' | '1:1')}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="9:16">9:16 (Reels/Shorts/TikTok)</option>
                <option value="16:9">16:9 (YouTube/Display)</option>
                <option value="1:1">1:1 (Feed)</option>
              </select>
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Duration
              <select
                value={durationSec}
                onChange={(e) => setDurationSec(Number(e.target.value) as 5 | 10)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value={5}>5 seconds (15 credits)</option>
                <option value={10}>10 seconds (25 credits)</option>
              </select>
            </label>
          </div>
          <label className="block text-xs font-medium text-slate-700">
            Motion Prompt
            <textarea
              rows={2}
              value={videoPrompt}
              onChange={(e) => setVideoPrompt(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </label>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleGenerateVideo()}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            Generate Runway Video
          </button>
          {taskInfo ? <p className="text-xs font-medium text-slate-700">{taskInfo}</p> : null}
        </div>
      ) : (
        <div className="space-y-3">
          <input
            type="text"
            value={headline}
            onChange={(e) => setHeadline(e.target.value)}
            placeholder="Headline"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <input
            type="text"
            value={subhead}
            onChange={(e) => setSubhead(e.target.value)}
            placeholder="Subhead"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleGeneratePack()}
            className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
          >
            Generate 4-Format Pack
          </button>
          {packCards.length > 0 ? (
            <div className="grid gap-2 sm:grid-cols-2">
              {packCards.map((c) => (
                <div key={c.format} className="rounded border border-slate-200 p-2 text-xs">
                  <p className="font-semibold text-slate-800">
                    {c.format} ({c.width}x{c.height})
                  </p>
                  <p className="truncate font-mono text-[11px] text-slate-500">{c.url}</p>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
