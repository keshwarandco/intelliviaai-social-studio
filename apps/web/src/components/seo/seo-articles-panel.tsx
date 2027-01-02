'use client';

import React, { useState } from 'react';
import { SEO_SCHEMA_TYPES, type SeoSchemaType } from '@intellivia/shared';
import type { SeoArticleRecord } from '../../lib/phase3-types';

export interface SeoArticlesPanelProps {
  articles: SeoArticleRecord[];
  canManage: boolean;
  busy: boolean;
  onCreateArticle: (input: {
    title: string;
    slug: string;
    targetKeyword: string;
    schemaType: SeoSchemaType;
    contentMarkdown: string;
    generateAiBrief: boolean;
  }) => Promise<boolean>;
}

export function SeoArticlesPanel({
  articles,
  canManage,
  busy,
  onCreateArticle,
}: SeoArticlesPanelProps) {
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [targetKeyword, setTargetKeyword] = useState('');
  const [schemaType, setSchemaType] = useState<SeoSchemaType>('Article');
  const [contentMarkdown, setContentMarkdown] = useState('');
  const [generateAiBrief, setGenerateAiBrief] = useState(true);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim() || !slug.trim() || !targetKeyword.trim() || !contentMarkdown.trim()) return;
    const ok = await onCreateArticle({
      title: title.trim(),
      slug: slug.trim().toLowerCase(),
      targetKeyword: targetKeyword.trim(),
      schemaType,
      contentMarkdown: contentMarkdown.trim(),
      generateAiBrief,
    });
    if (ok) {
      setTitle('');
      setSlug('');
      setTargetKeyword('');
      setContentMarkdown('');
    }
  }

  return (
    <div className="space-y-6">
      {canManage ? (
        <form
          onSubmit={handleSubmit}
          className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-sm"
        >
          <h2 className="text-base font-semibold text-slate-900">Publish SEO Article</h2>
          <div className="grid gap-3 md:grid-cols-4">
            <input
              aria-label="Article Title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Dental Implants Guide"
              className="rounded-md border border-slate-300 px-3 py-1.5 text-xs"
            />
            <input
              aria-label="Article Slug"
              type="text"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              placeholder="dental-implants-guide"
              className="rounded-md border border-slate-300 px-3 py-1.5 text-xs"
            />
            <input
              aria-label="Target Keyword"
              type="text"
              value={targetKeyword}
              onChange={(e) => setTargetKeyword(e.target.value)}
              placeholder="dental implants london"
              className="rounded-md border border-slate-300 px-3 py-1.5 text-xs"
            />
            <select
              aria-label="Schema Type"
              value={schemaType}
              onChange={(e) => setSchemaType(e.target.value as SeoSchemaType)}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs"
            >
              {SEO_SCHEMA_TYPES.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>
          <textarea
            aria-label="Markdown Content"
            rows={3}
            value={contentMarkdown}
            onChange={(e) => setContentMarkdown(e.target.value)}
            placeholder="# Full SEO article markdown..."
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={generateAiBrief}
                onChange={(e) => setGenerateAiBrief(e.target.checked)}
              />
              <span>Generate AI SEO Brief (tags article as AI Generated)</span>
            </label>
            <button
              type="submit"
              disabled={busy || !title.trim() || !slug.trim() || !targetKeyword.trim() || !contentMarkdown.trim()}
              className="rounded-md bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
            >
              Publish Article
            </button>
          </div>
        </form>
      ) : null}

      <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-base font-semibold text-slate-900">SEO Articles ({articles.length})</h2>
        {articles.length === 0 ? (
          <p className="text-xs text-slate-500">No SEO articles published yet.</p>
        ) : (
          articles.map((art) => (
            <div
              key={art.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs"
            >
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-slate-900">{art.title}</span>
                  {art.isAiGenerated ? (
                    <span className="rounded bg-violet-100 px-1.5 py-0.5 text-[10px] font-semibold text-violet-800">
                      AI Generated
                    </span>
                  ) : null}
                </div>
                <p className="text-slate-500">
                  /{art.slug} · Keyword: {art.targetKeyword} · Schema: {art.schemaType} · {art.status}
                </p>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
