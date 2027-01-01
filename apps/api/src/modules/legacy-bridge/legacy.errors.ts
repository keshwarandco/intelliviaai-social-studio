import type { EnqueueOutboxEventInput } from '../../models/outbox-event.model.js';
import { generateLegacyId } from './legacy.helpers.js';
import type { LegacyRecord, LegacyStore } from './legacy.store.js';

export interface FlagshipWorkspaceRef {
  organizationId: string;
  workspaceId: string;
  ownerUserId?: string;
}

export type LegacyChatResponder = (input: {
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  sessionId?: string;
  workspaceId: string;
}) => Promise<{ reply: string; model?: string; usage?: Record<string, unknown> }>;

export interface LegacyOpsContext {
  store: LegacyStore;
  resolveFlagshipWorkspace: () => Promise<FlagshipWorkspaceRef>;
  enqueueOutbox: (input: EnqueueOutboxEventInput) => Promise<unknown>;
  chatResponder?: LegacyChatResponder;
  bullMqStatsProvider?: () => Promise<{ waiting?: number; active?: number; failed?: number }>;
  now: () => Date;
}

export class LegacyBridgeError extends Error {
  public readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'LegacyBridgeError';
    this.statusCode = statusCode;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export async function recordLegacyEventAndOutbox(
  ctx: LegacyOpsContext,
  params: {
    ws: FlagshipWorkspaceRef;
    eventType: string;
    aggregateType: string;
    aggregateId: string;
    payload: Record<string, unknown>;
    idempotencyKey?: string;
    enqueueOutbox?: boolean;
  }
): Promise<LegacyRecord> {
  const current = ctx.now();
  const event = await ctx.store.insert(
    params.ws.workspaceId,
    'events',
    {
      id: generateLegacyId('EVT', current),
      type: params.eventType,
      entityType: params.aggregateType,
      entityId: params.aggregateId,
      payload: params.payload,
      timestamp: current.toISOString(),
      createdAt: current.toISOString(),
    },
    params.ws.organizationId
  );

  if (params.enqueueOutbox !== false) {
    await ctx.enqueueOutbox({
      workspaceId: params.ws.workspaceId,
      organizationId: params.ws.organizationId,
      eventType: params.eventType,
      aggregateType: params.aggregateType,
      aggregateId: params.aggregateId,
      idempotencyKey: params.idempotencyKey,
      payload: params.payload,
    });
  }

  return event;
}
