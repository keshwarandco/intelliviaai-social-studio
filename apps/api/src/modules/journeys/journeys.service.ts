import { z } from 'zod';
import {
  JourneyCreateSchema,
  JourneyExitGoalSchema,
  JourneyStatusSchema,
  JourneyTriggerSchema,
  type JourneyExitGoal,
  type JourneyStatus,
  type JourneyTrigger,
} from '@intellivia/shared';
import { enqueueOutboxEvent, type EnqueueOutboxEventInput } from '../../models/outbox-event.model.js';
import {
  JourneyEvaluationError,
  validatePublicWebhookUrl,
} from './journeys.evaluator.js';
import { InMemoryJourneysStore } from './journeys.memory-store.js';
import {
  MongoJourneysStore,
  type JourneysStore,
  type StoredJourney,
  type StoredJourneyEnrollment,
} from './journeys.store.js';

export { InMemoryJourneysStore, MongoJourneysStore, type JourneysStore };

export class JourneysError extends Error {
  public readonly statusCode: number;
  public readonly code?: string;

  constructor(statusCode: number, message: string, code?: string) {
    super(message);
    this.name = 'JourneysError';
    this.statusCode = statusCode;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export const JourneyStatusUpdateSchema = z.object({
  status: JourneyStatusSchema,
});

export const ListJourneysQuerySchema = z.object({
  status: JourneyStatusSchema.optional(),
  trigger: JourneyTriggerSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export const ListEnrollmentsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export const JourneyTriggerInputSchema = z.object({
  trigger: JourneyTriggerSchema,
  contactId: z.string().trim().min(1).max(128),
  journeyId: z.string().trim().min(1).max(128).optional(),
  idempotencyKey: z.string().trim().min(1).max(256).optional(),
  eventPayload: z.record(z.unknown()).default({}),
  exitGoal: JourneyExitGoalSchema.optional(),
});

export interface PublicJourney {
  id: string;
  workspaceId: string;
  organizationId: string;
  name: string;
  description?: string;
  trigger: JourneyTrigger;
  status: JourneyStatus;
  nodes: StoredJourney['nodes'];
  edges: StoredJourney['edges'];
  exitGoals: JourneyExitGoal[];
  createdByUserId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PublicJourneyEnrollment {
  id: string;
  workspaceId: string;
  organizationId: string;
  journeyId: string;
  contactId: string;
  triggerEvent: string;
  status: StoredJourneyEnrollment['status'];
  currentNodeId?: string;
  nextRunAt?: string;
  stepsExecuted: number;
  visitedNodeIds: string[];
  context: Record<string, unknown>;
  exitGoal?: JourneyExitGoal;
  exitReason?: string;
  lastError?: string;
  completedAt?: string;
  exitedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export function toPublicJourney(journey: StoredJourney): PublicJourney {
  return {
    id: journey.id,
    workspaceId: journey.workspaceId,
    organizationId: journey.organizationId,
    name: journey.name,
    ...(journey.description !== undefined ? { description: journey.description } : {}),
    trigger: journey.trigger,
    status: journey.status,
    nodes: journey.nodes,
    edges: journey.edges,
    exitGoals: journey.exitGoals,
    ...(journey.createdByUserId !== undefined ? { createdByUserId: journey.createdByUserId } : {}),
    createdAt: journey.createdAt.toISOString(),
    updatedAt: journey.updatedAt.toISOString(),
  };
}

export function toPublicEnrollment(enr: StoredJourneyEnrollment): PublicJourneyEnrollment {
  return {
    id: enr.id,
    workspaceId: enr.workspaceId,
    organizationId: enr.organizationId,
    journeyId: enr.journeyId,
    contactId: enr.contactId,
    triggerEvent: enr.triggerEvent,
    status: enr.status,
    ...(enr.currentNodeId !== undefined ? { currentNodeId: enr.currentNodeId } : {}),
    ...(enr.nextRunAt ? { nextRunAt: enr.nextRunAt.toISOString() } : {}),
    stepsExecuted: enr.stepsExecuted,
    visitedNodeIds: enr.visitedNodeIds,
    context: enr.context,
    ...(enr.exitGoal !== undefined ? { exitGoal: enr.exitGoal } : {}),
    ...(enr.exitReason !== undefined ? { exitReason: enr.exitReason } : {}),
    ...(enr.lastError !== undefined ? { lastError: enr.lastError } : {}),
    ...(enr.completedAt ? { completedAt: enr.completedAt.toISOString() } : {}),
    ...(enr.exitedAt ? { exitedAt: enr.exitedAt.toISOString() } : {}),
    createdAt: enr.createdAt.toISOString(),
    updatedAt: enr.updatedAt.toISOString(),
  };
}

export interface JourneysServiceOptions {
  store?: JourneysStore;
  enqueueOutbox?: (input: EnqueueOutboxEventInput) => Promise<unknown>;
}

export class JourneysService {
  private readonly store: JourneysStore;
  private readonly enqueueOutbox: (input: EnqueueOutboxEventInput) => Promise<unknown>;

  constructor(options: JourneysServiceOptions = {}) {
    this.store = options.store ?? new MongoJourneysStore();
    this.enqueueOutbox = options.enqueueOutbox ?? ((input) => enqueueOutboxEvent(input));
  }

  async createJourney(params: {
    workspaceId: string;
    organizationId: string;
    userId?: string;
    rawInput: unknown;
  }): Promise<PublicJourney> {
    const parsed = JourneyCreateSchema.parse(params.rawInput);
    for (const node of parsed.nodes) {
      if (node.type === 'webhook') {
        try {
          validatePublicWebhookUrl(node.config.url);
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Invalid webhook URL';
          const code = err instanceof JourneyEvaluationError ? err.code : 'SSRF_BLOCKED_URL';
          throw new JourneysError(400, message, code);
        }
      }
    }

    const created = await this.store.createJourney({
      workspaceId: params.workspaceId,
      organizationId: params.organizationId,
      name: parsed.name,
      description: parsed.description,
      trigger: parsed.trigger,
      status: parsed.status,
      nodes: parsed.nodes,
      edges: parsed.edges,
      exitGoals: parsed.exitGoals,
      createdByUserId: params.userId,
    });
    return toPublicJourney(created);
  }

  async listJourneys(workspaceId: string, rawFilter?: unknown): Promise<PublicJourney[]> {
    const filter = ListJourneysQuerySchema.parse(rawFilter ?? {});
    const rows = await this.store.listJourneys(workspaceId, filter);
    return rows.map(toPublicJourney);
  }

  async updateStatus(
    workspaceId: string,
    journeyId: string,
    rawInput: unknown
  ): Promise<PublicJourney> {
    const parsed = JourneyStatusUpdateSchema.parse(rawInput);
    const updated = await this.store.updateJourneyStatus(workspaceId, journeyId, parsed.status);
    if (!updated) {
      throw new JourneysError(404, 'Journey not found', 'JOURNEY_NOT_FOUND');
    }
    return toPublicJourney(updated);
  }

  async listEnrollments(
    workspaceId: string,
    journeyId: string,
    rawQuery?: unknown
  ): Promise<PublicJourneyEnrollment[]> {
    const query = ListEnrollmentsQuerySchema.parse(rawQuery ?? {});
    const journey = await this.store.findJourneyById(workspaceId, journeyId);
    if (!journey) {
      throw new JourneysError(404, 'Journey not found', 'JOURNEY_NOT_FOUND');
    }
    const rows = await this.store.listEnrollments(workspaceId, journeyId, query.limit);
    return rows.map(toPublicEnrollment);
  }

  async triggerJourney(params: {
    workspaceId: string;
    organizationId: string;
    rawInput: unknown;
  }): Promise<{ enrollments: PublicJourneyEnrollment[]; exitedCount: number }> {
    const parsed = JourneyTriggerInputSchema.parse(params.rawInput);
    const contact = await this.store.findContact(params.workspaceId, parsed.contactId);
    if (!contact) {
      throw new JourneysError(404, 'Contact not found', 'CONTACT_NOT_FOUND');
    }

    let exitedCount = 0;
    if (parsed.exitGoal) {
      exitedCount = await this.store.exitActiveEnrollmentsByGoal(
        params.workspaceId,
        contact.id,
        parsed.exitGoal,
        `Goal triggered via ${parsed.trigger}: ${parsed.exitGoal}`
      );
    }

    const journeys = await this.store.listActiveJourneysByTrigger(
      params.workspaceId,
      parsed.trigger,
      parsed.journeyId
    );
    if (parsed.journeyId && journeys.length === 0) {
      const existing = await this.store.findJourneyById(params.workspaceId, parsed.journeyId);
      if (!existing) {
        throw new JourneysError(404, 'Journey not found', 'JOURNEY_NOT_FOUND');
      }
      throw new JourneysError(
        409,
        `Journey ${parsed.journeyId} is not ACTIVE for trigger ${parsed.trigger}`,
        'JOURNEY_NOT_ACTIVE'
      );
    }

    const enrollments: PublicJourneyEnrollment[] = [];
    for (const journey of journeys) {
      const entryNode = journey.nodes.find((n) => n.type === 'trigger') ?? journey.nodes[0];
      if (!entryNode) continue;

      const enrollment = await this.store.createEnrollment({
        workspaceId: params.workspaceId,
        organizationId: params.organizationId,
        journeyId: journey.id,
        contactId: contact.id,
        triggerEvent: parsed.trigger,
        status: 'ACTIVE',
        currentNodeId: entryNode.id,
        context: parsed.eventPayload,
        idempotencyKey: parsed.idempotencyKey
          ? `${parsed.idempotencyKey}:${journey.id}`
          : undefined,
      });

      await this.enqueueOutbox({
        workspaceId: params.workspaceId,
        organizationId: params.organizationId,
        eventType: 'journey.step.due',
        aggregateType: 'JourneyEnrollment',
        aggregateId: enrollment.id,
        idempotencyKey: `journey.step.due:${enrollment.id}:${entryNode.id}:0`,
        payload: {
          workspaceId: params.workspaceId,
          organizationId: params.organizationId,
          journeyId: journey.id,
          enrollmentId: enrollment.id,
          contactId: contact.id,
          nodeId: entryNode.id,
          trigger: parsed.trigger,
        },
      });

      enrollments.push(toPublicEnrollment(enrollment));
    }

    return { enrollments, exitedCount };
  }

  async exitEnrollmentsOnGoal(params: {
    workspaceId: string;
    contactId: string;
    goal: JourneyExitGoal;
    reason?: string;
  }): Promise<number> {
    return this.store.exitActiveEnrollmentsByGoal(
      params.workspaceId,
      params.contactId,
      params.goal,
      params.reason
    );
  }
}
