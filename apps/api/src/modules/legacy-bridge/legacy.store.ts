import mongoose from 'mongoose';
import {
  LEGACY_MODELS,
  type LegacyCollectionName,
} from '../../models/legacy-records.model.js';
import { isValidObjectIdValue } from '../../plugins/tenant-plugin.js';
import { sanitizePlainObject } from './legacy.schemas.js';

export interface LegacyRecord {
  id: string;
  [key: string]: unknown;
}

export interface LegacySystemHealthCounts {
  queue_depth: number;
  dead_letter_count: number;
  failed_webhooks_count: number;
  events_today: number;
  notifications_unread: number;
  integration_checks: LegacyRecord[];
  circuit_breakers: LegacyRecord[];
}

export interface LegacyStore {
  list(workspaceId: string, collection: LegacyCollectionName): Promise<LegacyRecord[]>;
  findById(
    workspaceId: string,
    collection: LegacyCollectionName,
    id: string
  ): Promise<LegacyRecord | null>;
  insert(
    workspaceId: string,
    collection: LegacyCollectionName,
    record: LegacyRecord,
    organizationId?: string
  ): Promise<LegacyRecord>;
  updateById(
    workspaceId: string,
    collection: LegacyCollectionName,
    id: string,
    patch: Record<string, unknown>
  ): Promise<LegacyRecord | null>;
  deleteById(
    workspaceId: string,
    collection: LegacyCollectionName,
    id: string
  ): Promise<boolean>;
  findFormByTokenOrId(
    workspaceId: string,
    tokenOrId: string,
    options: { onlyActiveByToken: boolean }
  ): Promise<LegacyRecord | null>;
  countSubmissionsByFormId(workspaceId: string, formId: string): Promise<number>;
  cancelPendingNudgeJobs(workspaceId: string, leadId: string, nowIso: string): Promise<number>;
  retryDeadLetterJobs(workspaceId: string, nowIso: string): Promise<number>;
  listRecentEvents(workspaceId: string, limit: number): Promise<LegacyRecord[]>;
  getSystemHealthCounts(
    workspaceId: string,
    startOfTodayIso: string
  ): Promise<LegacySystemHealthCounts>;
  upsertMany(
    workspaceId: string,
    collection: LegacyCollectionName,
    records: LegacyRecord[],
    organizationId?: string
  ): Promise<{ insertedCount: number }>;
}

function stripInternalMongoFields(doc: Record<string, unknown>): LegacyRecord {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc)) {
    if (k === '_id' || k === '__v' || k === 'workspaceId' || k === 'organizationId') continue;
    clean[k] = v;
  }
  return clean as LegacyRecord;
}

function toObjectId(id: string, label: string): mongoose.Types.ObjectId {
  if (!isValidObjectIdValue(id)) {
    throw new Error(`Invalid ${label} ObjectId`);
  }
  return new mongoose.Types.ObjectId(id);
}

