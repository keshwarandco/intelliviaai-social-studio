'use client';

import React, { useState } from 'react';
import type { GbpReviewRecord } from '../../lib/phase3-types';

export interface GbpReviewsPanelProps {
  reviews: GbpReviewRecord[];
  canManage: boolean;
  busy: boolean;
  onSyncReviews: () => Promise<void>;
  onDraftReply: (reviewId: string) => Promise<string | null>;
  onApproveReply: (reviewId: string, replyText: string, isAiGenerated: boolean) => Promise<void>;
}

export function GbpReviewsPanel({
  reviews,
  canManage,
  busy,
  onSyncReviews,
  onDraftReply,
  onApproveReply,
}: GbpReviewsPanelProps) {
  const [drafts, setDrafts] = useState<Record<string, { text: string; isAi: boolean }>>({});

  async function handleDraft(reviewId: string) {
    const text = await onDraftReply(reviewId);
    if (text !== null) {
      setDrafts((prev) => ({ ...prev, [reviewId]: { text, isAi: true } }));
    }
  }

  return (
    <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Google Business Profile (GBP) Reviews & AI Replies
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Human-approved responses only; AI drafts carry EU AI Act provenance flags.
          </p>
        </div>
        {canManage ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void onSyncReviews()}
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            Sync GBP Reviews
          </button>
        ) : null}
      </div>

      {reviews.length === 0 ? (
        <p className="text-xs text-slate-500">No Google Business Profile reviews synced yet.</p>
      ) : (
        <div className="space-y-3">
          {reviews.map((rev) => {
            const local = drafts[rev.id];
            const replyText = local?.text ?? rev.aiDraftText ?? rev.replyText ?? '';
            const isAi = local?.isAi ?? Boolean(rev.aiDraftIsAiGenerated || rev.replyIsAiGenerated);

            return (
              <div
                key={rev.id}
                className="space-y-2 rounded-lg border border-slate-200 p-3 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-slate-900">{rev.reviewerName}</span>
                    <span className="rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-900">
                      {rev.starRating}/5 ★
                    </span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-700">
                      {rev.status}
                    </span>
                    {isAi ? (
                      <span className="rounded bg-violet-100 px-1.5 py-0.5 font-semibold text-violet-800">
                        AI Generated
                      </span>
                    ) : null}
                  </div>
                </div>
                {rev.comment ? <p className="text-sm text-slate-700">{rev.comment}</p> : null}

                {canManage ? (
                  <div className="space-y-2 pt-1">
                    <textarea
                      aria-label={`Reply for ${rev.reviewerName}`}
                      rows={2}
                      value={replyText}
                      onChange={(e) => {
                        const value = e.target.value;
                        setDrafts((prev) => ({
                          ...prev,
                          [rev.id]: {
                            text: value,
                            isAi: value.trim() ? isAi : false,
                          },
                        }));
                      }}
                      placeholder="Write or generate an AI response..."
                      className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
                    />
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDraft(rev.id)}
                        className="rounded-md border border-violet-300 bg-violet-50 px-2.5 py-1 font-semibold text-violet-800 hover:bg-violet-100 disabled:opacity-50"
                      >
                        Draft AI Reply
                      </button>
                      <button
                        type="button"
                        disabled={busy || !replyText.trim()}
                        onClick={() => void onApproveReply(rev.id, replyText.trim(), isAi)}
                        className="rounded-md bg-emerald-600 px-2.5 py-1 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                      >
                        Approve & Post Reply
                      </button>
                    </div>
                  </div>
                ) : rev.replyText ? (
                  <p className="rounded bg-slate-50 p-2 text-slate-700">
                    Approved Reply: {rev.replyText}
                  </p>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
