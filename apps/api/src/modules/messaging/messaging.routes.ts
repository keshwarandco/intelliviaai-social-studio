import type { FastifyInstance, FastifyReply } from 'fastify';
import { ZodError } from 'zod';
import { requireWorkspaceAuth } from '../../plugins/auth-guard.js';
import { MessagingError, MessagingService } from './messaging.service.js';

export interface MessagingRoutesOptions {
  messagingService: MessagingService;
}

async function handleRouteError(reply: FastifyReply, err: unknown): Promise<void> {
  if (err instanceof MessagingError) {
    await reply.code(err.statusCode).send({
      error: err.message,
      ...(err.code ? { code: err.code } : {}),
    });
    return;
  }
  if (err instanceof ZodError) {
    await reply.code(400).send({
      error: 'Validation failed',
      issues: err.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
    return;
  }
  throw err;
}

export function registerMessagingRoutes(
  app: FastifyInstance,
  options: MessagingRoutesOptions
): void {
  app.post(
    '/api/v1/messaging/send',
    { preHandler: [requireWorkspaceAuth(['messaging:send'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }

        const result = await options.messagingService.sendDirectMessage({
          workspaceId: ctx.workspaceId,
          organizationId: ctx.organizationId,
          rawInput: request.body,
        });

        return await reply.code(result.httpStatus).send({
          receipt: result.receipt,
          decision: result.decision,
        });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );
}
