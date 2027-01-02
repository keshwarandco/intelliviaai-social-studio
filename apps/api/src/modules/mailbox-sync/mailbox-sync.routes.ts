import type { FastifyInstance, FastifyReply } from 'fastify';
import { ZodError } from 'zod';
import { requireWorkspaceAuth } from '../../plugins/auth-guard.js';
import { RegionConnectionRouter, ResidencyError } from '../residency/region-router.js';
import { MailboxSyncError, MailboxSyncService } from './mailbox-sync.service.js';

export interface MailboxAndResidencyRoutesOptions {
  mailboxSyncService?: MailboxSyncService;
  regionRouter?: RegionConnectionRouter;
}

async function handleRouteError(reply: FastifyReply, err: unknown): Promise<void> {
  if (err instanceof MailboxSyncError || err instanceof ResidencyError) {
    await reply.code(err.statusCode).send({ error: err.message, code: err.code });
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
  if (err instanceof SyntaxError) {
    await reply.code(400).send({ error: 'Invalid JSON payload' });
    return;
  }
  throw err;
}

export function registerMailboxAndResidencyRoutes(
  app: FastifyInstance,
  options: MailboxAndResidencyRoutesOptions
): void {
  if (options.mailboxSyncService) {
    const mailboxService = options.mailboxSyncService;
    app.post(
      '/api/v1/inbox/mailboxes/connect',
      { preHandler: [requireWorkspaceAuth(['integrations:manage'])] },
      async (request, reply) => {
        try {
          const ctx = request.workspaceContext;
          if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
          const mailbox = await mailboxService.connectMailbox(
            {
              workspaceId: ctx.workspaceId,
              organizationId: ctx.organizationId,
              userId: ctx.userId,
            },
            request.body
          );
          return await reply.code(201).send({ mailbox });
        } catch (err) {
          return handleRouteError(reply, err);
        }
      }
    );

    app.get(
      '/api/v1/inbox/mailboxes',
      { preHandler: [requireWorkspaceAuth(['inbox:read'])] },
      async (request, reply) => {
        try {
          const ctx = request.workspaceContext;
          if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
          const mailboxes = await mailboxService.listMailboxes(ctx.workspaceId);
          return await reply.code(200).send({ mailboxes });
        } catch (err) {
          return handleRouteError(reply, err);
        }
      }
    );

    app.post<{ Params: { id: string } }>(
      '/api/v1/inbox/mailboxes/:id/sync',
      { preHandler: [requireWorkspaceAuth(['inbox:reply'])] },
      async (request, reply) => {
        try {
          const ctx = request.workspaceContext;
          if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
          const queued = await mailboxService.triggerSync(
            { workspaceId: ctx.workspaceId, organizationId: ctx.organizationId },
            request.params.id,
            request.body
          );
          return await reply.code(202).send(queued);
        } catch (err) {
          return handleRouteError(reply, err);
        }
      }
    );

    app.post<{ Params: { id: string } }>(
      '/api/v1/inbox/mailboxes/:id/send',
      { preHandler: [requireWorkspaceAuth(['inbox:reply'])] },
      async (request, reply) => {
        try {
          const ctx = request.workspaceContext;
          if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
          const sent = await mailboxService.sendMailboxReply(
            ctx.workspaceId,
            request.params.id,
            request.body
          );
          return await reply.code(200).send(sent);
        } catch (err) {
          return handleRouteError(reply, err);
        }
      }
    );
  }

  if (options.regionRouter) {
    const router = options.regionRouter;
    app.get(
      '/api/v1/workspace/residency',
      { preHandler: [requireWorkspaceAuth(['workspace:read'])] },
      async (request, reply) => {
        try {
          const ctx = request.workspaceContext;
          if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
          const residency = router.describeWorkspaceResidency(ctx.dataRegion);
          return await reply.code(200).send(residency);
        } catch (err) {
          return handleRouteError(reply, err);
        }
      }
    );
  }
}
