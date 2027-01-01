import { z } from 'zod';

export const JOURNEY_TRIGGERS = [
  'contact.created',
  'form.submitted',
  'ad.lead_captured',
  'tag.added',
  'email.opened_or_clicked',
  'whatsapp.replied',
  'purchase.completed',
  'inactivity.days',
] as const;
export type JourneyTrigger = (typeof JOURNEY_TRIGGERS)[number];
export const JourneyTriggerSchema = z.enum(JOURNEY_TRIGGERS);

export const JOURNEY_NODE_TYPES = [
  'trigger',
  'delay',
  'if_else',
  'send_message',
  'webhook',
  'create_task',
  'exit_goal',
] as const;
export type JourneyNodeType = (typeof JOURNEY_NODE_TYPES)[number];
export const JourneyNodeTypeSchema = z.enum(JOURNEY_NODE_TYPES);

export const JOURNEY_STATUSES = ['DRAFT', 'ACTIVE', 'PAUSED', 'ARCHIVED'] as const;
export type JourneyStatus = (typeof JOURNEY_STATUSES)[number];
export const JourneyStatusSchema = z.enum(JOURNEY_STATUSES);

export const JOURNEY_EXIT_GOALS = ['converted', 'unsubscribed', 'replied'] as const;
export type JourneyExitGoal = (typeof JOURNEY_EXIT_GOALS)[number];
export const JourneyExitGoalSchema = z.enum(JOURNEY_EXIT_GOALS);

export const JourneyNodeSchema = z.object({
  id: z.string().trim().min(1).max(80),
  type: JourneyNodeTypeSchema,
  label: z.string().trim().min(1).max(160).optional(),
  config: z.record(z.unknown()).default({}),
  position: z
    .object({
      x: z.number().finite(),
      y: z.number().finite(),
    })
    .optional(),
});
export type JourneyNodeInput = z.infer<typeof JourneyNodeSchema>;

export const JourneyEdgeSchema = z.object({
  id: z.string().trim().min(1).max(80).optional(),
  source: z.string().trim().min(1).max(80),
  target: z.string().trim().min(1).max(80),
  conditionBranch: z.string().trim().min(1).max(40).optional(),
});
export type JourneyEdgeInput = z.infer<typeof JourneyEdgeSchema>;

/**
 * Performs 3-color DFS cycle detection across journey nodes and edges,
 * rejecting both self-loops and multi-node cycles in directed graphs.
 */
export function hasJourneyCycle(
  nodes: ReadonlyArray<{ id: string }>,
  edges: ReadonlyArray<{ source: string; target: string }>
): boolean {
  const adjacency = new Map<string, string[]>();
  const ensureList = (id: string): string[] => {
    let list = adjacency.get(id);
    if (!list) {
      list = [];
      adjacency.set(id, list);
    }
    return list;
  };

  for (const node of nodes) {
    ensureList(node.id);
  }
  for (const edge of edges) {
    if (edge.source === edge.target) {
      return true;
    }
    ensureList(edge.source).push(edge.target);
    ensureList(edge.target);
  }

  // 0 = unvisited, 1 = visiting (on active DFS stack), 2 = visited
  const state = new Map<string, 0 | 1 | 2>();
  const visit = (nodeId: string): boolean => {
    const current = state.get(nodeId) ?? 0;
    if (current === 1) return true;
    if (current === 2) return false;

    state.set(nodeId, 1);
    for (const nextId of adjacency.get(nodeId) ?? []) {
      if (visit(nextId)) {
        return true;
      }
    }
    state.set(nodeId, 2);
    return false;
  };

  for (const nodeId of adjacency.keys()) {
    if ((state.get(nodeId) ?? 0) === 0 && visit(nodeId)) {
      return true;
    }
  }
  return false;
}

export const JourneyCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    description: z.string().trim().max(1000).optional(),
    trigger: JourneyTriggerSchema,
    status: JourneyStatusSchema.default('DRAFT'),
    nodes: z.array(JourneyNodeSchema).min(1).max(100),
    edges: z.array(JourneyEdgeSchema).max(200).default([]),
    exitGoals: z.array(JourneyExitGoalSchema).default(['converted', 'unsubscribed']),
  })
  .superRefine((data, ctx) => {
    const nodeIds = new Set<string>();
    data.nodes.forEach((node, idx) => {
      if (nodeIds.has(node.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate journey node id: ${node.id}`,
          path: ['nodes', idx, 'id'],
        });
      }
      nodeIds.add(node.id);
    });

    data.edges.forEach((edge, idx) => {
      if (!nodeIds.has(edge.source)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Edge source node does not exist: ${edge.source}`,
          path: ['edges', idx, 'source'],
        });
      }
      if (!nodeIds.has(edge.target)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Edge target node does not exist: ${edge.target}`,
          path: ['edges', idx, 'target'],
        });
      }
    });

    if (hasJourneyCycle(data.nodes, data.edges)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Journey graph contains a cycle or self-loop',
        path: ['edges'],
      });
    }
  });
export type JourneyCreateInput = z.infer<typeof JourneyCreateSchema>;
