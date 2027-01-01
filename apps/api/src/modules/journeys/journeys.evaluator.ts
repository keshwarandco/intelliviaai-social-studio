import {
  DirectChannelSchema,
  JOURNEY_EXIT_GOALS,
  type JourneyEdgeInput,
  type JourneyExitGoal,
  type JourneyNodeInput,
} from '@intellivia/shared';
import {
  DEFAULT_MAX_STEPS_PER_RUN,
  JourneyEvaluationError,
  assertSafePublicUrlWithDns,
  evaluateIfElseCondition,
  parseDelayMs,
  resolveNextEdge,
  sanitizeWebhookHeaders,
  validatePublicWebhookUrl,
  type DnsLookupFn,
  type JourneyEvaluationContact,
  type JourneyRunEvaluationResult,
  type JourneyStepExecutors,
} from './journeys.conditions.js';

export {
  DEFAULT_MAX_STEPS_PER_RUN,
  JourneyEvaluationError,
  assertSafePublicUrlWithDns,
  evaluateIfElseCondition,
  resolveNextEdge,
  sanitizeWebhookHeaders,
  validatePublicWebhookUrl,
  type DnsLookupFn,
  type JourneyEvaluationContact,
  type JourneyRunEvaluationResult,
  type JourneyStepExecutors,
};

const EXIT_GOAL_SET = new Set<string>(JOURNEY_EXIT_GOALS);
const SUPPRESSION_BLOCK_CODES = new Set([
  'CONTACT_ERASED',
  'CHANNEL_SUPPRESSED',
  'MISSING_OPT_IN',
  'CASL_IMPLIED_EXPIRED',
]);

function detectPreemptedExitGoal(
  exitGoals: ReadonlyArray<JourneyExitGoal>,
  contact: JourneyEvaluationContact,
  context: Record<string, unknown>
): { goal: JourneyExitGoal; reason: string } | null {
  const goalSet = new Set(exitGoals);
  if (contact.isErased && goalSet.has('unsubscribed')) {
    return { goal: 'unsubscribed', reason: 'Contact anonymized/unsubscribed' };
  }
  const achieved = typeof context.achievedGoal === 'string' ? context.achievedGoal : undefined;
  if (achieved && EXIT_GOAL_SET.has(achieved) && goalSet.has(achieved as JourneyExitGoal)) {
    return { goal: achieved as JourneyExitGoal, reason: `Goal achieved: ${achieved}` };
  }
  if (context.converted === true && goalSet.has('converted')) {
    return { goal: 'converted', reason: 'Contact converted' };
  }
  if (context.hasReplied === true && goalSet.has('replied')) {
    return { goal: 'replied', reason: 'Contact replied' };
  }
  return null;
}

function failResult(
  state: {
    currentNodeId: string;
    stepsExecuted: number;
    stepsInRun: number;
    visitedNodeIds: string[];
    context: Record<string, unknown>;
  },
  errorCode: string,
  lastError: string,
  retryable: boolean
): JourneyRunEvaluationResult {
  return {
    status: 'FAILED',
    ...state,
    errorCode,
    lastError: lastError.slice(0, 1900),
    retryable,
  };
}

/**
 * Traverses a DAG journey from `startNodeId`, evaluating Delay, IfElse, SendMessage,
 * Webhook, CreateTask, and ExitGoal nodes with cycle and maxStepsPerRun protection.
 */
