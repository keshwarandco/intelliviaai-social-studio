import { randomUUID } from 'node:crypto';
import type {
  JourneyEdgeInput,
  JourneyExitGoal,
  JourneyNodeInput,
  JourneyStatus,
  JourneyTrigger,
} from '@intellivia/shared';
import type { JourneyEnrollmentStatus } from '../../models/journey-enrollment.model.js';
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

export class InMemoryJourneysStore implements JourneysStore {
  private readonly journeys = new Map<string, StoredJourney>();
  private readonly enrollments = new Map<string, StoredJourneyEnrollment>();
  private readonly contacts = new Map<string, JourneyEvaluationContact>();

  seedContact(workspaceId: string, contact: JourneyEvaluationContact): void {
    this.contacts.set(`${workspaceId}:${contact.id}`, { ...contact });
  }

  async createJourney(input: CreateJourneyInput): Promise<StoredJourney> {
    const now = new Date();
    const record: StoredJourney = {
      id: randomUUID(),
      workspaceId: input.workspaceId,
      organizationId: input.organizationId,
      name: input.name,
      ...(input.description !== undefined ? { description: input.description } : {}),
      trigger: input.trigger,
      status: input.status,
      nodes: input.nodes.map((n: JourneyNodeInput) => ({ ...n, config: { ...n.config } })),
      edges: input.edges.map((e: JourneyEdgeInput) => ({ ...e })),
      exitGoals: [...input.exitGoals],
      ...(input.createdByUserId !== undefined ? { createdByUserId: input.createdByUserId } : {}),
      createdAt: now,
      updatedAt: now,
    };
    this.journeys.set(record.id, record);
    return structuredClone(record);
  }

  async listJourneys(
    workspaceId: string,
    filter: ListJourneysFilter = {}
  ): Promise<StoredJourney[]> {
    const limit = filter.limit ?? 100;
    const rows = Array.from(this.journeys.values()).filter((j) => {
      if (j.workspaceId !== workspaceId) return false;
      if (filter.status && j.status !== filter.status) return false;
      if (filter.trigger && j.trigger !== filter.trigger) return false;
      return true;
    });
    rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return rows.slice(0, limit).map((r) => structuredClone(r));
  }

  async findJourneyById(workspaceId: string, journeyId: string): Promise<StoredJourney | null> {
    const row = this.journeys.get(journeyId);
    if (!row || row.workspaceId !== workspaceId) return null;
    return structuredClone(row);
  }

  async listActiveJourneysByTrigger(
    workspaceId: string,
    trigger: JourneyTrigger,
    journeyId?: string
  ): Promise<StoredJourney[]> {
    return Array.from(this.journeys.values())
      .filter((j) => {
        if (j.workspaceId !== workspaceId) return false;
        if (j.status !== 'ACTIVE' || j.trigger !== trigger) return false;
        if (journeyId && j.id !== journeyId) return false;
        return true;
      })
      .map((r) => structuredClone(r));
  }

  async updateJourneyStatus(
    workspaceId: string,
    journeyId: string,
    status: JourneyStatus
  ): Promise<StoredJourney | null> {
    const row = this.journeys.get(journeyId);
    if (!row || row.workspaceId !== workspaceId) return null;
    row.status = status;
    row.updatedAt = new Date();
    return structuredClone(row);
  }

  async findContact(
    workspaceId: string,
    contactId: string
  ): Promise<JourneyEvaluationContact | null> {
    const contact = this.contacts.get(`${workspaceId}:${contactId}`);
    return contact ? structuredClone(contact) : null;
  }

  async createEnrollment(input: CreateEnrollmentInput): Promise<StoredJourneyEnrollment> {
    if (input.idempotencyKey) {
      for (const existing of this.enrollments.values()) {
        if (
          existing.workspaceId === input.workspaceId &&
          existing.journeyId === input.journeyId &&
          existing.idempotencyKey === input.idempotencyKey
        ) {
          return structuredClone(existing);
        }
      }
    }
    const now = new Date();
    const record: StoredJourneyEnrollment = {
      id: randomUUID(),
      workspaceId: input.workspaceId,
      organizationId: input.organizationId,
      journeyId: input.journeyId,
      contactId: input.contactId,
      triggerEvent: input.triggerEvent,
      status: input.status ?? 'ACTIVE',
      ...(input.currentNodeId !== undefined ? { currentNodeId: input.currentNodeId } : {}),
      ...(input.nextRunAt !== undefined ? { nextRunAt: input.nextRunAt } : {}),
      stepsExecuted: 0,
      visitedNodeIds: [],
      context: structuredClone(input.context ?? {}),
      ...(input.idempotencyKey !== undefined ? { idempotencyKey: input.idempotencyKey } : {}),
      createdAt: now,
      updatedAt: now,
    };
    this.enrollments.set(record.id, record);
    return structuredClone(record);
  }

  async findEnrollmentById(
    workspaceId: string,
    enrollmentId: string
  ): Promise<StoredJourneyEnrollment | null> {
    const row = this.enrollments.get(enrollmentId);
    if (!row || row.workspaceId !== workspaceId) return null;
    return structuredClone(row);
  }

  async listEnrollments(
    workspaceId: string,
    journeyId: string,
    limit = 100
  ): Promise<StoredJourneyEnrollment[]> {
    const rows = Array.from(this.enrollments.values()).filter(
      (e) => e.workspaceId === workspaceId && e.journeyId === journeyId
    );
    rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return rows.slice(0, limit).map((r) => structuredClone(r));
  }

  async updateEnrollment(
    workspaceId: string,
    enrollmentId: string,
    patch: EnrollmentUpdatePatch
  ): Promise<StoredJourneyEnrollment | null> {
    const row = this.enrollments.get(enrollmentId);
    if (!row || row.workspaceId !== workspaceId) return null;
    Object.assign(row, patch, { updatedAt: new Date() });
    return structuredClone(row);
  }

  async exitActiveEnrollmentsByGoal(
    workspaceId: string,
    contactId: string,
    goal: JourneyExitGoal,
    reason?: string
  ): Promise<number> {
    let exited = 0;
    const now = new Date();
    const activeStatuses = new Set<JourneyEnrollmentStatus>(['ACTIVE', 'WAITING']);
    for (const enr of this.enrollments.values()) {
      if (
        enr.workspaceId !== workspaceId ||
        enr.contactId !== contactId ||
        !activeStatuses.has(enr.status)
      ) {
        continue;
      }
      const journey = this.journeys.get(enr.journeyId);
      if (!journey || journey.workspaceId !== workspaceId || !journey.exitGoals.includes(goal)) {
        continue;
      }
      enr.status = 'EXITED';
      enr.exitGoal = goal;
      enr.exitReason = reason ?? `Exited on goal: ${goal}`;
      enr.exitedAt = now;
      enr.nextRunAt = undefined;
      enr.updatedAt = now;
      exited += 1;
    }
    return exited;
  }
}
