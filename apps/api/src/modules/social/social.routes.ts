import type { FastifyInstance, FastifyReply } from 'fastify';
import { ZodError } from 'zod';
import { requireWorkspaceAuth } from '../../plugins/auth-guard.js';
import { SocialPostError, SocialPostService } from './social-post.service.js';

export interface SocialRoutesOptions {
  socialPostService: SocialPostService;
}

async function handleRouteError(reply: FastifyReply, err: unknown): Promise<void> {
  if (err instanceof SocialPostError) {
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

export function registerSocialRoutes(
  app: FastifyInstance,
  options: SocialRoutesOptions
): void {
  app.get(
    '/api/v1/social/posts',
    { preHandler: [requireWorkspaceAuth(['social:read'])] },
    async (request, reply) => {
      try {
        const workspaceId = request.workspaceContext?.workspaceId;
        if (!workspaceId) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const posts = await options.socialPostService.listPosts(workspaceId);
        return await reply.code(200).send({ posts });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post(
    '/api/v1/social/posts',
    { preHandler: [requireWorkspaceAuth(['social:draft'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const post = await options.socialPostService.createDraft(
          ctx.workspaceId,
          request.body,
          ctx.userId,
          ctx.organizationId
        );
        return await reply.code(201).send({ post });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/social/posts/:id/submit',
    { preHandler: [requireWorkspaceAuth(['social:submit'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const post = await options.socialPostService.submitForApproval(
          ctx.workspaceId,
          request.params.id
        );
        return await reply.code(200).send({ post });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/social/posts/:id/approve',
    { preHandler: [requireWorkspaceAuth(['social:approve'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const post = await options.socialPostService.approvePost(
          ctx.workspaceId,
          request.params.id,
          ctx.userId
        );
        return await reply.code(200).send({ post });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/social/posts/:id/schedule',
    { preHandler: [requireWorkspaceAuth(['social:approve', 'social:publish'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const post = await options.socialPostService.schedulePost(
          ctx.workspaceId,
          request.params.id,
          request.body,
          ctx.organizationId
        );
        return await reply.code(200).send({ post });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );
}
