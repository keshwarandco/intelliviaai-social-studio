import type { FastifyInstance, FastifyReply } from 'fastify';
import { ZodError } from 'zod';
import { requireWorkspaceAuth } from '../../plugins/auth-guard.js';
import {
  CreateIntegrationSchema,
  IntegrationError,
  IntegrationsService,
  ListIntegrationsQuerySchema,
  type ProviderProbe,
} from './integrations.service.js';

export interface IntegrationRoutesOptions {
  integrationsService: IntegrationsService;
  probeFn?: ProviderProbe;
}

async function handleRouteError(reply: FastifyReply, err: unknown): Promise<void> {
  if (err instanceof IntegrationError) {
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

export function registerIntegrationRoutes(
  app: FastifyInstance,
  options: IntegrationRoutesOptions
): void {
  app.get(
    '/api/v1/integrations',
    { preHandler: [requireWorkspaceAuth(['integrations:read'])] },
    async (request, reply) => {
      try {
        const workspaceId = request.workspaceContext?.workspaceId;
        if (!workspaceId) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const query = ListIntegrationsQuerySchema.parse(request.query ?? {});
        const integrations = await options.integrationsService.listIntegrations(workspaceId, {
          provider: query.provider,
        });
        return await reply.code(200).send({ integrations });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post(
    '/api/v1/integrations',
    { preHandler: [requireWorkspaceAuth(['integrations:manage'])] },
    async (request, reply) => {
      try {
        const workspaceId = request.workspaceContext?.workspaceId;
        const userId = request.workspaceContext?.userId;
        if (!workspaceId) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const input = CreateIntegrationSchema.parse(request.body);
        const integration = await options.integrationsService.createIntegration(
          workspaceId,
          input,
          userId
        );
        return await reply.code(201).send({ integration });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/integrations/:id/health',
    { preHandler: [requireWorkspaceAuth(['integrations:manage'])] },
    async (request, reply) => {
      try {
        const workspaceId = request.workspaceContext?.workspaceId;
        if (!workspaceId) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const health = await options.integrationsService.checkIntegrationHealth(
          workspaceId,
          request.params.id,
          options.probeFn
        );
        return await reply.code(200).send(health);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/integrations/:id',
    { preHandler: [requireWorkspaceAuth(['integrations:manage'])] },
    async (request, reply) => {
      try {
        const workspaceId = request.workspaceContext?.workspaceId;
        if (!workspaceId) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const result = await options.integrationsService.deleteIntegration(
          workspaceId,
          request.params.id
        );
        return await reply.code(200).send(result);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );
}
