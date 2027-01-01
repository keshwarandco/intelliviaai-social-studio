import type { FastifyInstance, FastifyReply } from 'fastify';
import { ZodError } from 'zod';
import { requireWorkspaceAuth } from '../../plugins/auth-guard.js';
import { ComplianceError, DsarService } from './dsar.service.js';

export interface ComplianceRoutesOptions {
  dsarService: DsarService;
}

async function handleRouteError(reply: FastifyReply, err: unknown): Promise<void> {
  if (err instanceof ComplianceError) {
    await reply.code(err.statusCode).send({ error: err.message });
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

export function registerComplianceRoutes(
  app: FastifyInstance,
  options: ComplianceRoutesOptions
): void {
  app.post(
    '/api/v1/contacts/import',
    { preHandler: [requireWorkspaceAuth(['compliance:manage'])] },
    async (request, reply) => {
      try {
        const workspaceId = request.workspaceContext?.workspaceId;
        if (!workspaceId) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const result = await options.dsarService.importContacts(workspaceId, request.body);
        return await reply.code(200).send(result);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/contacts/:id/consent',
    { preHandler: [requireWorkspaceAuth(['compliance:manage'])] },
    async (request, reply) => {
      try {
        const workspaceId = request.workspaceContext?.workspaceId;
        const userId = request.workspaceContext?.userId;
        if (!workspaceId) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const result = await options.dsarService.recordConsent(
          workspaceId,
          request.params.id,
          request.body,
          userId
        );
        return await reply.code(201).send(result);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post(
    '/api/v1/compliance/dsar/export',
    { preHandler: [requireWorkspaceAuth(['compliance:manage'])] },
    async (request, reply) => {
      try {
        const workspaceId = request.workspaceContext?.workspaceId;
        const userId = request.workspaceContext?.userId;
        if (!workspaceId) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const result = await options.dsarService.exportDsar(workspaceId, request.body, userId);
        return await reply.code(200).send(result);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post(
    '/api/v1/compliance/dsar/erase',
    { preHandler: [requireWorkspaceAuth(['compliance:manage'])] },
    async (request, reply) => {
      try {
        const workspaceId = request.workspaceContext?.workspaceId;
        const userId = request.workspaceContext?.userId;
        if (!workspaceId) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const result = await options.dsarService.eraseDsar(workspaceId, request.body, userId);
        return await reply.code(200).send(result);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );
}