export async function evaluateJourneyRun(input: {
  journey: {
    id: string;
    nodes: JourneyNodeInput[];
    edges: JourneyEdgeInput[];
    exitGoals: JourneyExitGoal[];
  };
  enrollment: {
    id: string;
    contactId: string;
    currentNodeId?: string;
    stepsExecuted: number;
    visitedNodeIds: string[];
    context: Record<string, unknown>;
  };
  contact: JourneyEvaluationContact;
  startNodeId?: string;
  maxStepsPerRun?: number;
  now?: Date;
  executors: JourneyStepExecutors;
}): Promise<JourneyRunEvaluationResult> {
  const now = input.now ?? new Date();
  const maxSteps = Math.max(1, Math.min(100, input.maxStepsPerRun ?? DEFAULT_MAX_STEPS_PER_RUN));
  const nodeMap = new Map(input.journey.nodes.map((n) => [n.id, n]));
  const visitedInRun = new Set<string>();
  const visitedNodeIds = [...input.enrollment.visitedNodeIds];
  const context = { ...input.enrollment.context };

  let currentNodeId: string | undefined =
    input.startNodeId ??
    input.enrollment.currentNodeId ??
    input.journey.nodes.find((n) => n.type === 'trigger')?.id ??
    input.journey.nodes[0]?.id;

  let stepsExecuted = input.enrollment.stepsExecuted;
  let stepsInRun = 0;

  while (currentNodeId) {
    const preempted = detectPreemptedExitGoal(input.journey.exitGoals, input.contact, context);
    if (preempted) {
      return {
        status: 'EXITED',
        currentNodeId,
        stepsExecuted,
        stepsInRun,
        visitedNodeIds,
        context,
        exitGoal: preempted.goal,
        exitReason: preempted.reason,
      };
    }

    const baseState = { currentNodeId, stepsExecuted, stepsInRun, visitedNodeIds, context };
    if (stepsInRun >= maxSteps) {
      return failResult(
        baseState,
        'MAX_STEPS_EXCEEDED',
        `Journey run exceeded maxStepsPerRun (${maxSteps})`,
        false
      );
    }
    if (visitedInRun.has(currentNodeId)) {
      return failResult(
        baseState,
        'CYCLE_DETECTED',
        `Runtime cycle detected at node ${currentNodeId}`,
        false
      );
    }

    const node = nodeMap.get(currentNodeId);
    if (!node) {
      return failResult(baseState, 'NODE_NOT_FOUND', `Journey node not found: ${currentNodeId}`, false);
    }

    visitedInRun.add(node.id);
    visitedNodeIds.push(node.id);
    stepsInRun += 1;
    stepsExecuted += 1;
    const stepState = { currentNodeId: node.id, stepsExecuted, stepsInRun, visitedNodeIds, context };

    if (node.type === 'exit_goal') {
      const rawGoal = typeof node.config.goal === 'string' ? node.config.goal : 'converted';
      const exitGoal: JourneyExitGoal = EXIT_GOAL_SET.has(rawGoal)
        ? (rawGoal as JourneyExitGoal)
        : 'converted';
      const exitReason =
        typeof node.config.reason === 'string' && node.config.reason.trim()
          ? node.config.reason.trim()
          : `Reached exit goal: ${exitGoal}`;
      return { ...stepState, status: 'EXITED', exitGoal, exitReason };
    }

    if (node.type === 'delay') {
      const delayMs = parseDelayMs(node.config);
      const nextEdge = resolveNextEdge(node, input.journey.edges);
      if (!nextEdge) {
        return { status: 'COMPLETED', stepsExecuted, stepsInRun, visitedNodeIds, context };
      }
      if (delayMs > 0) {
        return {
          status: 'WAITING',
          currentNodeId: nextEdge.target,
          nextRunAt: new Date(now.getTime() + delayMs),
          stepsExecuted,
          stepsInRun,
          visitedNodeIds,
          context,
        };
      }
      currentNodeId = nextEdge.target;
      continue;
    }

    if (node.type === 'if_else') {
      const matched = evaluateIfElseCondition(node.config, input.contact, context);
      const nextEdge = resolveNextEdge(node, input.journey.edges, matched ? 'true' : 'false');
      if (!nextEdge) {
        return { status: 'COMPLETED', stepsExecuted, stepsInRun, visitedNodeIds, context };
      }
      currentNodeId = nextEdge.target;
      continue;
    }

    if (node.type === 'send_message') {
      const channelParse = DirectChannelSchema.safeParse(node.config.channel);
      if (!channelParse.success) {
        return failResult(
          stepState,
          'INVALID_CHANNEL',
          `Invalid send_message channel: ${String(node.config.channel)}`,
          false
        );
      }
      const channel = channelParse.data;
      const dltTemplateId =
        typeof node.config.dltTemplateId === 'string' ? node.config.dltTemplateId : undefined;
      const decision = await input.executors.checkCompliance({
        contact: input.contact,
        channel,
        dltTemplateId,
        nowUtc: now,
      });

      if (!decision.allowed) {
        if (decision.code === 'QUIET_HOURS_DEFERRED' && decision.deferUntilUtc) {
          return { ...stepState, status: 'WAITING', nextRunAt: decision.deferUntilUtc };
        }
        if (
          decision.code &&
          SUPPRESSION_BLOCK_CODES.has(decision.code) &&
          input.journey.exitGoals.includes('unsubscribed')
        ) {
          return {
            ...stepState,
            status: 'EXITED',
            exitGoal: 'unsubscribed',
            exitReason: decision.reason ?? decision.code,
          };
        }
        return failResult(
          stepState,
          decision.code ?? 'COMPLIANCE_BLOCKED',
          decision.reason ?? 'SendMessage blocked by compliance preflight',
          false
        );
      }

      try {
        const sendResult = await input.executors.sendMessage({
          contact: input.contact,
          channel,
          config: node.config,
          nodeId: node.id,
          idempotencyKey: `journey:${input.enrollment.id}:${node.id}:${stepsExecuted}`,
        });
        if (sendResult.status === 'DEFERRED' && sendResult.deferUntilUtc) {
          return { ...stepState, status: 'WAITING', nextRunAt: sendResult.deferUntilUtc };
        }
        if (sendResult.status === 'FAILED') {
          return failResult(
            stepState,
            sendResult.errorCode ?? 'SEND_MESSAGE_FAILED',
            sendResult.errorMessage ?? 'SendMessage failed',
            sendResult.retryable ?? false
          );
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const statusCode =
          err && typeof err === 'object' && 'statusCode' in err && typeof err.statusCode === 'number'
            ? err.statusCode
            : undefined;
        const retryable =
          statusCode !== undefined
            ? statusCode >= 500
            : err instanceof JourneyEvaluationError
              ? err.retryable
              : true;
        return failResult(stepState, 'SEND_MESSAGE_ERROR', message, retryable);
      }
    } else if (node.type === 'webhook') {
      let validatedUrl: URL;
      try {
        validatedUrl = validatePublicWebhookUrl(node.config.url);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return failResult(stepState, 'SSRF_BLOCKED_URL', message, false);
      }
      const method = node.config.method === 'PUT' ? 'PUT' : 'POST';
      const timeoutMs =
        typeof node.config.timeoutMs === 'number' &&
        Number.isFinite(node.config.timeoutMs) &&
        node.config.timeoutMs > 0
          ? Math.min(15_000, node.config.timeoutMs)
          : 10_000;
      const headers =
        node.config.headers && typeof node.config.headers === 'object'
          ? (node.config.headers as Record<string, string>)
          : undefined;
      const body =
        node.config.body && typeof node.config.body === 'object'
          ? (node.config.body as Record<string, unknown>)
          : {
              journeyId: input.journey.id,
              enrollmentId: input.enrollment.id,
              contactId: input.contact.id,
              nodeId: node.id,
              context,
            };
      try {
        await input.executors.callWebhook({ url: validatedUrl.toString(), method, headers, body, timeoutMs });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return failResult(stepState, 'WEBHOOK_FAILED', message, true);
      }
    } else if (node.type === 'create_task') {
      try {
        await input.executors.createTask({ contactId: input.contact.id, nodeId: node.id, config: node.config });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return failResult(stepState, 'CREATE_TASK_FAILED', message, true);
      }
    }

    currentNodeId = resolveNextEdge(node, input.journey.edges)?.target;
  }

  return { status: 'COMPLETED', stepsExecuted, stepsInRun, visitedNodeIds, context };
}
