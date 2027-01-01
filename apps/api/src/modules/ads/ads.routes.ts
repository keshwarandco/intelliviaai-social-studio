import type { FastifyInstance, FastifyReply } from 'fastify';
import mongoose from 'mongoose';
import { ZodError } from 'zod';
import { AdCampaignStatusPatchSchema } from '@intellivia/shared';
import { requireWorkspaceAuth } from '../../plugins/auth-guard.js';
import { AdsError, AdsService } from './ads.service.js';

export interface AdsRoutesOptions {
  adsService: AdsService;
}

async function handleRouteError(reply: FastifyReply, err: unknown): Promise<void> {
  if (err instanceof AdsError) {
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
  throw err;
}

export function registerAdsRoutes(app: FastifyInstance, options: AdsRoutesOptions): void {
  app.get(
    '/api/v1/ads/campaigns',
    { preHandler: [requireWorkspaceAuth(['ads:read'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const campaigns = await options.adsService.listCampaigns(ctx.workspaceId);
        return await reply.code(200).send({ campaigns });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/ads/campaigns/:id',
    { preHandler: [requireWorkspaceAuth(['ads:read'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const campaign = await options.adsService.getCampaign(ctx.workspaceId, request.params.id);
        return await reply.code(200).send({ campaign });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/ads/campaigns/:id/metrics',
    { preHandler: [requireWorkspaceAuth(['ads:read'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const metrics = await options.adsService.getCampaignMetrics(
          ctx.workspaceId,
          request.params.id
        );
        return await reply.code(200).send(metrics);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post(
    '/api/v1/ads/campaigns',
    { preHandler: [requireWorkspaceAuth(['ads:manage'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const campaign = await options.adsService.createCampaign(ctx, request.body);
        return await reply.code(201).send({ campaign });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post(
    '/api/v1/ads/boost',
    { preHandler: [requireWorkspaceAuth(['ads:manage'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const campaign = await options.adsService.boostOrganicPost(ctx, request.body);
        return await reply.code(201).send({ campaign });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.patch<{ Params: { id: string } }>(
    '/api/v1/ads/campaigns/:id/status',
    { preHandler: [requireWorkspaceAuth(['ads:manage'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const body = AdCampaignStatusPatchSchema.parse(request.body ?? {});
        const campaign = await options.adsService.toggleStatus(
          ctx,
          request.params.id,
          body.status,
          body.reason
        );
        return await reply.code(200).send({ campaign });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );
}
