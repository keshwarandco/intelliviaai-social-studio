import type { FastifyInstance, FastifyReply } from 'fastify';
import mongoose from 'mongoose';
import { ZodError } from 'zod';
import { requireWorkspaceAuth } from '../../plugins/auth-guard.js';
import { ConversionsError } from '../conversions/conversions.store.js';
import { DomainProviderError } from './domains.providers.js';
import { FunnelsError, FunnelsService } from './funnels.service.js';

export interface FunnelsRoutesOptions {
  funnelsService: FunnelsService;
}

async function handleRouteError(reply: FastifyReply, err: unknown): Promise<void> {
  if (
    err instanceof FunnelsError ||
    err instanceof DomainProviderError ||
    err instanceof ConversionsError
  ) {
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

export function registerFunnelsRoutes(
  app: FastifyInstance,
  options: FunnelsRoutesOptions
): void {
  // Authenticated Funnel, Short-Link & Custom Domain Management
  app.post(
    '/api/v1/funnels',
    { preHandler: [requireWorkspaceAuth(['funnels:manage'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const funnel = await options.funnelsService.createFunnel({
          workspaceId: ctx.workspaceId,
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          rawInput: request.body,
        });
        return await reply.code(201).send({ funnel });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.get(
    '/api/v1/funnels',
    { preHandler: [requireWorkspaceAuth(['funnels:read'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const funnels = await options.funnelsService.listFunnels(ctx.workspaceId, request.query);
        return await reply.code(200).send({ funnels });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/funnels/:id/book',
    { preHandler: [requireWorkspaceAuth(['funnels:manage'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const result = await options.funnelsService.bookFunnelAppointment({
          workspaceId: ctx.workspaceId,
          organizationId: ctx.organizationId,
          funnelId: request.params.id,
          rawInput: request.body,
        });
        return await reply.code(201).send(result);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post(
    '/api/v1/short-links',
    { preHandler: [requireWorkspaceAuth(['funnels:manage'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const shortLink = await options.funnelsService.createShortLink({
          workspaceId: ctx.workspaceId,
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          rawInput: request.body,
        });
        return await reply.code(201).send({ shortLink });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.get(
    '/api/v1/short-links',
    { preHandler: [requireWorkspaceAuth(['funnels:read'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const shortLinks = await options.funnelsService.listShortLinks(
          ctx.workspaceId,
          request.query
        );
        return await reply.code(200).send({ shortLinks });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post(
    '/api/v1/domains',
    { preHandler: [requireWorkspaceAuth(['funnels:manage'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const domain = await options.funnelsService.createCustomDomain({
          workspaceId: ctx.workspaceId,
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          rawInput: request.body,
        });
        return await reply.code(201).send({ domain });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.get(
    '/api/v1/domains',
    { preHandler: [requireWorkspaceAuth(['funnels:read'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const domains = await options.funnelsService.listCustomDomains(ctx.workspaceId);
        return await reply.code(200).send({ domains });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/domains/:id/verify',
    { preHandler: [requireWorkspaceAuth(['funnels:manage'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const domain = await options.funnelsService.verifyCustomDomain(
          ctx.workspaceId,
          request.params.id
        );
        return await reply.code(200).send({ domain });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  // Public Funnel, Short-Link Redirect & Verified Custom CNAME Resolution Routes
  app.get<{ Params: { slug: string } }>(
    '/api/v1/public/funnels/:slug',
    async (request, reply) => {
      try {
        const funnel = await options.funnelsService.getPublicFunnelBySlug(request.params.slug);
        return await reply.code(200).send({ funnel });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post<{ Params: { slug: string } }>(
    '/api/v1/public/funnels/:slug/submit',
    async (request, reply) => {
      try {
        const userAgentHeader = request.headers['user-agent'];
        const result = await options.funnelsService.submitPublicFunnel({
          slug: request.params.slug,
          rawInput: request.body,
          remoteIp: request.ip,
          userAgent: typeof userAgentHeader === 'string' ? userAgentHeader : undefined,
        });
        return await reply.code(201).send(result);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.get<{ Params: { code: string }; Querystring: { redirect?: string } }>(
    '/api/v1/public/r/:code',
    async (request, reply) => {
      try {
        const resolved = await options.funnelsService.resolveShortLinkRedirect(request.params.code);
        if (request.query?.redirect === 'true' || request.query?.redirect === '1') {
          return await reply.redirect(resolved.redirectUrl, 302);
        }
        return await reply.code(200).send(resolved);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.get('/api/v1/public/domain-resolve', async (request, reply) => {
    try {
      const resolved = await options.funnelsService.resolvePublicDomain(request.query);
      return await reply.code(200).send(resolved);
    } catch (err) {
      return handleRouteError(reply, err);
    }
  });
}
