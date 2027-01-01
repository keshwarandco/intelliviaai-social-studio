'use client';

import React, { useEffect, useRef, useState } from 'react';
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
  const [scheduleAt, setScheduleAt] = useState<string>(() =>
    new Date(Date.now() + 3600_000).toISOString().slice(0, 16)
  );
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const activeRequestIdRef = useRef(0);

  useEffect(() => {
    const requestId = ++activeRequestIdRef.current;
    const controller = new AbortController();
    setBusyId(null);
    setFeedback(null);
    setError(null);
    if (!authenticated) {
      setPosts(INITIAL_APPROVALS);
      return () => controller.abort();
    }
    setPosts([]);
    void apiClient
      .listPosts({ signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted || requestId !== activeRequestIdRef.current) return;
        setPosts(res.posts);
      })
      .catch((err) => {
        if (controller.signal.aborted || requestId !== activeRequestIdRef.current) return;
        setError(err instanceof Error ? err.message : 'Failed to load approval queue');
      });
    return () => controller.abort();
  }, [authenticated, activeWorkspace.workspaceId]);

  function resolveScheduledIso(): string {
    const parsed = new Date(scheduleAt);
    return Number.isNaN(parsed.getTime())
      ? new Date(Date.now() + 3600_000).toISOString()
      : parsed.toISOString();
  }

  async function handleApproveAndSchedule(postId: string, alsoSchedule: boolean) {
    setBusyId(postId);
    setFeedback(null);
    setError(null);
    try {
      const approved = await apiClient.approvePost(postId);
      let latest = approved.post;
      if (alsoSchedule) {
        const scheduled = await apiClient.schedulePost(postId, resolveScheduledIso());
        latest = scheduled.post;
      }
      setPosts((prev) => prev.map((p) => (p.id === postId ? latest : p)));
      setFeedback(
        alsoSchedule ? `Approved and scheduled post ${postId}.` : `Approved post ${postId}.`
      );
    } catch (err) {
      if (!authenticated && !(err instanceof ApiClientError)) {
        setPosts((prev) =>
          prev.map((p) =>
            p.id === postId ? { ...p, state: alsoSchedule ? 'SCHEDULED' : 'APPROVED' } : p
          )
        );
        setFeedback(`Preview: marked ${postId} ${alsoSchedule ? 'SCHEDULED' : 'APPROVED'}.`);
        return;
      }
      setError(err instanceof Error ? err.message : 'Approval request failed');
    } finally {
      setBusyId(null);
    }
  }

  async function handleScheduleApproved(postId: string) {
    setBusyId(postId);
    setFeedback(null);
    setError(null);
    try {
      const { post } = await apiClient.schedulePost(postId, resolveScheduledIso());
      setPosts((prev) => prev.map((p) => (p.id === postId ? post : p)));
      setFeedback(`Scheduled post ${postId}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Schedule request failed');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Branded Client Approval Queue</h1>
          <p className="mt-1 text-sm text-slate-600">
            1-tap sign-off for APPROVER, WORKSPACE_ADMIN, and ORG_OWNER roles. CREATOR and ANALYST_READONLY cannot approve or publish.
          </p>
        </div>

        <label className="block text-xs font-medium text-slate-700">
          Target Schedule Time
          <input
            type="datetime-local"
            value={scheduleAt}
            onChange={(e) => setScheduleAt(e.target.value)}
            className="mt-1 block rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
          />
        </label>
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

      <div className="space-y-4">
        {posts.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-xs text-slate-500">
            No posts in this workspace queue yet. Create a draft in Calendar to submit for approval.
          </div>
        ) : (
          posts.map((post) => (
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
                onApproveOnly={() => void handleApproveAndSchedule(post.id, false)}
                onApprove={() => void handleApproveAndSchedule(post.id, true)}
                onSchedule={() => void handleScheduleApproved(post.id)}
              />
            </article>
          ))
        )}
      </div>
    </div>
  );
}
