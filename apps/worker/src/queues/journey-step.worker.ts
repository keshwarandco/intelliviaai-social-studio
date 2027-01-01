import { Worker, type ConnectionOptions, type Job } from 'bullmq';
import type {
  DirectChannel,
  JourneyEdgeInput,
  JourneyExitGoal,
  JourneyNodeInput,
  JourneyStatus,
} from '@intellivia/shared';
import {
  evaluateJourneyRun,
  type JourneyEvaluationContact,
  type JourneyRunEvaluationResult,
} from '@intellivia/api/worker-runtime';

export const JOURNEY_STEP_QUEUE = 'journey-step';

export interface JourneyStepJobData {
  workspaceId: string;
  organizationId: string;
  journeyId: string;
  enrollmentId: string;
  contactId: string;
  nodeId?: string;
  trigger?: string;
}

export interface JourneyStepDeps {
  loadJourney: (
    workspaceId: string,
    journeyId: string
  ) => Promise<{
    id: string;
    workspaceId: string;
    status: JourneyStatus;
    nodes: JourneyNodeInput[];
    edges: JourneyEdgeInput[];
    exitGoals: JourneyExitGoal[];
  } | null>;
  loadEnrollment: (
    workspaceId: string,
    enrollmentId: string
  ) => Promise<{
    id: string;
    workspaceId: string;
    organizationId: string;
    journeyId: string;
    contactId: string;
    status: 'ACTIVE' | 'WAITING' | 'COMPLETED' | 'EXITED' | 'FAILED';
    currentNodeId?: string;
    stepsExecuted: number;
    visitedNodeIds: string[];
    context: Record<string, unknown>;
  } | null>;
  loadContact: (workspaceId: string, contactId: string) => Promise<JourneyEvaluationContact | null>;
  checkCompliance: (input: {
    workspaceId: string;
    contact: JourneyEvaluationContact;
    channel: DirectChannel;
    dltTemplateId?: string;
    nowUtc: Date;
  }) => Promise<{ allowed: boolean; code?: string; deferUntilUtc?: Date; reason?: string }>;
  sendMessage: (input: {
    workspaceId: string;
    organizationId: string;
    contact: JourneyEvaluationContact;
    channel: DirectChannel;
    config: Record<string, unknown>;
    nodeId: string;
    idempotencyKey: string;
  }) => Promise<{
    status: 'QUEUED' | 'SENT' | 'DEFERRED' | 'FAILED';
    deferUntilUtc?: Date;
    errorCode?: string;
    errorMessage?: string;
    retryable?: boolean;
  }>;
  callWebhook: (input: {
    url: string;
    method: 'POST' | 'PUT';
    headers?: Record<string, string>;
    body: Record<string, unknown>;
    timeoutMs: number;
  }) => Promise<void>;
  createTask: (input: {
    workspaceId: string;
    organizationId: string;
    contactId: string;
    nodeId: string;
    config: Record<string, unknown>;
  }) => Promise<void>;
  saveEnrollmentState: (
    workspaceId: string,
    enrollmentId: string,
    update: {
      status: 'ACTIVE' | 'WAITING' | 'COMPLETED' | 'EXITED' | 'FAILED';
      currentNodeId?: string | null;
      nextRunAt?: Date | null;
      stepsExecuted: number;
      visitedNodeIds: string[];
      context: Record<string, unknown>;
      exitGoal?: JourneyExitGoal;
      exitReason?: string;
      lastError?: string | null;
      completedAt?: Date;
      exitedAt?: Date;
    }
  ) => Promise<void>;
  scheduleNextStep: (input: {
    workspaceId: string;
    organizationId: string;
    journeyId: string;
    enrollmentId: string;
    contactId: string;
    nodeId: string;
    nextAttemptAt: Date;
    idempotencyKey: string;
  }) => Promise<void>;
  maxStepsPerRun?: number;
  now?: () => Date;
}

