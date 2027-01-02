import type { FastifyInstance, FastifyReply } from 'fastify';
import mongoose from 'mongoose';
import { ZodError } from 'zod';
import { requireWorkspaceAuth } from '../../plugins/auth-guard.js';
import { AiStudioError } from '../ai-studio/claim-guard.js';
import { SeoError, SeoPublisherError, SeoService } from './seo.service.js';

export interface SeoRoutesOptions {
  seoService: SeoService;
}

async function handleRouteError(reply: FastifyReply, err: unknown): Promise<void> {
  if (err instanceof SeoError || err instanceof SeoPublisherError || err instanceof AiStudioError) {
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

export function registerSeoRoutes(app: FastifyInstance, options: SeoRoutesOptions): void {
  app.post(
    '/api/v1/seo/articles',
    { preHandler: [requireWorkspaceAuth(['seo:manage'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const article = await options.seoService.createArticle({
          workspaceId: ctx.workspaceId,
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          rawInput: request.body,
        });
        return await reply.code(201).send({ article });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.get(
    '/api/v1/seo/articles',
    { preHandler: [requireWorkspaceAuth(['seo:read'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const articles = await options.seoService.listArticles(ctx.workspaceId, request.query);
        return await reply.code(200).send({ articles });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post(
    '/api/v1/seo/gbp-reviews/sync',
    { preHandler: [requireWorkspaceAuth(['seo:manage'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const result = await options.seoService.syncGbpReviews({
          workspaceId: ctx.workspaceId,
          organizationId: ctx.organizationId,
        });
        return await reply.code(200).send(result);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.get(
    '/api/v1/seo/gbp-reviews',
    { preHandler: [requireWorkspaceAuth(['seo:read'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const reviews = await options.seoService.listGbpReviews(ctx.workspaceId, request.query);
        return await reply.code(200).send({ reviews });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/seo/gbp-reviews/:id/ai-draft',
    { preHandler: [requireWorkspaceAuth(['seo:manage'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const result = await options.seoService.generateGbpReviewAiDraft({
          workspaceId: ctx.workspaceId,
          organizationId: ctx.organizationId,
          reviewId: request.params.id,
          rawInput: request.body,
        });
        return await reply.code(200).send(result);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/seo/gbp-reviews/:id/approve-reply',
    { preHandler: [requireWorkspaceAuth(['seo:manage'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) return await reply.code(403).send({ error: 'Workspace context required' });
        const review = await options.seoService.approveGbpReviewReply({
          workspaceId: ctx.workspaceId,
          reviewId: request.params.id,
          userId: ctx.userId,
          rawInput: request.body,
        });
        return await reply.code(200).send({ review });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.get<{ Params: { workspaceSlug: string; articleSlug: string } }>(
    '/api/v1/public/blog/:workspaceSlug/:articleSlug',
    async (request, reply) => {
      try {
        const result = await options.seoService.getPublicBlogArticle(
          request.params.workspaceSlug,
          request.params.articleSlug
        );
        return await reply.code(200).send(result);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post('/api/v1/public/web-push/subscribe', async (request, reply) => {
    try {
      const ua = request.headers['user-agent'];
      const tokenHeader = request.headers['x-contact-link-token'];
      const subscription = await options.seoService.subscribePublicWebPush({
        rawInput: request.body,
        headerContactToken: typeof tokenHeader === 'string' ? tokenHeader : undefined,
        ipAddress: request.ip,
        userAgent: typeof ua === 'string' ? ua : undefined,
      });
      return await reply.code(201).send({ subscription });
    } catch (err) {
      return handleRouteError(reply, err);
    }
  });
}
