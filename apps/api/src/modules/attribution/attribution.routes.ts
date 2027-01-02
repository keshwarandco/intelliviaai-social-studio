import type { FastifyInstance, FastifyReply } from 'fastify';
import mongoose from 'mongoose';
import { ZodError } from 'zod';
import { roleHasPermission } from '@intellivia/shared';
import { requireWorkspaceAuth } from '../../plugins/auth-guard.js';
import { AttributionError, AttributionService } from './attribution.service.js';

export interface AttributionRoutesOptions {
  attributionService: AttributionService;
}

async function handleRouteError(reply: FastifyReply, err: unknown): Promise<void> {
  if (err instanceof AttributionError) {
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
  if (err instanceof SyntaxError) {
    await reply.code(400).send({ error: 'Invalid JSON payload' });
    return;
  }
  throw err;
}

export function registerAttributionRoutes(
  app: FastifyInstance,
  options: AttributionRoutesOptions
): void {
  app.post(
    '/api/v1/attribution/touchpoints',
    { preHandler: [requireWorkspaceAuth()] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const canWrite =
          roleHasPermission(ctx.role, 'funnels:manage') ||
          roleHasPermission(ctx.role, 'ads:manage');
        if (!canWrite) {
          return await reply.code(403).send({ error: 'Forbidden: insufficient workspace permissions' });
        }
        const result = await options.attributionService.createTouchpointFromRequest(
          ctx,
          request.body
        );
        return await reply.code(result.deduped ? 200 : 201).send(result);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.get(
    '/api/v1/attribution/summary',
    { preHandler: [requireWorkspaceAuth(['analytics:read'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const summary = await options.attributionService.getSummary(
          ctx.workspaceId,
          request.query
        );
        return await reply.code(200).send(summary);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );
}