/**
 * Executes a `journey.step.due` job by running the DAG evaluator with cycle/step guards,
 * scheduling deferred quiet-hour or delay continuations, and failing closed on errors.
 */
export async function executeJourneyStepJob(
  data: JourneyStepJobData,
  deps: JourneyStepDeps,
  executionMeta: { attempt?: number; maxAttempts?: number } = {}
): Promise<JourneyRunEvaluationResult> {
  const now = deps.now ? deps.now() : new Date();
  const attempt = executionMeta.attempt ?? 1;
  const maxAttempts = executionMeta.maxAttempts ?? 1;
  const [journey, enrollment] = await Promise.all([
    deps.loadJourney(data.workspaceId, data.journeyId),
    deps.loadEnrollment(data.workspaceId, data.enrollmentId),
  ]);

  if (!journey || !enrollment) {
    return {
      status: 'FAILED',
      stepsExecuted: enrollment?.stepsExecuted ?? 0,
      stepsInRun: 0,
      visitedNodeIds: enrollment?.visitedNodeIds ?? [],
      context: enrollment?.context ?? {},
      errorCode: 'JOURNEY_OR_ENROLLMENT_NOT_FOUND',
      lastError: !journey ? 'Journey not found' : 'Journey enrollment not found',
      retryable: false,
    };
  }

  if (
    enrollment.status === 'COMPLETED' ||
    enrollment.status === 'EXITED' ||
    enrollment.status === 'FAILED'
  ) {
    return {
      status: enrollment.status,
      currentNodeId: enrollment.currentNodeId,
      stepsExecuted: enrollment.stepsExecuted,
      stepsInRun: 0,
      visitedNodeIds: enrollment.visitedNodeIds,
      context: enrollment.context,
    };
  }

  if (journey.status !== 'ACTIVE') {
    const exitReason = `Journey status is ${journey.status}`;
    await deps.saveEnrollmentState(data.workspaceId, enrollment.id, {
      status: 'EXITED',
      currentNodeId: enrollment.currentNodeId ?? null,
      nextRunAt: null,
      stepsExecuted: enrollment.stepsExecuted,
      visitedNodeIds: enrollment.visitedNodeIds,
      context: enrollment.context,
      exitReason,
      exitedAt: now,
      lastError: null,
    });
    return {
      status: 'EXITED',
      currentNodeId: enrollment.currentNodeId,
      stepsExecuted: enrollment.stepsExecuted,
      stepsInRun: 0,
      visitedNodeIds: enrollment.visitedNodeIds,
      context: enrollment.context,
      exitReason,
    };
  }

  const contact = await deps.loadContact(data.workspaceId, enrollment.contactId);
  if (!contact) {
    const missingErr = 'Enrolled contact not found';
    await deps.saveEnrollmentState(data.workspaceId, enrollment.id, {
      status: 'FAILED',
      currentNodeId: enrollment.currentNodeId ?? null,
      nextRunAt: null,
      stepsExecuted: enrollment.stepsExecuted,
      visitedNodeIds: enrollment.visitedNodeIds,
      context: enrollment.context,
      lastError: missingErr,
    });
    return {
      status: 'FAILED',
      stepsExecuted: enrollment.stepsExecuted,
      stepsInRun: 0,
      visitedNodeIds: enrollment.visitedNodeIds,
      context: enrollment.context,
      errorCode: 'CONTACT_NOT_FOUND',
      lastError: missingErr,
      retryable: false,
    };
  }

  const result = await evaluateJourneyRun({
    journey,
    enrollment,
    contact,
    startNodeId: enrollment.currentNodeId ?? data.nodeId,
    maxStepsPerRun: deps.maxStepsPerRun,
    now,
    executors: {
      checkCompliance: ({ contact: c, channel, dltTemplateId, nowUtc }) =>
        deps.checkCompliance({
          workspaceId: data.workspaceId,
          contact: c,
          channel,
          dltTemplateId,
          nowUtc,
        }),
      sendMessage: ({ contact: c, channel, config, nodeId, idempotencyKey }) =>
        deps.sendMessage({
          workspaceId: data.workspaceId,
          organizationId: enrollment.organizationId || data.organizationId,
          contact: c,
          channel,
          config,
          nodeId,
          idempotencyKey,
        }),
      callWebhook: deps.callWebhook,
      createTask: ({ contactId, nodeId, config }) =>
        deps.createTask({
          workspaceId: data.workspaceId,
          organizationId: enrollment.organizationId || data.organizationId,
          contactId,
          nodeId,
          config,
        }),
    },
  });

  if (result.status === 'WAITING' && result.currentNodeId && result.nextRunAt) {
    await deps.saveEnrollmentState(data.workspaceId, enrollment.id, {
      status: 'WAITING',
      currentNodeId: result.currentNodeId,
      nextRunAt: result.nextRunAt,
      stepsExecuted: result.stepsExecuted,
      visitedNodeIds: result.visitedNodeIds,
      context: result.context,
      lastError: null,
    });
    await deps.scheduleNextStep({
      workspaceId: data.workspaceId,
      organizationId: enrollment.organizationId || data.organizationId,
      journeyId: journey.id,
      enrollmentId: enrollment.id,
      contactId: enrollment.contactId,
      nodeId: result.currentNodeId,
      nextAttemptAt: result.nextRunAt,
      idempotencyKey: `journey.step.due:${enrollment.id}:${result.currentNodeId}:${result.stepsExecuted}`,
    });
    return result;
  }

  if (result.status === 'FAILED' && result.retryable && attempt < maxAttempts) {
    await deps.saveEnrollmentState(data.workspaceId, enrollment.id, {
      status: 'ACTIVE',
      currentNodeId: result.currentNodeId ?? enrollment.currentNodeId ?? null,
      nextRunAt: null,
      stepsExecuted: Math.max(enrollment.stepsExecuted, result.stepsExecuted - 1),
      visitedNodeIds: result.visitedNodeIds.slice(
        0,
        Math.max(enrollment.visitedNodeIds.length, result.visitedNodeIds.length - 1)
      ),
      context: result.context,
      lastError: result.lastError ?? 'Retryable journey step failure',
    });
    return result;
  }

  await deps.saveEnrollmentState(data.workspaceId, enrollment.id, {
    status: result.status,
    currentNodeId: result.currentNodeId ?? null,
    nextRunAt: null,
    stepsExecuted: result.stepsExecuted,
    visitedNodeIds: result.visitedNodeIds,
    context: result.context,
    ...(result.exitGoal !== undefined ? { exitGoal: result.exitGoal } : {}),
    ...(result.exitReason !== undefined ? { exitReason: result.exitReason } : {}),
    lastError: result.status === 'FAILED' ? (result.lastError ?? 'Journey step failed') : null,
    ...(result.status === 'COMPLETED' ? { completedAt: now } : {}),
    ...(result.status === 'EXITED' ? { exitedAt: now } : {}),
  });

  return result;
}

export function createJourneyStepWorker(options: {
  connection: ConnectionOptions;
  concurrency: number;
  prefix: string;
  deps: JourneyStepDeps;
}): Worker<JourneyStepJobData, JourneyRunEvaluationResult> {
  return new Worker<JourneyStepJobData, JourneyRunEvaluationResult>(
    JOURNEY_STEP_QUEUE,
    async (job: Job<JourneyStepJobData>) => {
      const attempt = (job.attemptsMade ?? 0) + 1;
      const maxAttempts = job.opts?.attempts ?? 1;
      const result = await executeJourneyStepJob(job.data, options.deps, { attempt, maxAttempts });
      if (result.status === 'FAILED' && result.retryable) {
        throw new Error(result.lastError ?? 'Retryable journey step failure');
      }
      return result;
    },
    {
      connection: options.connection,
      concurrency: options.concurrency,
      prefix: options.prefix,
    }
  );
}
