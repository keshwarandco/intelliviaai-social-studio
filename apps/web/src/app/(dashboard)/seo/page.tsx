'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  SEO_SCHEMA_TYPES,
  roleHasPermission,
  type SeoSchemaType,
} from '@intellivia/shared';
import { phase3Client } from '../../../lib/api-client';
import type { GbpReviewRecord, SeoArticleRecord } from '../../../lib/phase3-types';
import { useWorkspace } from '../../../lib/workspace-context';
import { RoleGate } from '../../../components/guard/role-gate';
import { GbpReviewsPanel } from '../../../components/seo/gbp-reviews-panel';

export default function SeoPage() {
  const { activeWorkspace, authenticated } = useWorkspace();
  const [articles, setArticles] = useState<SeoArticleRecord[]>([]);
  const [reviews, setReviews] = useState<GbpReviewRecord[]>([]);
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [targetKeyword, setTargetKeyword] = useState('');
  const [schemaType, setSchemaType] = useState<SeoSchemaType>('Article');
  const [contentMarkdown, setContentMarkdown] = useState('');
  const [generateAiBrief, setGenerateAiBrief] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const activeReqRef = useRef(0);

  const canRead = roleHasPermission(activeWorkspace.role, 'seo:read');
  const canManage = roleHasPermission(activeWorkspace.role, 'seo:manage');

  useEffect(() => {
    const requestId = ++activeReqRef.current;
    const controller = new AbortController();
    setArticles([]);
    setReviews([]);
    setFeedback(null);
    setError(null);

    if (!authenticated || !canRead) {
      return () => controller.abort();
    }

    void Promise.all([
      phase3Client.listSeoArticles({ signal: controller.signal }),
      phase3Client.listGbpReviews({ signal: controller.signal }),
    ])
      .then(([artRes, revRes]) => {
        if (controller.signal.aborted || requestId !== activeReqRef.current) return;
        setArticles(artRes.articles);
        setReviews(revRes.reviews);
      })
      .catch((err) => {
        if (controller.signal.aborted || requestId !== activeReqRef.current) return;
        setError(err instanceof Error ? err.message : 'Failed to load SEO & GBP workspace data');
      });

    return () => controller.abort();
  }, [authenticated, canRead, activeWorkspace.workspaceId]);

  async function handleCreateArticle(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim() || !slug.trim() || !targetKeyword.trim() || !contentMarkdown.trim()) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await phase3Client.createSeoArticle({
        title: title.trim(),
        slug: slug.trim().toLowerCase(),
        targetKeyword: targetKeyword.trim(),
        schemaType,
        contentMarkdown: contentMarkdown.trim(),
        publishTargets: ['intellivia_blog'],
        generateAiBrief,
        isAiGenerated: generateAiBrief,
        status: 'PUBLISHED',
      });
      setArticles((prev) => [res.article, ...prev]);
      setTitle('');
      setSlug('');
      setTargetKeyword('');
      setContentMarkdown('');
      setFeedback(`Published SEO article "${res.article.title}" with JSON-LD (${res.article.schemaType}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create SEO article');
    } finally {
      setBusy(false);
    }
  }

  async function handleSyncReviews() {
    setBusy(true);
    setError(null);
    try {
      const res = await phase3Client.syncGbpReviews();
      setReviews(res.reviews);
      setFeedback(`Synced ${res.syncedCount} Google Business Profile reviews.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'GBP review sync failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleDraftReply(reviewId: string): Promise<string | null> {
    setBusy(true);
    setError(null);
    try {
      const res = await phase3Client.generateGbpReviewAiDraft(reviewId, {});
      setReviews((prev) => prev.map((r) => (r.id === reviewId ? res.review : r)));
      return res.draft;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI draft generation failed');
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function handleApproveReply(reviewId: string, replyText: string, isAiGenerated: boolean) {
    setBusy(true);
    setError(null);
    try {
      const res = await phase3Client.approveGbpReviewReply(reviewId, {
        replyText,
        approved: true,
        isAiGenerated,
      });
      setReviews((prev) => prev.map((r) => (r.id === reviewId ? res.review : r)));
      setFeedback('GBP review reply approved and posted.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'GBP reply approval failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">SEO Content & Local GBP Reputation</h1>
        <p className="mt-1 text-sm text-slate-600">
          JSON-LD structured articles, CMS publishing & Google Business Profile review responses.
        </p>
      </div>

      {error ? (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-900">
          {error}
        </div>
      ) : null}
      {feedback ? (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs text-emerald-900">
          {feedback}
        </div>
      ) : null}

      <RoleGate role={activeWorkspace.role} permission="seo:manage">
        <form
          onSubmit={handleCreateArticle}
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
      </RoleGate>

      <RoleGate
        role={activeWorkspace.role}
        permission="seo:read"
        fallback={
          <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
            SEO & GBP access requires `seo:read` permission.
          </div>
        }
      >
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

        <GbpReviewsPanel
          key={activeWorkspace.workspaceId}
          reviews={reviews}
          canManage={canManage}
          busy={busy}
          onSyncReviews={handleSyncReviews}
          onDraftReply={handleDraftReply}
          onApproveReply={handleApproveReply}
        />
      </RoleGate>
    </div>
  );
}
