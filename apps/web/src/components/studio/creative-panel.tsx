'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { ASPECT_RATIOS, type AspectRatio } from '@intellivia/shared';
import { apiClient, ApiClientError } from '../../lib/api-client';
import { useWorkspace } from '../../lib/workspace-context';

export interface CreativePanelProps {
  onStatus: (message: string | null) => void;
  onError: (message: string | null) => void;
}

export function CreativePanel({ onStatus, onError }: CreativePanelProps) {
  const { activeWorkspace, authenticated } = useWorkspace();
  const [imageMode, setImageMode] = useState<'edge_poster' | 'gemini_visual'>('edge_poster');
  const [headline, setHeadline] = useState('Automate Compliant Growth');
  const [subhead, setSubhead] = useState('Built for multi-region brand teams');
  const [visualPrompt, setVisualPrompt] = useState('Minimal editorial studio product shot');
  const [format, setFormat] = useState<AspectRatio>('4:5');
  const [primaryColor, setPrimaryColor] = useState('#0F172A');
  const [generatedMediaUrl, setGeneratedMediaUrl] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadedUrl, setUploadedUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!authenticated) {
      setGeneratedMediaUrl(null);
      setSelectedFile(null);
      setUploadedUrl(null);
      setBusy(false);
    }
  }, [authenticated]);

  const previewUrl = useMemo(() => {
    if (generatedMediaUrl) return generatedMediaUrl;
    const params = new URLSearchParams({
      format,
      headline,
      subhead,
      brandName: activeWorkspace.name,
      primaryColor,
    });
    return `/api/og/creative?${params.toString()}`;
  }, [generatedMediaUrl, format, headline, subhead, activeWorkspace.name, primaryColor]);

  async function handleGenerateVisual() {
    onStatus(null);
    onError(null);
    setBusy(true);
    try {
      const res = await apiClient.generateImage({
        mode: imageMode,
        headline: imageMode === 'edge_poster' ? headline : undefined,
        subhead: imageMode === 'edge_poster' ? subhead : undefined,
        primaryColor: imageMode === 'edge_poster' ? primaryColor : undefined,
        prompt: imageMode === 'gemini_visual' ? visualPrompt : undefined,
        format,
      });
      setGeneratedMediaUrl(res.mediaUrl);
      onStatus(
        `Generated ${res.mode} (${res.format}) — ${res.costCredits} credits${res.model ? ` via ${res.model}` : ''}.`
      );
    } catch (err) {
      if (!authenticated && !(err instanceof ApiClientError)) {
        setGeneratedMediaUrl(null);
        onStatus('Preview: rendered local Edge poster preview.');
        return;
      }
      onError(err instanceof Error ? err.message : 'Image generation failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleFileUpload() {
    onStatus(null);
    onError(null);
    if (!selectedFile) {
      onError('Select an image or video file first.');
      return;
    }
    setBusy(true);
    try {
      const presign = await apiClient.presignUpload({
        filename: selectedFile.name,
        contentType: selectedFile.type || 'application/octet-stream',
        contentLengthBytes: selectedFile.size,
      });
      const uploadRes = await fetch(presign.uploadUrl, {
        method: 'PUT',
        headers: presign.headers,
        body: selectedFile,
      });
      if (!uploadRes.ok) {
        throw new Error(`R2 upload failed with HTTP ${uploadRes.status}`);
      }
      const assetLocation = presign.publicUrl ?? presign.objectKey;
      setUploadedUrl(assetLocation);
      onStatus(`Uploaded ${selectedFile.name} to R2 (${presign.objectKey}).`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Media upload failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-slate-900">Creative & R2 Media Studio</h2>
        <select
          aria-label="Image Generation Mode"
          value={imageMode}
          onChange={(e) => {
            setImageMode(e.target.value as 'edge_poster' | 'gemini_visual');
            setGeneratedMediaUrl(null);
          }}
          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium"
        >
          <option value="edge_poster">Edge Poster (@vercel/og · 0 credits)</option>
          <option value="gemini_visual">Gemini Visual (AI · 5 credits)</option>
        </select>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs font-medium text-slate-700">
          Aspect Ratio
          <select
            value={format}
            onChange={(e) => {
              setFormat(e.target.value as AspectRatio);
              setGeneratedMediaUrl(null);
            }}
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
            onChange={(e) => {
              setPrimaryColor(e.target.value);
              setGeneratedMediaUrl(null);
            }}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
          />
        </label>
      </div>

      {imageMode === 'edge_poster' ? (
        <>
          <label className="block text-xs font-medium text-slate-700">
            Poster Headline
            <input
              type="text"
              value={headline}
              onChange={(e) => {
                setHeadline(e.target.value);
                setGeneratedMediaUrl(null);
              }}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </label>
          <label className="block text-xs font-medium text-slate-700">
            Subhead
            <input
              type="text"
              value={subhead}
              onChange={(e) => {
                setSubhead(e.target.value);
                setGeneratedMediaUrl(null);
              }}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </label>
        </>
      ) : (
        <label className="block text-xs font-medium text-slate-700">
          Gemini Visual Prompt
          <textarea
            rows={2}
            value={visualPrompt}
            onChange={(e) => setVisualPrompt(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </label>
      )}

      <button
        type="button"
        disabled={busy}
        onClick={() => void handleGenerateVisual()}
        className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
      >
        {imageMode === 'edge_poster' ? 'Render Edge Poster' : 'Generate Gemini Visual'}
      </button>

      <div className="overflow-hidden rounded-lg border border-slate-200 bg-slate-100 p-2">
        <img
          src={previewUrl}
          alt="Creative visual preview"
          className="mx-auto max-h-72 w-auto rounded shadow-sm"
        />
      </div>

      <div className="space-y-2 border-t border-slate-200 pt-3">
        <p className="text-xs font-semibold text-slate-800">Upload Custom Asset to R2</p>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/quicktime,video/webm"
            onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
            className="text-xs text-slate-600"
          />
          <button
            type="button"
            disabled={busy || !selectedFile}
            onClick={() => void handleFileUpload()}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            Upload Selected File
          </button>
        </div>
        {uploadedUrl ? (
          <p className="break-all font-mono text-[11px] text-emerald-700">Asset: {uploadedUrl}</p>
        ) : null}
      </div>
    </div>
  );
}
