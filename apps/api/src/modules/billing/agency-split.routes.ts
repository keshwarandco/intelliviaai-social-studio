import type { FastifyInstance, FastifyReply } from 'fastify';
import { ZodError } from 'zod';
import { requireWorkspaceAuth } from '../../plugins/auth-guard.js';
import { AgencySplitError, AgencySplitService } from './agency-split.service.js';
import { BillingError } from './gst-invoice.js';

export interface AgencySplitRoutesOptions {
  agencySplitService: AgencySplitService;
}

async function handleRouteError(reply: FastifyReply, err: unknown): Promise<void> {
  if (err instanceof AgencySplitError || err instanceof BillingError) {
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

export function registerAgencySplitRoutes(
  app: FastifyInstance,
  options: AgencySplitRoutesOptions
): void {
  app.post(
    '/api/v1/billing/agency-accounts',
    { preHandler: [requireWorkspaceAuth(['billing:manage'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const account = await options.agencySplitService.createConnectedAccount(
          { workspaceId: ctx.workspaceId, organizationId: ctx.organizationId },
          request.body
        );
        return await reply.code(201).send({ account });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.get(
    '/api/v1/billing/agency-accounts',
    { preHandler: [requireWorkspaceAuth(['billing:read'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const accounts = await options.agencySplitService.listConnectedAccounts(ctx.workspaceId);
        return await reply.code(200).send({ accounts });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post(
    '/api/v1/billing/agency-split-checkout',
    { preHandler: [requireWorkspaceAuth(['billing:manage'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const checkout = await options.agencySplitService.createSplitCheckout(
          ctx.workspaceId,
          request.body
        );
        return await reply.code(200).send({ checkout });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );
}