export function createMongoLegacyStore(): LegacyStore {
  return {
    async list(workspaceId, collection) {
      const wsId = toObjectId(workspaceId, 'workspaceId');
      const docs = await LEGACY_MODELS[collection].find({ workspaceId: wsId }).lean();
      return docs.map((d) => stripInternalMongoFields(d as Record<string, unknown>));
    },

    async findById(workspaceId, collection, id) {
      const wsId = toObjectId(workspaceId, 'workspaceId');
      const doc = await LEGACY_MODELS[collection].findOne({ workspaceId: wsId, id }).lean();
      return doc ? stripInternalMongoFields(doc as Record<string, unknown>) : null;
    },

    async insert(workspaceId, collection, record, organizationId) {
      const wsId = toObjectId(workspaceId, 'workspaceId');
      const orgId = organizationId ? toObjectId(organizationId, 'organizationId') : undefined;
      const clean = sanitizePlainObject({ ...record });
      const created = await LEGACY_MODELS[collection].create({
        ...clean,
        workspaceId: wsId,
        ...(orgId ? { organizationId: orgId } : {}),
      });
      return stripInternalMongoFields(created.toObject() as unknown as Record<string, unknown>);
    },

    async updateById(workspaceId, collection, id, patch) {
      const wsId = toObjectId(workspaceId, 'workspaceId');
      const cleanPatch = sanitizePlainObject(patch);
      delete cleanPatch.id;
      delete cleanPatch._id;
      delete cleanPatch.__v;
      delete cleanPatch.workspaceId;
      delete cleanPatch.organizationId;

      const updated = await LEGACY_MODELS[collection]
        .findOneAndUpdate({ workspaceId: wsId, id }, { $set: cleanPatch }, { new: true })
        .lean();
      return updated ? stripInternalMongoFields(updated as Record<string, unknown>) : null;
    },

    async deleteById(workspaceId, collection, id) {
      const wsId = toObjectId(workspaceId, 'workspaceId');
      const res = await LEGACY_MODELS[collection].deleteOne({ workspaceId: wsId, id });
      return (res.deletedCount ?? 0) > 0;
    },

    async findFormByTokenOrId(workspaceId, tokenOrId, options) {
      const wsId = toObjectId(workspaceId, 'workspaceId');
      const filter = options.onlyActiveByToken
        ? { workspaceId: wsId, token: tokenOrId, status: 'active' }
        : { workspaceId: wsId, $or: [{ id: tokenOrId }, { token: tokenOrId }] };
      const doc = await LEGACY_MODELS.forms.findOne(filter).lean();
      return doc ? stripInternalMongoFields(doc as Record<string, unknown>) : null;
    },

    async countSubmissionsByFormId(workspaceId, formId) {
      const wsId = toObjectId(workspaceId, 'workspaceId');
      return LEGACY_MODELS.submissions.countDocuments({ workspaceId: wsId, formId });
    },

    async cancelPendingNudgeJobs(workspaceId, leadId, nowIso) {
      const wsId = toObjectId(workspaceId, 'workspaceId');
      const res = await LEGACY_MODELS.queue.updateMany(
        {
          workspaceId: wsId,
          leadId,
          status: 'pending',
          type: { $in: ['intake_nudge_step1', 'intake_nudge_step2', 'intake_nudge_step3'] },
        },
        { $set: { status: 'cancelled', cancelledAt: nowIso, updatedAt: nowIso } }
      );
      return res.modifiedCount ?? 0;
    },

    async retryDeadLetterJobs(workspaceId, nowIso) {
      const wsId = toObjectId(workspaceId, 'workspaceId');
      const res = await LEGACY_MODELS.queue.updateMany(
        { workspaceId: wsId, status: 'dead' },
        { $set: { status: 'pending', attempts: 0, lastError: null, updatedAt: nowIso } }
      );
      return res.modifiedCount ?? 0;
    },

    async listRecentEvents(workspaceId, limit) {
      const wsId = toObjectId(workspaceId, 'workspaceId');
      const docs = await LEGACY_MODELS.events
        .find({ workspaceId: wsId })
        .sort({ timestamp: -1, createdAt: -1 })
        .limit(limit)
        .lean();
      return docs.map((d) => stripInternalMongoFields(d as Record<string, unknown>));
    },

    async getSystemHealthCounts(workspaceId, startOfTodayIso) {
      const wsId = toObjectId(workspaceId, 'workspaceId');
      const startDate = new Date(startOfTodayIso);
      const [
        queueDepth,
        deadLetterCount,
        failedWebhooksCount,
        eventsToday,
        notificationsUnread,
        integrationChecks,
        circuitBreakers,
      ] = await Promise.all([
        LEGACY_MODELS.queue.countDocuments({
          workspaceId: wsId,
          status: { $in: ['pending', 'processing'] },
        }),
        LEGACY_MODELS.queue.countDocuments({ workspaceId: wsId, status: 'dead' }),
        LEGACY_MODELS.failed_webhooks.countDocuments({
          workspaceId: wsId,
          status: { $ne: 'resolved' },
        }),
        LEGACY_MODELS.events.countDocuments({
          workspaceId: wsId,
          $or: [{ timestamp: { $gte: startOfTodayIso } }, { createdAt: { $gte: startDate } }],
        }),
        LEGACY_MODELS.notifications.countDocuments({ workspaceId: wsId, read: { $ne: true } }),
        LEGACY_MODELS.integration_checks.find({ workspaceId: wsId }).lean(),
        LEGACY_MODELS.circuit_breakers.find({ workspaceId: wsId }).lean(),
      ]);

      return {
        queue_depth: queueDepth,
        dead_letter_count: deadLetterCount,
        failed_webhooks_count: failedWebhooksCount,
        events_today: eventsToday,
        notifications_unread: notificationsUnread,
        integration_checks: integrationChecks.map((d) =>
          stripInternalMongoFields(d as Record<string, unknown>)
        ),
        circuit_breakers: circuitBreakers.map((d) =>
          stripInternalMongoFields(d as Record<string, unknown>)
        ),
      };
    },

    async upsertMany(workspaceId, collection, records, organizationId) {
      if (records.length === 0) return { insertedCount: 0 };
      const wsId = toObjectId(workspaceId, 'workspaceId');
      const orgId = organizationId ? toObjectId(organizationId, 'organizationId') : undefined;
      const model = LEGACY_MODELS[collection];

      const ops = records.map((raw) => {
        const clean = sanitizePlainObject({ ...raw });
        const { id, ...rest } = clean;
        delete (rest as Record<string, unknown>)._id;
        delete (rest as Record<string, unknown>).__v;
        delete (rest as Record<string, unknown>).workspaceId;
        delete (rest as Record<string, unknown>).organizationId;
        return {
          updateOne: {
            filter: { workspaceId: wsId, id },
            update: {
              $set: rest,
              $setOnInsert: {
                workspaceId: wsId,
                ...(orgId ? { organizationId: orgId } : {}),
                id,
              },
            },
            upsert: true,
            timestamps: false,
          },
        };
      });

      const result = await model.bulkWrite(ops, { ordered: false, timestamps: false });
      return { insertedCount: result.upsertedCount ?? 0 };
    },
  };
}
