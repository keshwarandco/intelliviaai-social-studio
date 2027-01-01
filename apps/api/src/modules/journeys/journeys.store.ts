import mongoose from 'mongoose';
import type { JourneyExitGoal, JourneyStatus, JourneyTrigger } from '@intellivia/shared';
import { ContactModel } from '../../models/contact.model.js';
import {
  JourneyEnrollmentModel,
  type JourneyEnrollmentDoc,
} from '../../models/journey-enrollment.model.js';
import { JourneyModel, type JourneyDoc } from '../../models/journey.model.js';
import { isValidObjectIdValue } from '../../plugins/tenant-plugin.js';
import type { JourneyEvaluationContact } from './journeys.conditions.js';
import type {
  CreateEnrollmentInput,
  CreateJourneyInput,
  EnrollmentUpdatePatch,
  JourneysStore,
  ListJourneysFilter,
  StoredJourney,
  StoredJourneyEnrollment,
} from './journeys.types.js';

export type {
  CreateEnrollmentInput,
  CreateJourneyInput,
  EnrollmentUpdatePatch,
  JourneysStore,
  ListJourneysFilter,
  StoredJourney,
  StoredJourneyEnrollment,
};

type LeanJourney = JourneyDoc & { _id: { toHexString(): string } };
type LeanEnrollment = JourneyEnrollmentDoc & { _id: { toHexString(): string } };

