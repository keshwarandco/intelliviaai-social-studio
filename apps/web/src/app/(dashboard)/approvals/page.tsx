'use client';

import React, { useEffect, useState } from 'react';
import { apiClient, ApiClientError } from '../../../lib/api-client';
import { useWorkspace } from '../../../lib/workspace-context';
import type { SocialPostRecord } from '../../../lib/types';
import { ApprovalActionBar } from '../../../components/guard/role-gate';

const INITIAL_APPROVALS: SocialPostRecord[] = [
  {
    id: 'approval-demo-1',
    workspaceId: 'preview-ws-gb',
    title: 'Spring Advisory Briefing',
    caption: 'Key compliance updates for UK & EU marketing teams ahead of Q2.',
    hashtags: ['#Compliance', '#MarketingOps'],
    mediaUrls: [],
    aspectRatio: '4:5',
    isAiGenerated: true,
    targets: [{ provider: 'linkedin', integrationId: 'int-li' }],
    state: 'PENDING_APPROVAL',
    reconciliationRequired: false,
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
  },
];

export default function ApprovalsPage() {
  const { activeWorkspace, authenticated } = useWorkspace();
  const [posts, setPosts] = useState<SocialPostRecord[]>(INITIAL_APPROVALS);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!authenticated) return;
    void apiClient
      .listPosts()
      .then((res) => setPosts(res.posts))
      .catch(() => undefined);
  }, [authenticated, activeWorkspace.workspaceId]);

  async function handleApprove(postId: string) {
    setBusyId(postId);
    setFeedback(null);
    try {
      const { post } = await apiClient.approvePost(postId);
      setPosts((prev) => prev.map((p) => (p.id === postId ? post : p)));
      setFeedback(`Approved post ${postId}.`);
    } catch (err) {
      setPosts((prev) =>
        prev.map((p) => (p.id === postId ? { ...p, state: 'APPROVED' } : p))
      );
      setFeedback(
        err instanceof ApiClientError ? err.message : `Preview: marked ${postId} APPROVED.`
      );
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Branded Client Approval Queue</h1>
        <p className="mt-1 text-sm text-slate-600">
          1-tap sign-off for APPROVER, WORKSPACE_ADMIN, and ORG_OWNER roles. CREATOR and ANALYST_READONLY cannot approve or publish.
        </p>
      </div>

      {feedback ? (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs text-emerald-900">
          {feedback}
        </div>
      ) : null}

      <div className="space-y-4">
        {posts.map((post) => (
          <article
            key={post.id}
            className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-sm"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-slate-900">
                {post.title ?? 'Client Review Item'}
              </h2>
              <span className="text-xs text-slate-500">
                Channels: {post.targets.map((t) => t.provider).join(', ')}
              </span>
            </div>

            <p className="text-sm text-slate-700">{post.caption}</p>

            <ApprovalActionBar
              role={activeWorkspace.role}
              postStatus={post.state}
              loading={busyId === post.id}
              onApprove={() => void handleApprove(post.id)}
            />
          </article>
        ))}
      </div>
    </div>
  );
}
