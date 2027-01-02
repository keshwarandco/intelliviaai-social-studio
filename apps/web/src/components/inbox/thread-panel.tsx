'use client';

import React, { useState } from 'react';
import type { InboxThreadStatus } from '@intellivia/shared';
import type { InboxAiDraftResponse, InboxThreadRecord } from '../../lib/phase3-types';

export interface ThreadPanelProps {
  thread: InboxThreadRecord;
  canReply: boolean;
  busy: boolean;
  onReply: (threadId: string, body: string, isAiGenerated: boolean) => Promise<boolean>;
  onAddNote: (threadId: string, body: string) => Promise<boolean>;
  onAiDraft: (threadId: string) => Promise<InboxAiDraftResponse | null>;
  onStatusChange: (threadId: string, status: InboxThreadStatus) => Promise<void>;
}

export function ThreadPanel({
  thread,
  canReply,
  busy,
  onReply,
  onAddNote,
  onAiDraft,
  onStatusChange,
}: ThreadPanelProps) {
  const [replyBody, setReplyBody] = useState('');
  const [draftIsAi, setDraftIsAi] = useState(false);
  const [noteBody, setNoteBody] = useState('');

  async function handleGenerateDraft() {
    const draft = await onAiDraft(thread.id);
    if (draft) {
      setReplyBody(draft.draft);
      setDraftIsAi(draft.isAiGenerated);
    }
  }

  async function handleSendReply(e: React.FormEvent) {
    e.preventDefault();
    if (!replyBody.trim()) return;
    const ok = await onReply(thread.id, replyBody.trim(), draftIsAi);
    if (ok) {
      setReplyBody('');
      setDraftIsAi(false);
    }
  }

  async function handleSendNote(e: React.FormEvent) {
    e.preventDefault();
    if (!noteBody.trim()) return;
    const ok = await onAddNote(thread.id, noteBody.trim());
    if (ok) {
      setNoteBody('');
    }
  }

  return (
    <div className="flex flex-col rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 pb-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold text-slate-900">
              {thread.contactName || thread.contactEmail || thread.externalThreadKey}
            </h2>
            <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium uppercase text-slate-700">
              {thread.channel}
            </span>
            {thread.slaBreached ? (
              <span className="rounded bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-800">
                SLA Breached
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 text-xs text-slate-500">
            Status: {thread.status} · Reply-To: {thread.replyToAddress}
          </p>
        </div>

        {canReply ? (
          <div className="flex flex-wrap gap-1.5">
            {(['OPEN', 'SNOOZED', 'RESOLVED'] as const).map((status) => (
              <button
                key={status}
                type="button"
                disabled={busy || thread.status === status}
                onClick={() => void onStatusChange(thread.id, status)}
                className={`rounded-md border px-2.5 py-1 text-xs font-medium ${
                  thread.status === status
                    ? 'border-sky-600 bg-sky-50 text-sky-800'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                } disabled:opacity-50`}
              >
                {status}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div className="my-4 max-h-80 space-y-2 overflow-y-auto pr-1">
        {thread.messages.map((msg) => (
          <div
            key={msg.id}
            className={`rounded-lg border px-3 py-2 text-sm ${
              msg.isInternal
                ? 'border-amber-200 bg-amber-50'
                : msg.direction === 'outbound'
                  ? 'border-sky-200 bg-sky-50'
                  : 'border-slate-200 bg-slate-50'
            }`}
          >
            <div className="mb-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
              <span className="font-semibold uppercase text-slate-700">
                {msg.isInternal ? 'Internal Note' : msg.direction}
              </span>
              {msg.isAiGenerated ? (
                <span className="rounded bg-violet-100 px-1.5 py-0.5 font-semibold text-violet-800">
                  AI Generated
                </span>
              ) : null}
              <span>{new Date(msg.createdAt).toLocaleString()}</span>
            </div>
            <p className="whitespace-pre-wrap text-slate-800">{msg.body}</p>
          </div>
        ))}
      </div>

      {canReply ? (
        <div className="space-y-4 border-t border-slate-100 pt-3">
          <form onSubmit={handleSendReply} className="space-y-2">
            <div className="flex items-center justify-between">
              <label htmlFor="inbox-reply-input" className="text-xs font-medium text-slate-700">
                Customer Reply ({thread.channel})
              </label>
              <div className="flex items-center gap-2">
                {draftIsAi ? (
                  <span className="rounded bg-violet-100 px-2 py-0.5 text-[11px] font-semibold text-violet-800">
                    AI Generated
                  </span>
                ) : null}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleGenerateDraft()}
                  className="rounded-md border border-violet-300 bg-violet-50 px-2.5 py-1 text-xs font-semibold text-violet-800 hover:bg-violet-100 disabled:opacity-50"
                >
                  AI Draft Reply
                </button>
              </div>
            </div>
            <textarea
              id="inbox-reply-input"
              rows={3}
              value={replyBody}
              onChange={(e) => {
                setReplyBody(e.target.value);
                if (!e.target.value) setDraftIsAi(false);
              }}
              placeholder="Write a reply or generate a Brand-grounded AI draft..."
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-sky-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={busy || !replyBody.trim()}
              className="rounded-lg bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
            >
              Send Reply
            </button>
          </form>

          <form onSubmit={handleSendNote} className="space-y-2 border-t border-slate-100 pt-3">
            <label htmlFor="inbox-note-input" className="block text-xs font-medium text-amber-900">
              Internal Note (Team-Only, Never Sent to Customer)
            </label>
            <div className="flex gap-2">
              <input
                id="inbox-note-input"
                type="text"
                value={noteBody}
                onChange={(e) => setNoteBody(e.target.value)}
                placeholder="Escalate or tag a teammate..."
                className="flex-1 rounded-lg border border-amber-300 bg-amber-50/50 px-3 py-1.5 text-sm text-slate-900 focus:border-amber-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={busy || !noteBody.trim()}
                className="rounded-lg border border-amber-400 bg-amber-100 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-200 disabled:opacity-50"
              >
                Add Internal Note
              </button>
            </div>
          </form>
        </div>
      ) : (
        <p className="border-t border-slate-100 pt-3 text-xs text-slate-500">
          Read-only view: your workspace role cannot send replies or internal notes.
        </p>
      )}
    </div>
  );
}
