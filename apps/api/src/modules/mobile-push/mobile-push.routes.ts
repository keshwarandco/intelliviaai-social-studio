import type { FastifyInstance, FastifyReply } from 'fastify';
import mongoose from 'mongoose';
import { ZodError } from 'zod';
import { requireWorkspaceAuth } from '../../plugins/auth-guard.js';
import { MobilePushError, MobilePushService } from './mobile-push.service.js';

export interface MobilePushRoutesOptions {
  mobilePushService: MobilePushService;
}

async function handleRouteError(reply: FastifyReply, err: unknown): Promise<void> {
  if (err instanceof MobilePushError) {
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
    await reply.code(400).send({ error: err.message, code: 'VALIDATION_ERROR' });
    return;
  }
  if (err instanceof SyntaxError) {
    await reply.code(400).send({ error: 'Invalid JSON payload' });
    return;
  }
  throw err;
}

export function registerMobilePushRoutes(
  app: FastifyInstance,
  options: MobilePushRoutesOptions
): void {
  app.post(
    '/api/v1/mobile/devices/register',
    { preHandler: [requireWorkspaceAuth(['workspace:read'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const result = await options.mobilePushService.registerDevice(
          {
            workspaceId: ctx.workspaceId,
            organizationId: ctx.organizationId,
            userId: ctx.userId,
            role: ctx.role,
          },
          request.body
        );
        return await reply.code(result.created ? 201 : 200).send(result);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/mobile/devices/:id',
    { preHandler: [requireWorkspaceAuth(['workspace:read'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const device = await options.mobilePushService.revokeDevice(
          {
            workspaceId: ctx.workspaceId,
            userId: ctx.userId,
            role: ctx.role,
          },
          request.params.id
        );
        return await reply.code(200).send({ device });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.get(
    '/api/v1/mobile/home-command',
    { preHandler: [requireWorkspaceAuth(['workspace:read'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const summary = await options.mobilePushService.getMobileHomeCommand(ctx.workspaceId);
        return await reply.code(200).send(summary);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post(
    '/api/v1/mobile/alerts/dispatch',
    { preHandler: [requireWorkspaceAuth(['workspace:manage'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const summary = await options.mobilePushService.dispatchWorkspaceAlert(
          ctx.workspaceId,
          request.body
        );
        return await reply.code(200).send(summary);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );
}
