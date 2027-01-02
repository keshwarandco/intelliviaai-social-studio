'use client';

import React, { useEffect, useRef, useState } from 'react';
import { roleHasPermission, type SeoSchemaType } from '@intellivia/shared';
import { phase3Client } from '../../../lib/api-client';
import type { GbpReviewRecord, SeoArticleRecord } from '../../../lib/phase3-types';
import { useWorkspace } from '../../../lib/workspace-context';
import { RoleGate } from '../../../components/guard/role-gate';
import { GbpReviewsPanel } from '../../../components/seo/gbp-reviews-panel';
import { SeoArticlesPanel } from '../../../components/seo/seo-articles-panel';

export default function SeoPage() {
  const { activeWorkspace, authenticated } = useWorkspace();
  const [articles, setArticles] = useState<SeoArticleRecord[]>([]);
  const [reviews, setReviews] = useState<GbpReviewRecord[]>([]);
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
    setBusy(false);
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

  async function handleCreateArticle(input: {
    title: string;
    slug: string;
    targetKeyword: string;
    schemaType: SeoSchemaType;
    contentMarkdown: string;
    generateAiBrief: boolean;
  }): Promise<boolean> {
    const reqSeq = activeReqRef.current;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await phase3Client.createSeoArticle({
        ...input,
        publishTargets: ['intellivia_blog'],
        isAiGenerated: input.generateAiBrief,
        status: 'PUBLISHED',
      });
      if (activeReqRef.current !== reqSeq) return false;
      setArticles((prev) => [res.article, ...prev]);
      setFeedback(`Published SEO article "${res.article.title}" with JSON-LD (${res.article.schemaType}).`);
      return true;
    } catch (err) {
      if (activeReqRef.current === reqSeq) {
        setError(err instanceof Error ? err.message : 'Failed to create SEO article');
      }
      return false;
    } finally {
      if (activeReqRef.current === reqSeq) setBusy(false);
    }
  }

  async function handleSyncReviews() {
    const reqSeq = activeReqRef.current;
    setBusy(true);
    setError(null);
    try {
      const res = await phase3Client.syncGbpReviews();
      if (activeReqRef.current !== reqSeq) return;
      setReviews(res.reviews);
      setFeedback(`Synced ${res.syncedCount} Google Business Profile reviews.`);
    } catch (err) {
      if (activeReqRef.current === reqSeq) {
        setError(err instanceof Error ? err.message : 'GBP review sync failed');
      }
    } finally {
      if (activeReqRef.current === reqSeq) setBusy(false);
    }
  }

  async function handleDraftReply(reviewId: string): Promise<string | null> {
    const reqSeq = activeReqRef.current;
    setBusy(true);
    setError(null);
    try {
      const res = await phase3Client.generateGbpReviewAiDraft(reviewId, {});
      if (activeReqRef.current !== reqSeq) return null;
      setReviews((prev) => prev.map((r) => (r.id === reviewId ? res.review : r)));
      return res.draft;
    } catch (err) {
      if (activeReqRef.current === reqSeq) {
        setError(err instanceof Error ? err.message : 'AI draft generation failed');
      }
      return null;
    } finally {
      if (activeReqRef.current === reqSeq) setBusy(false);
    }
  }

  async function handleApproveReply(reviewId: string, replyText: string, isAiGenerated: boolean) {
    const reqSeq = activeReqRef.current;
    setBusy(true);
    setError(null);
    try {
      const res = await phase3Client.approveGbpReviewReply(reviewId, {
        replyText,
        approved: true,
        isAiGenerated,
      });
      if (activeReqRef.current !== reqSeq) return;
      setReviews((prev) => prev.map((r) => (r.id === reviewId ? res.review : r)));
      setFeedback('GBP review reply approved and posted.');
    } catch (err) {
      if (activeReqRef.current === reqSeq) {
        setError(err instanceof Error ? err.message : 'GBP reply approval failed');
      }
    } finally {
      if (activeReqRef.current === reqSeq) setBusy(false);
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

      <RoleGate
        role={activeWorkspace.role}
        permission="seo:read"
        fallback={
          <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
            SEO & GBP access requires `seo:read` permission.
          </div>
        }
      >
        <SeoArticlesPanel
          key={`art-${activeWorkspace.workspaceId}`}
          articles={articles}
          canManage={canManage}
          busy={busy}
          onCreateArticle={handleCreateArticle}
        />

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
