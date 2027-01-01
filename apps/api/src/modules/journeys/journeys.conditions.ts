import {
  httpsPublicUrlSchema,
  isPublicHostname,
  type DirectChannel,
  type JourneyEdgeInput,
  type JourneyExitGoal,
  type JourneyNodeInput,
  type TargetCountry,
} from '@intellivia/shared';
import type { ComplianceDecision } from '../compliance/preflight.service.js';

export const DEFAULT_MAX_STEPS_PER_RUN = 20;

export class JourneyEvaluationError extends Error {
  public readonly code: string;
  public readonly retryable: boolean;

  constructor(message: string, code: string, retryable = false) {
    super(message);
    this.name = 'JourneyEvaluationError';
    this.code = code;
    this.retryable = retryable;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface JourneyEvaluationContact {
  id: string;
  country: TargetCountry;
  timezone?: string;
  email?: string;
  phone?: string;
  tags?: string[];
  score?: number;
  replyIntent?: string;
  smsOptIn?: boolean;
  emailOptIn?: boolean;
  whatsappOptIn?: boolean;
  rcsOptIn?: boolean;
  webPushOptIn?: boolean;
  suppressedChannels?: readonly DirectChannel[];
  caslConsentType?: 'express' | 'implied';
  caslConsentedAt?: Date;
  isErased?: boolean;
}

export interface JourneyStepExecutors {
  checkCompliance: (input: {
    contact: JourneyEvaluationContact;
    channel: DirectChannel;
    dltTemplateId?: string;
    nowUtc: Date;
  }) => Promise<ComplianceDecision> | ComplianceDecision;
  sendMessage: (input: {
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
    contactId: string;
    nodeId: string;
    config: Record<string, unknown>;
  }) => Promise<void>;
}

export interface JourneyRunEvaluationResult {
  status: 'WAITING' | 'COMPLETED' | 'EXITED' | 'FAILED';
  currentNodeId?: string;
  nextRunAt?: Date;
  stepsExecuted: number;
  stepsInRun: number;
  visitedNodeIds: string[];
  context: Record<string, unknown>;
  exitGoal?: JourneyExitGoal;
  exitReason?: string;
  lastError?: string;
  errorCode?: string;
  retryable?: boolean;
}

/**
 * Validates outbound journey webhook URLs strictly using public HTTPS + DNS hostname checks
 * to block SSRF access to localhost, private networks, and cloud metadata IPs.
 */
export function validatePublicWebhookUrl(rawUrl: unknown): URL {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    throw new JourneyEvaluationError('Webhook URL is required', 'SSRF_BLOCKED_URL', false);
  }
  const parsedSchema = httpsPublicUrlSchema.safeParse(rawUrl);
  if (!parsedSchema.success) {
    throw new JourneyEvaluationError(
      'Webhook URL rejected by SSRF guard: must be a public https URL',
      'SSRF_BLOCKED_URL',
      false
    );
  }
  const parsed = new URL(parsedSchema.data);
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    !isPublicHostname(parsed.hostname)
  ) {
    throw new JourneyEvaluationError(
      'Webhook URL rejected by SSRF guard: invalid or non-public host',
      'SSRF_BLOCKED_URL',
      false
    );
  }
  return parsed;
}

export function parseDelayMs(config: Record<string, unknown>): number {
  const num = (key: string): number => {
    const v = Number(config[key]);
    return Number.isFinite(v) && v > 0 ? v : 0;
  };
  const explicitMs = num('delayMs');
  if (explicitMs > 0) return explicitMs;
  const totalSeconds =
    num('delaySeconds') +
    num('delayMinutes') * 60 +
    num('delayHours') * 3600 +
    num('delayDays') * 86400;
  return Math.round(totalSeconds * 1000);
}

function compareScore(actual: number, operator: string, target: number): boolean {
  switch (operator) {
    case 'gt':
      return actual > target;
    case 'lt':
      return actual < target;
    case 'lte':
      return actual <= target;
    case 'eq':
      return actual === target;
    case 'neq':
      return actual !== target;
    case 'gte':
    default:
      return actual >= target;
  }
}

