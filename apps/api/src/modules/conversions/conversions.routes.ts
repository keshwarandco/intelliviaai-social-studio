import type { FastifyInstance, FastifyReply } from 'fastify';
import mongoose from 'mongoose';
import { ZodError, z } from 'zod';
import { requireWorkspaceAuth } from '../../plugins/auth-guard.js';
import { ConversionsError, ConversionsService } from './conversions.service.js';

export interface ConversionRoutesOptions {
  conversionsService: ConversionsService;
}

const ListConversionsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

async function handleRouteError(reply: FastifyReply, err: unknown): Promise<void> {
  if (err instanceof ConversionsError) {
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
  if (
    err instanceof mongoose.Error.ValidationError ||
    err instanceof mongoose.Error.CastError
  ) {
    await reply.code(400).send({
      error: err.message,
      code: 'VALIDATION_ERROR',
    });
    return;
  }
  throw err;
}

export function registerConversionRoutes(
  app: FastifyInstance,
  options: ConversionRoutesOptions
): void {
  app.get(
    '/api/v1/conversions',
    { preHandler: [requireWorkspaceAuth(['ads:read'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const query = ListConversionsQuerySchema.parse(request.query ?? {});
        const conversions = await options.conversionsService.listConversions(
          ctx.workspaceId,
          query.limit
        );
        return await reply.code(200).send({ conversions });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post(
    '/api/v1/conversions',
    { preHandler: [requireWorkspaceAuth(['ads:manage'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const result = await options.conversionsService.recordAndQueueConversion(
          ctx,
          request.body
        );
        return await reply.code(result.deduped ? 200 : 201).send(result);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );
}
