import type {
  JourneyEdgeInput,
  JourneyExitGoal,
  JourneyNodeInput,
  JourneyStatus,
  JourneyTrigger,
} from '@intellivia/shared';
import type { JourneyEnrollmentStatus } from '../../models/journey-enrollment.model.js';
import type { JourneyEvaluationContact } from './journeys.conditions.js';

export interface StoredJourney {
  id: string;
  workspaceId: string;
  organizationId: string;
  name: string;
  description?: string;
  trigger: JourneyTrigger;
  status: JourneyStatus;
  nodes: JourneyNodeInput[];
  edges: JourneyEdgeInput[];
  exitGoals: JourneyExitGoal[];
  createdByUserId?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface StoredJourneyEnrollment {
  id: string;
  workspaceId: string;
  organizationId: string;
  journeyId: string;
  contactId: string;
  triggerEvent: string;
  status: JourneyEnrollmentStatus;
  currentNodeId?: string;
  nextRunAt?: Date;
  stepsExecuted: number;
  visitedNodeIds: string[];
  context: Record<string, unknown>;
  exitGoal?: JourneyExitGoal;
  exitReason?: string;
  lastError?: string;
  idempotencyKey?: string;
  completedAt?: Date;
  exitedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateJourneyInput {
  workspaceId: string;
  organizationId: string;
  name: string;
  description?: string;
  trigger: JourneyTrigger;
  status: JourneyStatus;
  nodes: JourneyNodeInput[];
  edges: JourneyEdgeInput[];
  exitGoals: JourneyExitGoal[];
  createdByUserId?: string;
}

export interface ListJourneysFilter {
  status?: JourneyStatus;
  trigger?: JourneyTrigger;
  limit?: number;
}

export interface CreateEnrollmentInput {
  workspaceId: string;
  organizationId: string;
  journeyId: string;
  contactId: string;
  triggerEvent: string;
  status?: JourneyEnrollmentStatus;
  currentNodeId?: string;
  nextRunAt?: Date;
  context?: Record<string, unknown>;
  idempotencyKey?: string;
}

export interface EnrollmentUpdatePatch {
  status?: JourneyEnrollmentStatus;
  currentNodeId?: string | null;
  nextRunAt?: Date | null;
  stepsExecuted?: number;
  visitedNodeIds?: string[];
  context?: Record<string, unknown>;
  exitGoal?: JourneyExitGoal;
  exitReason?: string;
  lastError?: string | null;
  completedAt?: Date;
  exitedAt?: Date;
}

export interface JourneysStore {
  createJourney(input: CreateJourneyInput): Promise<StoredJourney>;
  listJourneys(workspaceId: string, filter?: ListJourneysFilter): Promise<StoredJourney[]>;
  findJourneyById(workspaceId: string, journeyId: string): Promise<StoredJourney | null>;
  listActiveJourneysByTrigger(
    workspaceId: string,
    trigger: JourneyTrigger,
    journeyId?: string
  ): Promise<StoredJourney[]>;
  updateJourneyStatus(
    workspaceId: string,
    journeyId: string,
    status: JourneyStatus
  ): Promise<StoredJourney | null>;
  findContact(workspaceId: string, contactId: string): Promise<JourneyEvaluationContact | null>;
  createEnrollment(input: CreateEnrollmentInput): Promise<StoredJourneyEnrollment>;
  findEnrollmentById(
    workspaceId: string,
    enrollmentId: string
  ): Promise<StoredJourneyEnrollment | null>;
  listEnrollments(
    workspaceId: string,
    journeyId: string,
    limit?: number
  ): Promise<StoredJourneyEnrollment[]>;
  updateEnrollment(
    workspaceId: string,
    enrollmentId: string,
    patch: EnrollmentUpdatePatch
  ): Promise<StoredJourneyEnrollment | null>;
  exitActiveEnrollmentsByGoal(
    workspaceId: string,
    contactId: string,
    goal: JourneyExitGoal,
    reason?: string
  ): Promise<number>;
}
