import {
  LEGACY_COLLECTION_NAMES,
  type LegacyCollectionName,
} from '../../models/legacy-records.model.js';
import { sanitizePlainObject } from './legacy.schemas.js';
import type { LegacyRecord, LegacyStore } from './legacy.store.js';

export type InMemoryLegacyStore = LegacyStore & {
  collections: Record<LegacyCollectionName, Map<string, Map<string, LegacyRecord>>>;
};

function sortNewestFirst(records: LegacyRecord[]): LegacyRecord[] {
  return [...records].sort((a, b) => {
    const aTime = Date.parse(String(a.timestamp ?? a.createdAt ?? '')) || 0;
    const bTime = Date.parse(String(b.timestamp ?? b.createdAt ?? '')) || 0;
    return bTime - aTime;
  });
}

export function createInMemoryLegacyStore(): InMemoryLegacyStore {
  const collections = {} as Record<LegacyCollectionName, Map<string, Map<string, LegacyRecord>>>;
  for (const name of LEGACY_COLLECTION_NAMES) {
    collections[name] = new Map();
  }

  const getBucket = (
    workspaceId: string,
    collection: LegacyCollectionName
  ): Map<string, LegacyRecord> => {
    let wsMap = collections[collection].get(workspaceId);
    if (!wsMap) {
      wsMap = new Map();
      collections[collection].set(workspaceId, wsMap);
    }
    return wsMap;
  };

  return {
    collections,

    async list(workspaceId, collection) {
      return Array.from(getBucket(workspaceId, collection).values()).map((r) => structuredClone(r));
    },

    async findById(workspaceId, collection, id) {
      const found = getBucket(workspaceId, collection).get(id);
      return found ? structuredClone(found) : null;
    },

    async insert(workspaceId, collection, record) {
      const clean = sanitizePlainObject({ ...record });
      getBucket(workspaceId, collection).set(clean.id, structuredClone(clean));
      return structuredClone(clean);
    },

    async updateById(workspaceId, collection, id, patch) {
      const bucket = getBucket(workspaceId, collection);
      const existing = bucket.get(id);
      if (!existing) return null;
      const cleanPatch = sanitizePlainObject(patch);
      const updated: LegacyRecord = { ...existing, ...cleanPatch, id };
      bucket.set(id, structuredClone(updated));
      return structuredClone(updated);
    },

    async deleteById(workspaceId, collection, id) {
      return getBucket(workspaceId, collection).delete(id);
    },

    async findFormByTokenOrId(workspaceId, tokenOrId, options) {
      for (const form of getBucket(workspaceId, 'forms').values()) {
        if (options.onlyActiveByToken) {
          if (form.token === tokenOrId && form.status === 'active') {
            return structuredClone(form);
          }
        } else if (form.id === tokenOrId || form.token === tokenOrId) {
          return structuredClone(form);
        }
      }
      return null;
    },

    async countSubmissionsByFormId(workspaceId, formId) {
      let count = 0;
      for (const sub of getBucket(workspaceId, 'submissions').values()) {
        if (sub.formId === formId) count += 1;
      }
      return count;
    },

    async cancelPendingNudgeJobs(workspaceId, leadId, nowIso) {
      const nudgeTypes = new Set(['intake_nudge_step1', 'intake_nudge_step2', 'intake_nudge_step3']);
      let cancelled = 0;
      const queueBucket = getBucket(workspaceId, 'queue');
      for (const [id, job] of queueBucket.entries()) {
        if (job.leadId === leadId && job.status === 'pending' && nudgeTypes.has(String(job.type))) {
          queueBucket.set(id, {
            ...job,
            status: 'cancelled',
            cancelledAt: nowIso,
            updatedAt: nowIso,
          });
          cancelled += 1;
        }
      }
      return cancelled;
    },

    async retryDeadLetterJobs(workspaceId, nowIso) {
      let retried = 0;
      const queueBucket = getBucket(workspaceId, 'queue');
      for (const [id, job] of queueBucket.entries()) {
        if (job.status === 'dead') {
          queueBucket.set(id, {
            ...job,
            status: 'pending',
            attempts: 0,
            lastError: null,
            updatedAt: nowIso,
          });
          retried += 1;
        }
      }
      return retried;
    },

    async listRecentEvents(workspaceId, limit) {
      const all = Array.from(getBucket(workspaceId, 'events').values());
      return sortNewestFirst(all)
        .slice(0, limit)
        .map((r) => structuredClone(r));
    },

    async getSystemHealthCounts(workspaceId, startOfTodayIso) {
      const startMs = Date.parse(startOfTodayIso);
      const jobs = Array.from(getBucket(workspaceId, 'queue').values());
      const webhooks = Array.from(getBucket(workspaceId, 'failed_webhooks').values());
      const events = Array.from(getBucket(workspaceId, 'events').values());
      const notifications = Array.from(getBucket(workspaceId, 'notifications').values());

      return {
        queue_depth: jobs.filter((j) => j.status === 'pending' || j.status === 'processing').length,
        dead_letter_count: jobs.filter((j) => j.status === 'dead').length,
        failed_webhooks_count: webhooks.filter((w) => w.status !== 'resolved').length,
        events_today: events.filter((e) => {
          const ts = Date.parse(String(e.timestamp ?? e.createdAt ?? ''));
          return !Number.isNaN(ts) && ts >= startMs;
        }).length,
        notifications_unread: notifications.filter((n) => n.read !== true).length,
        integration_checks: Array.from(getBucket(workspaceId, 'integration_checks').values()).map((r) =>
          structuredClone(r)
        ),
        circuit_breakers: Array.from(getBucket(workspaceId, 'circuit_breakers').values()).map((r) =>
          structuredClone(r)
        ),
      };
    },

    async upsertMany(workspaceId, collection, records) {
      const bucket = getBucket(workspaceId, collection);
      let insertedCount = 0;
      for (const rec of records) {
        const clean = sanitizePlainObject({ ...rec });
        const existed = bucket.has(clean.id);
        const existing = bucket.get(clean.id);
        bucket.set(clean.id, structuredClone(existing ? { ...existing, ...clean } : clean));
        if (!existed) insertedCount += 1;
      }
      return { insertedCount };
    },
  };
}
