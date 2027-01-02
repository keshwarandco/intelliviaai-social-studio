import type { InboxMessageRecord, InboxThreadRecord } from './phase3-types';

const THREAD_UPSERT_EVENTS = new Set(['message.received', 'thread.updated', 'thread.created']);

export function applyInboxSseEvent(
  threads: InboxThreadRecord[],
  workspaceId: string,
  eventName: string,
  rawData: string
): InboxThreadRecord[] {
  let parsed: {
    thread?: InboxThreadRecord;
    threadId?: string;
    note?: InboxMessageRecord;
  };
  try {
    parsed = JSON.parse(rawData) as typeof parsed;
  } catch {
    return threads;
  }

  if (THREAD_UPSERT_EVENTS.has(eventName)) {
    const incoming = parsed.thread;
    if (!incoming || incoming.workspaceId !== workspaceId) return threads;
    const exists = threads.some((t) => t.id === incoming.id);
    return exists ? threads.map((t) => (t.id === incoming.id ? incoming : t)) : [incoming, ...threads];
  }

  if (eventName === 'thread.note_added') {
    if (parsed.thread && parsed.thread.workspaceId === workspaceId) {
      const incoming = parsed.thread;
      const exists = threads.some((t) => t.id === incoming.id);
      return exists ? threads.map((t) => (t.id === incoming.id ? incoming : t)) : [incoming, ...threads];
    }
    const { threadId, note } = parsed;
    if (!threadId || !note) return threads;
    return threads.map((t) => {
      if (t.id !== threadId || t.workspaceId !== workspaceId) return t;
      if (t.messages.some((m) => m.id === note.id)) return t;
      return {
        ...t,
        messages: [...t.messages, note],
        lastMessageAt: note.createdAt || t.lastMessageAt,
      };
    });
  }

  return threads;
}
