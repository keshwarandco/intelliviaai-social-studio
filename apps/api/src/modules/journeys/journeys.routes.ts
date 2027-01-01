import type { FastifyInstance, FastifyReply } from 'fastify';
import mongoose from 'mongoose';
import { ZodError } from 'zod';
import { requireWorkspaceAuth } from '../../plugins/auth-guard.js';
import { JourneysError, JourneysService } from './journeys.service.js';

export interface JourneysRoutesOptions {
  journeysService: JourneysService;
}

async function handleRouteError(reply: FastifyReply, err: unknown): Promise<void> {
  if (err instanceof JourneysError) {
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

export function registerJourneysRoutes(
  app: FastifyInstance,
  options: JourneysRoutesOptions
): void {
  app.post(
    '/api/v1/journeys',
    { preHandler: [requireWorkspaceAuth(['journeys:manage'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const journey = await options.journeysService.createJourney({
          workspaceId: ctx.workspaceId,
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          rawInput: request.body,
        });
        return await reply.code(201).send({ journey });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.get(
    '/api/v1/journeys',
    { preHandler: [requireWorkspaceAuth(['journeys:read'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const journeys = await options.journeysService.listJourneys(
          ctx.workspaceId,
          request.query
        );
        return await reply.code(200).send({ journeys });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.patch<{ Params: { id: string } }>(
    '/api/v1/journeys/:id/status',
    { preHandler: [requireWorkspaceAuth(['journeys:manage'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const journey = await options.journeysService.updateStatus(
          ctx.workspaceId,
          request.params.id,
          request.body
        );
        return await reply.code(200).send({ journey });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post(
    '/api/v1/journeys/trigger',
    { preHandler: [requireWorkspaceAuth(['journeys:manage'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const result = await options.journeysService.triggerJourney({
          workspaceId: ctx.workspaceId,
          organizationId: ctx.organizationId,
          rawInput: request.body,
        });
        return await reply.code(202).send(result);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/journeys/:id/enrollments',
    { preHandler: [requireWorkspaceAuth(['journeys:read'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const enrollments = await options.journeysService.listEnrollments(
          ctx.workspaceId,
          request.params.id,
          request.query
        );
        return await reply.code(200).send({ enrollments });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );
}