/**
 * Evaluates an `if_else` node condition against contact & enrollment context
 * supporting `country`, `tag`, `score`, and `replyIntent`.
 */
export function evaluateIfElseCondition(
  config: Record<string, unknown>,
  contact: JourneyEvaluationContact,
  context: Record<string, unknown>
): boolean {
  let field =
    typeof config.field === 'string'
      ? config.field
      : typeof config.attribute === 'string'
        ? config.attribute
        : '';
  let value: unknown = config.value;
  const operator = typeof config.operator === 'string' ? config.operator.toLowerCase() : '';

  if (!field) {
    if (config.country !== undefined) {
      field = 'country';
      value = config.country;
    } else if (config.tag !== undefined) {
      field = 'tag';
      value = config.tag;
    } else if (config.minScore !== undefined || config.score !== undefined) {
      field = 'score';
      value = config.minScore ?? config.score;
    } else if (config.replyIntent !== undefined) {
      field = 'replyIntent';
      value = config.replyIntent;
    }
  }

  switch (field) {
    case 'country': {
      const actual = contact.country.toUpperCase();
      if (Array.isArray(value)) {
        const list = value.map((item) => String(item).trim().toUpperCase());
        return operator === 'neq' ? !list.includes(actual) : list.includes(actual);
      }
      const expected = String(value ?? '').trim().toUpperCase();
      return operator === 'neq' ? actual !== expected : actual === expected;
    }
    case 'tag':
    case 'tags': {
      const rawTags = Array.isArray(context.tags) ? context.tags : contact.tags ?? [];
      const tagSet = new Set(rawTags.map((t) => String(t).trim().toLowerCase()));
      const expectedList = Array.isArray(value)
        ? value.map((t) => String(t).trim().toLowerCase())
        : [String(value ?? '').trim().toLowerCase()];
      const hasMatch = expectedList.some((tag) => tag.length > 0 && tagSet.has(tag));
      return operator === 'neq' ? !hasMatch : hasMatch;
    }
    case 'score': {
      const rawActual = context.score ?? contact.score ?? 0;
      const actual = Number(rawActual);
      const target = Number(value ?? 0);
      if (!Number.isFinite(actual) || !Number.isFinite(target)) return false;
      return compareScore(actual, operator || 'gte', target);
    }
    case 'replyIntent': {
      const rawIntent = context.replyIntent ?? contact.replyIntent ?? '';
      const actual = String(rawIntent).trim().toLowerCase();
      if (!actual) return false;
      if (Array.isArray(value)) {
        const list = value.map((v) => String(v).trim().toLowerCase());
        return operator === 'neq' ? !list.includes(actual) : list.includes(actual);
      }
      const expected = String(value ?? '').trim().toLowerCase();
      return operator === 'neq' ? actual !== expected : actual === expected;
    }
    default:
      return false;
  }
}

function isFalseBranchLabel(label?: string): boolean {
  if (!label) return false;
  const norm = label.trim().toLowerCase();
  return norm === 'false' || norm === 'no' || norm === 'else';
}

function isTrueBranchLabel(label?: string): boolean {
  if (!label) return false;
  const norm = label.trim().toLowerCase();
  return norm === 'true' || norm === 'yes' || norm === 'match';
}

export function resolveNextEdge(
  node: JourneyNodeInput,
  edges: ReadonlyArray<JourneyEdgeInput>,
  branch?: 'true' | 'false'
): JourneyEdgeInput | undefined {
  const outgoing = edges.filter((e) => e.source === node.id);
  if (outgoing.length === 0) return undefined;
  if (node.type !== 'if_else') return outgoing[0];
  if (branch === 'false') {
    return outgoing.find((e) => isFalseBranchLabel(e.conditionBranch));
  }
  return (
    outgoing.find((e) => isTrueBranchLabel(e.conditionBranch)) ??
    outgoing.find((e) => !isFalseBranchLabel(e.conditionBranch))
  );
}
