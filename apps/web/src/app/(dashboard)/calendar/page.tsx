'use client';

import React, { useEffect, useState } from 'react';
import { PUBLICATION_STATES } from '@intellivia/shared';
import { apiClient } from '../../../lib/api-client';
import { useWorkspace } from '../../../lib/workspace-context';
import type { SocialPostRecord } from '../../../lib/types';

const PREVIEW_QUEUE: SocialPostRecord[] = [
  {
    id: 'post-preview-1',
    workspaceId: 'preview-ws-gb',
    title: 'Q1 Product Release',
    caption: 'Compliant multi-channel publishing is now live across 7 markets.',
    hashtags: ['#IntelliviaAI'],
    mediaUrls: [],
    aspectRatio: '4:5',
    isAiGenerated: true,
    targets: [{ provider: 'linkedin', integrationId: 'int-1' }],
    state: 'SCHEDULED',
    scheduledAt: '2027-01-05T10:00:00.000Z',
    reconciliationRequired: false,
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
  },
  {
    id: 'post-preview-2',
    workspaceId: 'preview-ws-gb',
    title: 'Client Case Study',
    caption: 'How regional clinics enforce healthcare ClaimGuard before scheduling.',
    hashtags: ['#HealthTech'],
    mediaUrls: [],
    aspectRatio: '1:1',
    isAiGenerated: false,
    targets: [{ provider: 'meta_ig', integrationId: 'int-2' }],
    state: 'PENDING_APPROVAL',
    reconciliationRequired: false,
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
  },
];

export default function CalendarPage() {
  const { activeWorkspace, authenticated } = useWorkspace();
  const [posts, setPosts] = useState<SocialPostRecord[]>(PREVIEW_QUEUE);

  useEffect(() => {
    if (!authenticated) return;
    void apiClient
      .listPosts()
      .then((res) => setPosts(res.posts))
      .catch(() => undefined);
  }, [authenticated, activeWorkspace.workspaceId]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Organic Social Calendar & Queue</h1>
        <p className="mt-1 text-sm text-slate-600">
          Truthful publication lifecycle tracking across all {PUBLICATION_STATES.length} state-machine stages.
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        {PUBLICATION_STATES.map((state) => (
          <span
            key={state}
            className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700"
          >
            {state}
          </span>
        ))}
      </div>

      <div className="space-y-3">
        {posts.map((post) => (
          <div
            key={post.id}
            className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
          >
            <div className="max-w-2xl">
              <div className="flex items-center gap-2">
                <span className="rounded-full bg-sky-100 px-2.5 py-0.5 text-xs font-semibold text-sky-800">
                  {post.state}
                </span>
                <span className="text-xs text-slate-500">Ratio: {post.aspectRatio}</span>
                {post.isAiGenerated ? (
                  <span className="rounded bg-violet-100 px-2 py-0.5 text-[11px] font-medium text-violet-800">
                    AI Assisted
                  </span>
                ) : null}
              </div>
              <h2 className="mt-2 text-sm font-semibold text-slate-900">
                {post.title ?? 'Untitled Campaign Post'}
              </h2>
              <p className="mt-1 text-xs text-slate-600">{post.caption}</p>
            </div>

            <div className="text-right text-xs text-slate-500">
              <p>Targets: {post.targets.map((t) => t.provider).join(', ')}</p>
              <p className="mt-1">
                {post.scheduledAt ? `Scheduled: ${post.scheduledAt}` : 'Not scheduled yet'}
              </p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
