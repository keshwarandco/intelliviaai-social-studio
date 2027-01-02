'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  INBOX_CHANNELS,
  INBOX_THREAD_STATUSES,
  roleHasPermission,
  type InboxChannel,
  type InboxThreadStatus,
} from '@intellivia/shared';
import { phase3Client } from '../../../lib/api-client';
import type { InboxThreadRecord } from '../../../lib/phase3-types';
import { useWorkspace } from '../../../lib/workspace-context';
import { RoleGate } from '../../../components/guard/role-gate';
import { ThreadPanel } from '../../../components/inbox/thread-panel';

export default function InboxPage() {
  const { activeWorkspace, authenticated } = useWorkspace();
  const [threads, setThreads] = useState<InboxThreadRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [channelFilter, setChannelFilter] = useState<InboxChannel | ''>('');
  const [statusFilter, setStatusFilter] = useState<InboxThreadStatus | ''>('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const activeReqRef = useRef(0);

  const canRead = roleHasPermission(activeWorkspace.role, 'inbox:read');
  const canReply = roleHasPermission(activeWorkspace.role, 'inbox:reply');

  useEffect(() => {
    const requestId = ++activeReqRef.current;
    const controller = new AbortController();
    setThreads([]);
    setSelectedId(null);
    setFeedback(null);
    setError(null);

    if (!authenticated || !canRead) {
      return () => controller.abort();
    }

    void phase3Client
      .listInboxThreads(
        {
          channel: channelFilter || undefined,
          status: statusFilter || undefined,
        },
        { signal: controller.signal }
      )
      .then((res) => {
        if (controller.signal.aborted || requestId !== activeReqRef.current) return;
        setThreads(res.threads);
        setSelectedId((prev) =>
          prev && res.threads.some((t) => t.id === prev) ? prev : (res.threads[0]?.id ?? null)
        );
      })
      .catch((err) => {
        if (controller.signal.aborted || requestId !== activeReqRef.current) return;
        setError(err instanceof Error ? err.message : 'Failed to load inbox threads');
      });

    let eventSource: EventSource | null = null;
    if (typeof EventSource !== 'undefined') {
      eventSource = new EventSource(phase3Client.getInboxStreamUrl(), { withCredentials: true });
      const handleThreadEvent = (evt: Event) => {
        if (requestId !== activeReqRef.current) return;
        try {
          const parsed = JSON.parse((evt as MessageEvent<string>).data) as {
            thread?: InboxThreadRecord;
          };
          if (!parsed.thread || parsed.thread.workspaceId !== activeWorkspace.workspaceId) return;
          const incoming = parsed.thread;
          setThreads((prev) => {
            const exists = prev.some((t) => t.id === incoming.id);
            return exists ? prev.map((t) => (t.id === incoming.id ? incoming : t)) : [incoming, ...prev];
          });
        } catch {
          // Ignore malformed SSE frames
        }
      };
      eventSource.addEventListener('thread.created', handleThreadEvent);
      eventSource.addEventListener('thread.updated', handleThreadEvent);
    }

    return () => {
      controller.abort();
      eventSource?.close();
    };
  }, [authenticated, canRead, activeWorkspace.workspaceId, channelFilter, statusFilter]);

  const selectedThread = threads.find((t) => t.id === selectedId) ?? threads[0] ?? null;

  async function handleReply(threadId: string, body: string, isAiGenerated: boolean): Promise<boolean> {
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await phase3Client.replyInboxThread(threadId, { body, isAiGenerated });
      setThreads((prev) => prev.map((t) => (t.id === threadId ? res.thread : t)));
      setFeedback('Reply dispatched and SLA timer cleared.');
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send reply');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function handleAddNote(threadId: string, body: string): Promise<boolean> {
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await phase3Client.addInboxNote(threadId, { body, isInternal: true });
      setThreads((prev) => prev.map((t) => (t.id === threadId ? res.thread : t)));
      setFeedback('Internal team note added.');
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add internal note');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function handleAiDraft(threadId: string) {
    setBusy(true);
    setError(null);
    try {
      return await phase3Client.generateInboxAiDraft(threadId, {});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI draft generation failed');
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function handleStatusChange(threadId: string, status: InboxThreadStatus) {
    setBusy(true);
    setError(null);
    try {
      const res = await phase3Client.updateInboxThreadStatus(threadId, { status });
      setThreads((prev) => prev.map((t) => (t.id === threadId ? res.thread : t)));
      setFeedback(`Thread marked ${status}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update thread status');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Unified Omnichannel Inbox</h1>
          <p className="mt-1 text-sm text-slate-600">
            WhatsApp, Instagram/Facebook DMs, Comments, GBP Reviews, Email & Web Chatbot with SLA tracking.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <select
            aria-label="Filter by Channel"
            value={channelFilter}
            onChange={(e) => setChannelFilter(e.target.value as InboxChannel | '')}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-800"
          >
            <option value="">All Channels</option>
            {INBOX_CHANNELS.map((ch) => (
              <option key={ch} value={ch}>
                {ch}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by Status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as InboxThreadStatus | '')}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-800"
          >
            <option value="">All Statuses</option>
            {INBOX_THREAD_STATUSES.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>
        </div>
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
        permission="inbox:read"
        fallback={
          <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
            Inbox access requires `inbox:read` permission.
          </div>
        }
      >
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Threads ({threads.length})
            </h2>
            {threads.length === 0 ? (
              <p className="py-4 text-xs text-slate-500">No inbox threads match the active filter.</p>
            ) : (
              threads.map((thread) => (
                <button
                  key={thread.id}
                  type="button"
                  onClick={() => setSelectedId(thread.id)}
                  className={`w-full rounded-lg border p-3 text-left transition ${
                    selectedThread?.id === thread.id
                      ? 'border-sky-500 bg-sky-50'
                      : 'border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-semibold text-slate-900">
                      {thread.contactName || thread.contactEmail || thread.externalThreadKey}
                    </span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium uppercase text-slate-700">
                      {thread.channel}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500">
                    <span>{thread.status}</span>
                    {thread.slaBreached ? (
                      <span className="font-semibold text-rose-700">SLA Breached</span>
                    ) : null}
                  </div>
                </button>
              ))
            )}
          </div>

          <div className="lg:col-span-2">
            {selectedThread ? (
              <ThreadPanel
                key={`${activeWorkspace.workspaceId}:${selectedThread.id}`}
                thread={selectedThread}
                canReply={canReply}
                busy={busy}
                onReply={handleReply}
                onAddNote={handleAddNote}
                onAiDraft={handleAiDraft}
                onStatusChange={handleStatusChange}
              />
            ) : (
              <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
                Select a conversation thread to inspect messages and replies.
              </div>
            )}
          </div>
        </div>
      </RoleGate>
    </div>
  );
}
