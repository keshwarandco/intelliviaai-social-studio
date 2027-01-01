'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  PUBLICATION_STATES,
  roleHasPermission,
  type SocialProvider,
} from '@intellivia/shared';
import { apiClient, ApiClientError } from '../../../lib/api-client';
import { useWorkspace } from '../../../lib/workspace-context';
import type { IntegrationRecord, SocialPostRecord } from '../../../lib/types';
import { RoleGate } from '../../../components/guard/role-gate';
import { DraftForm } from '../../../components/calendar/draft-form';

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
    state: 'DRAFT',
    reconciliationRequired: false,
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
  },
];

export default function CalendarPage() {
  const { activeWorkspace, authenticated } = useWorkspace();
  const [posts, setPosts] = useState<SocialPostRecord[]>(PREVIEW_QUEUE);
  const [integrations, setIntegrations] = useState<IntegrationRecord[]>([]);
  const [scheduleAt, setScheduleAt] = useState(() =>
    new Date(Date.now() + 3600_000).toISOString().slice(0, 16)
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const activeRequestIdRef = useRef(0);

  useEffect(() => {
    const requestId = ++activeRequestIdRef.current;
    const controller = new AbortController();
    setFeedback(null);
    setError(null);
    setBusyId(null);
    if (!authenticated) {
      setPosts(PREVIEW_QUEUE);
      setIntegrations([]);
      return () => controller.abort();
    }
    setPosts([]);
    setIntegrations([]);
    void apiClient
      .listPosts({ signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted || requestId !== activeRequestIdRef.current) return;
        setPosts(res.posts);
      })
      .catch((err) => {
        if (controller.signal.aborted || requestId !== activeRequestIdRef.current) return;
        setError(err instanceof Error ? err.message : 'Failed to load posts');
      });
    void apiClient
      .listIntegrations({ signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted || requestId !== activeRequestIdRef.current) return;
        setIntegrations(res.integrations);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [authenticated, activeWorkspace.workspaceId]);

  const canSubmit = roleHasPermission(activeWorkspace.role, 'social:submit');
  const canBoost = roleHasPermission(activeWorkspace.role, 'ads:manage');
  const canSchedule =
    roleHasPermission(activeWorkspace.role, 'social:approve') ||
    roleHasPermission(activeWorkspace.role, 'social:publish');

  async function handleCreateDraft(input: {
    title?: string;
    caption: string;
    provider: SocialProvider;
    integrationId: string;
  }): Promise<boolean> {
    setFeedback(null);
    setError(null);
    if (!input.integrationId) {
      setError('Select or enter a target integration ID before creating a draft.');
      return false;
    }
    try {
      const { post } = await apiClient.createPost({
        title: input.title,
        caption: input.caption,
        hashtags: [],
        mediaUrls: [],
        aspectRatio: '1:1',
        isAiGenerated: false,
        targets: [{ provider: input.provider, integrationId: input.integrationId }],
      });
      setPosts((prev) => [post, ...prev]);
      setFeedback(`Created draft ${post.id}.`);
      return true;
    } catch (err) {
      if (!authenticated && !(err instanceof ApiClientError)) {
        setFeedback('Preview: connect live API to create drafts.');
        return false;
      }
      setError(err instanceof Error ? err.message : 'Failed to create draft');
      return false;
    }
  }

  async function handleSubmitForApproval(postId: string) {
    setBusyId(postId);
    setFeedback(null);
    setError(null);
    try {
      const { post } = await apiClient.submitPost(postId);
      setPosts((prev) => prev.map((p) => (p.id === postId ? post : p)));
      setFeedback(`Submitted ${postId} for approval.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Submit failed');
    } finally {
      setBusyId(null);
    }
  }

  async function handleBoostPost(post: SocialPostRecord) {
    setBusyId(post.id);
    setFeedback(null);
    setError(null);
    try {
      const { campaign } = await apiClient.boostPost({
        socialPostId: post.id,
        platform: post.targets.some((t) => t.provider === 'linkedin') ? 'linkedin_ads' : 'meta_ads',
        objective: 'SALES_CONVERSIONS',
        currency: activeWorkspace.currency,
        dailyBudgetMinor: 2500,
        durationDays: 7,
        targetCountries: [activeWorkspace.country],
      });
      setFeedback(`Boosted "${post.title ?? post.id}" into ad campaign ${campaign.id}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Boost post failed');
    } finally {
      setBusyId(null);
    }
  }
  async function handleSchedule(postId: string) {
    setBusyId(postId);
    setFeedback(null);
    setError(null);
    const parsed = new Date(scheduleAt);
    const iso = Number.isNaN(parsed.getTime())
      ? new Date(Date.now() + 3600_000).toISOString()
      : parsed.toISOString();
    try {
      const { post } = await apiClient.schedulePost(postId, iso);
      setPosts((prev) => prev.map((p) => (p.id === postId ? post : p)));
      setFeedback(`Scheduled ${postId} for ${iso}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Schedule failed');
    } finally {
      setBusyId(null);
    }
  }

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

      <RoleGate role={activeWorkspace.role} permission="social:draft">
        <DraftForm
          key={activeWorkspace.workspaceId}
          integrations={integrations}
          scheduleAt={scheduleAt}
          onScheduleAtChange={setScheduleAt}
          onSubmitDraft={handleCreateDraft}
        />
      </RoleGate>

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
              </div>
              <h2 className="mt-2 text-sm font-semibold text-slate-900">
                {post.title ?? 'Untitled Campaign Post'}
              </h2>
              <p className="mt-1 text-xs text-slate-600">{post.caption}</p>
            </div>

            <div className="flex flex-col items-end gap-2 text-right text-xs text-slate-500">
              <p>Targets: {post.targets.map((t) => t.provider).join(', ')}</p>
              <p>{post.scheduledAt ? `Scheduled: ${post.scheduledAt}` : 'Not scheduled yet'}</p>
              {post.state === 'DRAFT' && canSubmit ? (
                <button
                  type="button"
                  disabled={busyId === post.id}
                  onClick={() => void handleSubmitForApproval(post.id)}
                  className="rounded-md bg-amber-600 px-3 py-1 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                >
                  Submit for Approval
                </button>
              ) : null}
              {post.state === 'APPROVED' && canSchedule ? (
                <button
                  type="button"
                  disabled={busyId === post.id}
                  onClick={() => void handleSchedule(post.id)}
                  className="rounded-md bg-sky-600 px-3 py-1 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                >
                  Schedule
                </button>
              ) : null}
              {post.state === 'PUBLISHED' && canBoost ? (
                <button
                  type="button"
                  disabled={busyId === post.id}
                  onClick={() => void handleBoostPost(post)}
                  className="rounded-md bg-indigo-600 px-3 py-1 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  Boost Post
                </button>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