function mapJourney(doc: LeanJourney): StoredJourney {
  return {
    id: doc._id.toHexString(),
    workspaceId: doc.workspaceId.toHexString(),
    organizationId: doc.organizationId.toHexString(),
    name: doc.name,
    ...(doc.description !== undefined ? { description: doc.description } : {}),
    trigger: doc.trigger,
    status: doc.status,
    nodes: (doc.nodes ?? []).map((n) => ({
      id: n.id,
      type: n.type,
      ...(n.label !== undefined ? { label: n.label } : {}),
      config: (n.config ?? {}) as Record<string, unknown>,
      ...(n.position ? { position: n.position } : {}),
    })),
    edges: (doc.edges ?? []).map((e) => ({
      ...(e.id !== undefined ? { id: e.id } : {}),
      source: e.source,
      target: e.target,
      ...(e.conditionBranch !== undefined ? { conditionBranch: e.conditionBranch } : {}),
    })),
    exitGoals: [...(doc.exitGoals ?? [])],
    ...(doc.createdByUserId !== undefined ? { createdByUserId: doc.createdByUserId } : {}),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function mapEnrollment(doc: LeanEnrollment): StoredJourneyEnrollment {
  return {
    id: doc._id.toHexString(),
    workspaceId: doc.workspaceId.toHexString(),
    organizationId: doc.organizationId.toHexString(),
    journeyId: doc.journeyId.toHexString(),
    contactId: doc.contactId,
    triggerEvent: doc.triggerEvent,
    status: doc.status,
    ...(doc.currentNodeId !== undefined ? { currentNodeId: doc.currentNodeId } : {}),
    ...(doc.nextRunAt !== undefined ? { nextRunAt: doc.nextRunAt } : {}),
    stepsExecuted: doc.stepsExecuted ?? 0,
    visitedNodeIds: [...(doc.visitedNodeIds ?? [])],
    context: (doc.context ?? {}) as Record<string, unknown>,
    ...(doc.exitGoal !== undefined ? { exitGoal: doc.exitGoal } : {}),
    ...(doc.exitReason !== undefined ? { exitReason: doc.exitReason } : {}),
    ...(doc.lastError !== undefined ? { lastError: doc.lastError } : {}),
    ...(doc.idempotencyKey !== undefined ? { idempotencyKey: doc.idempotencyKey } : {}),
    ...(doc.completedAt !== undefined ? { completedAt: doc.completedAt } : {}),
    ...(doc.exitedAt !== undefined ? { exitedAt: doc.exitedAt } : {}),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export class MongoJourneysStore implements JourneysStore {
  async createJourney(input: CreateJourneyInput): Promise<StoredJourney> {
    if (!isValidObjectIdValue(input.workspaceId) || !isValidObjectIdValue(input.organizationId)) {
      throw new Error('Invalid workspaceId or organizationId');
    }
    const created = await JourneyModel.create({
      workspaceId: new mongoose.Types.ObjectId(input.workspaceId),
      organizationId: new mongoose.Types.ObjectId(input.organizationId),
      name: input.name,
      description: input.description,
      trigger: input.trigger,
      status: input.status,
      nodes: input.nodes,
      edges: input.edges,
      exitGoals: input.exitGoals,
      createdByUserId: input.createdByUserId,
    });
    return mapJourney(created.toObject() as LeanJourney);
  }

  async listJourneys(
    workspaceId: string,
    filter: ListJourneysFilter = {}
  ): Promise<StoredJourney[]> {
    if (!isValidObjectIdValue(workspaceId)) return [];
    const query: Record<string, unknown> = { workspaceId };
    if (filter.status) query.status = filter.status;
    if (filter.trigger) query.trigger = filter.trigger;
    const docs = await JourneyModel.find(query)
      .sort({ createdAt: -1 })
      .limit(filter.limit ?? 100)
      .lean();
    return docs.map((d) => mapJourney(d as LeanJourney));
  }

  async findJourneyById(workspaceId: string, journeyId: string): Promise<StoredJourney | null> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(journeyId)) return null;
    const doc = await JourneyModel.findOne({ _id: journeyId, workspaceId }).lean();
    return doc ? mapJourney(doc as LeanJourney) : null;
  }

  async listActiveJourneysByTrigger(
    workspaceId: string,
    trigger: JourneyTrigger,
    journeyId?: string
  ): Promise<StoredJourney[]> {
    if (!isValidObjectIdValue(workspaceId)) return [];
    if (journeyId && !isValidObjectIdValue(journeyId)) return [];
    const query: Record<string, unknown> = { workspaceId, status: 'ACTIVE', trigger };
    if (journeyId) query._id = journeyId;
    const docs = await JourneyModel.find(query).lean();
    return docs.map((d) => mapJourney(d as LeanJourney));
  }

  async updateJourneyStatus(
    workspaceId: string,
    journeyId: string,
    status: JourneyStatus
  ): Promise<StoredJourney | null> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(journeyId)) return null;
    const doc = await JourneyModel.findOneAndUpdate(
      { _id: journeyId, workspaceId },
      { $set: { status } },
      { new: true }
    ).lean();
    return doc ? mapJourney(doc as LeanJourney) : null;
  }

  async findContact(
    workspaceId: string,
    contactId: string
  ): Promise<JourneyEvaluationContact | null> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(contactId)) return null;
    const doc = await ContactModel.findOne({ _id: contactId, workspaceId }).lean();
    if (!doc) return null;
    return {
      id: doc._id.toHexString(),
      country: doc.country,
      timezone: doc.timezone,
      email: doc.email,
      phone: doc.phone,
      tags: doc.tags ?? [],
      smsOptIn: doc.smsOptIn,
      emailOptIn: doc.emailOptIn,
      whatsappOptIn: doc.whatsappOptIn,
      rcsOptIn: doc.rcsOptIn,
      webPushOptIn: doc.webPushOptIn,
      suppressedChannels: doc.suppressedChannels ?? [],
      caslConsentType: doc.caslConsentType,
      caslConsentedAt: doc.caslConsentedAt,
      isErased: doc.isErased,
    };
  }

  async createEnrollment(input: CreateEnrollmentInput): Promise<StoredJourneyEnrollment> {
    if (!isValidObjectIdValue(input.workspaceId) || !isValidObjectIdValue(input.organizationId)) {
      throw new Error('Invalid workspaceId or organizationId');
    }
    if (!isValidObjectIdValue(input.journeyId)) {
      throw new Error('Invalid journeyId');
    }
    if (input.idempotencyKey) {
      const doc = await JourneyEnrollmentModel.findOneAndUpdate(
        {
          workspaceId: input.workspaceId,
          journeyId: input.journeyId,
          idempotencyKey: input.idempotencyKey,
        },
        {
          $setOnInsert: {
            workspaceId: new mongoose.Types.ObjectId(input.workspaceId),
            organizationId: new mongoose.Types.ObjectId(input.organizationId),
            journeyId: new mongoose.Types.ObjectId(input.journeyId),
            contactId: input.contactId,
            triggerEvent: input.triggerEvent,
            status: input.status ?? 'ACTIVE',
            currentNodeId: input.currentNodeId,
            nextRunAt: input.nextRunAt,
            stepsExecuted: 0,
            visitedNodeIds: [],
            context: input.context ?? {},
            idempotencyKey: input.idempotencyKey,
          },
        },
        { upsert: true, new: true }
      ).lean();
      if (!doc) throw new Error('Failed to create enrollment');
      return mapEnrollment(doc as LeanEnrollment);
    }

    const created = await JourneyEnrollmentModel.create({
      workspaceId: new mongoose.Types.ObjectId(input.workspaceId),
      organizationId: new mongoose.Types.ObjectId(input.organizationId),
      journeyId: new mongoose.Types.ObjectId(input.journeyId),
      contactId: input.contactId,
      triggerEvent: input.triggerEvent,
      status: input.status ?? 'ACTIVE',
      currentNodeId: input.currentNodeId,
      nextRunAt: input.nextRunAt,
      stepsExecuted: 0,
      visitedNodeIds: [],
      context: input.context ?? {},
    });
    return mapEnrollment(created.toObject() as LeanEnrollment);
  }

  async findEnrollmentById(
    workspaceId: string,
    enrollmentId: string
  ): Promise<StoredJourneyEnrollment | null> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(enrollmentId)) return null;
    const doc = await JourneyEnrollmentModel.findOne({ _id: enrollmentId, workspaceId }).lean();
    return doc ? mapEnrollment(doc as LeanEnrollment) : null;
  }

  async listEnrollments(
    workspaceId: string,
    journeyId: string,
    limit = 100
  ): Promise<StoredJourneyEnrollment[]> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(journeyId)) return [];
    const docs = await JourneyEnrollmentModel.find({ workspaceId, journeyId })
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean();
    return docs.map((d) => mapEnrollment(d as LeanEnrollment));
  }

  async updateEnrollment(
    workspaceId: string,
    enrollmentId: string,
    patch: EnrollmentUpdatePatch
  ): Promise<StoredJourneyEnrollment | null> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(enrollmentId)) return null;
    const set: Record<string, unknown> = {};
    const unset: Record<string, 1> = {};
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) unset[k] = 1;
      else if (v !== undefined) set[k] = v;
    }
    const doc = await JourneyEnrollmentModel.findOneAndUpdate(
      { _id: enrollmentId, workspaceId },
      { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}) },
      { new: true }
    ).lean();
    return doc ? mapEnrollment(doc as LeanEnrollment) : null;
  }

  async exitActiveEnrollmentsByGoal(
    workspaceId: string,
    contactId: string,
    goal: JourneyExitGoal,
    reason?: string
  ): Promise<number> {
    if (!isValidObjectIdValue(workspaceId)) return 0;
    const matchingJourneys = await JourneyModel.find({ workspaceId, exitGoals: goal })
      .select('_id')
      .lean();
    if (matchingJourneys.length === 0) return 0;
    const res = await JourneyEnrollmentModel.updateMany(
      {
        workspaceId,
        contactId,
        journeyId: { $in: matchingJourneys.map((j) => j._id) },
        status: { $in: ['ACTIVE', 'WAITING'] },
      },
      {
        $set: {
          status: 'EXITED',
          exitGoal: goal,
          exitReason: reason ?? `Exited on goal: ${goal}`,
          exitedAt: new Date(),
        },
        $unset: { nextRunAt: 1 },
      }
    );
    return res.modifiedCount ?? 0;
  }
}
