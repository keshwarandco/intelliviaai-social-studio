import type { FastifyInstance, FastifyReply } from 'fastify';
import { ZodError } from 'zod';
import { requireWorkspaceAuth } from '../../plugins/auth-guard.js';
import { AiStudioError } from '../ai-studio/claim-guard.js';
import { CreditLedgerError, InsufficientCreditsError } from '../billing/credit-ledger.service.js';
import { CatalogError } from '../catalog/brand-kit.service.js';
import { IntegrationError } from '../integrations/integrations.service.js';
import { MessagingError } from '../messaging/messaging.store.js';
import { InboxError, InboxService } from './inbox.service.js';

const WEBHOOK_BODY_LIMIT_BYTES = 1_048_576;

export interface InboxRoutesOptions {
  inboxService: InboxService;
}

async function handleRouteError(reply: FastifyReply, err: unknown): Promise<void> {
  if (err instanceof InsufficientCreditsError) {
    await reply.code(402).send({ error: err.message, code: err.code });
    return;
  }
  if (err instanceof InboxError || err instanceof MessagingError || err instanceof CreditLedgerError) {
    await reply.code(err.statusCode).send({
      error: err.message,
      ...(err.code ? { code: err.code } : {}),
    });
    return;
  }
  if (err instanceof AiStudioError || err instanceof CatalogError || err instanceof IntegrationError) {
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
  if (err instanceof SyntaxError) {
    await reply.code(400).send({ error: 'Invalid JSON payload' });
    return;
  }
  throw err;
}

function normalizeHeaders(raw: Record<string, string | string[] | undefined>): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string') out[k.toLowerCase()] = v;
    else if (Array.isArray(v) && v.length > 0) out[k.toLowerCase()] = v[0];
  }
  return out;
}

export function registerInboxRoutes(app: FastifyInstance, options: InboxRoutesOptions): void {
  app.addHook('onClose', async () => {
    options.inboxService.sseHub.closeAll();
  });

  app.get(
    '/api/v1/inbox/threads',
    { preHandler: [requireWorkspaceAuth(['inbox:read'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const threads = await options.inboxService.listThreads(ctx.workspaceId, request.query);
        return await reply.code(200).send({ threads });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/inbox/threads/:id',
    { preHandler: [requireWorkspaceAuth(['inbox:read'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const thread = await options.inboxService.getThread(ctx.workspaceId, request.params.id);
        return await reply.code(200).send({ thread });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.patch<{ Params: { id: string } }>(
    '/api/v1/inbox/threads/:id/status',
    { preHandler: [requireWorkspaceAuth(['inbox:reply'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const thread = await options.inboxService.updateThreadStatus(
          ctx.workspaceId,
          request.params.id,
          request.body
        );
        return await reply.code(200).send({ thread });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/inbox/threads/:id/reply',
    { preHandler: [requireWorkspaceAuth(['inbox:reply'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const result = await options.inboxService.replyToThread({
          workspaceId: ctx.workspaceId,
          organizationId: ctx.organizationId,
          threadId: request.params.id,
          actorUserId: ctx.userId,
          rawInput: request.body,
        });
        return await reply.code(200).send(result);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/inbox/threads/:id/notes',
    { preHandler: [requireWorkspaceAuth(['inbox:reply'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const result = await options.inboxService.addInternalNote({
          workspaceId: ctx.workspaceId,
          threadId: request.params.id,
          actorUserId: ctx.userId,
          rawInput: request.body,
        });
        return await reply.code(201).send(result);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/inbox/threads/:id/ai-draft',
    { preHandler: [requireWorkspaceAuth(['inbox:reply'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const result = await options.inboxService.generateAiDraft({
          workspaceId: ctx.workspaceId,
          organizationId: ctx.organizationId,
          threadId: request.params.id,
          rawInput: request.body,
        });
        return await reply.code(200).send(result);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.get(
    '/api/v1/inbox/stream',
    { preHandler: [requireWorkspaceAuth(['inbox:read'])] },
    async (request, reply) => {
      const ctx = request.workspaceContext;
      if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
      const { accepted } = options.inboxService.sseHub.subscribeHttp(ctx.workspaceId, request, reply);
      if (!accepted) {
        return await reply.code(429).send({ error: 'Too many active inbox stream connections' });
      }
      return reply;
    }
  );

  app.register(async (webhookScope) => {
    webhookScope.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
      done(null, body);
    });

    webhookScope.post(
      '/api/v1/inbox/webhooks/inbound-email',
      { bodyLimit: WEBHOOK_BODY_LIMIT_BYTES },
      async (request, reply) => {
        try {
          const rawBody = typeof request.body === 'string' ? request.body : '';
          const result = await options.inboxService.handleInboundEmailWebhook({
            rawBody,
            headers: normalizeHeaders(request.headers),
          });
          return await reply.code(200).send(result);
        } catch (err) {
          return handleRouteError(reply, err);
        }
      }
    );

    webhookScope.post(
      '/api/v1/inbox/webhooks/social',
      { bodyLimit: WEBHOOK_BODY_LIMIT_BYTES },
      async (request, reply) => {
        try {
          const rawBody = typeof request.body === 'string' ? request.body : '';
          const sigHeader = request.headers['x-hub-signature-256'];
          const result = await options.inboxService.handleSocialWebhook({
            rawBody,
            signatureHeader: typeof sigHeader === 'string' ? sigHeader : undefined,
          });
          return await reply.code(200).send(result);
        } catch (err) {
          return handleRouteError(reply, err);
        }
      }
    );
  });
}
