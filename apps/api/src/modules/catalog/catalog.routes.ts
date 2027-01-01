import type { FastifyInstance, FastifyReply } from 'fastify';
import { ZodError } from 'zod';
import { requireAuth, requireWorkspaceAuth } from '../../plugins/auth-guard.js';
import {
  ApplyIndustryPackSchema,
  BrandKitService,
  CatalogError,
  UpsertBrandKitSchema,
} from './brand-kit.service.js';
import { ListSubjectsQuerySchema, SubjectService } from './subject.service.js';

export interface CatalogRoutesOptions {
  brandKitService: BrandKitService;
  subjectService: SubjectService;
  jwtSecret?: string;
}

async function handleRouteError(reply: FastifyReply, err: unknown): Promise<void> {
  if (err instanceof CatalogError) {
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

export function registerCatalogRoutes(
  app: FastifyInstance,
  options: CatalogRoutesOptions
): void {
  app.get(
    '/api/v1/industry-packs',
    { preHandler: [requireAuth(options.jwtSecret)] },
    async (_request, reply) => {
      const industryPacks = options.brandKitService.listIndustryPacks();
      return reply.code(200).send({ industryPacks });
    }
  );

  app.get(
    '/api/v1/brand-kit',
    { preHandler: [requireWorkspaceAuth(['brand:read'])] },
    async (request, reply) => {
      try {
        const workspaceId = request.workspaceContext?.workspaceId;
        if (!workspaceId) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const brandKit = await options.brandKitService.getBrandKit(workspaceId);
        return await reply.code(200).send({ brandKit });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.put(
    '/api/v1/brand-kit',
    { preHandler: [requireWorkspaceAuth(['brand:manage'])] },
    async (request, reply) => {
      try {
        const workspaceId = request.workspaceContext?.workspaceId;
        const userId = request.workspaceContext?.userId;
        if (!workspaceId) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const input = UpsertBrandKitSchema.parse(request.body);
        const brandKit = await options.brandKitService.upsertBrandKit(workspaceId, input, userId);
        return await reply.code(200).send({ brandKit });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post(
    '/api/v1/brand-kit/apply-pack',
    { preHandler: [requireWorkspaceAuth(['brand:manage'])] },
    async (request, reply) => {
      try {
        const workspaceId = request.workspaceContext?.workspaceId;
        const userId = request.workspaceContext?.userId;
        if (!workspaceId) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const input = ApplyIndustryPackSchema.parse(request.body);
        const result = await options.brandKitService.applyIndustryPack(workspaceId, input, userId);
        return await reply.code(200).send(result);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.get(
    '/api/v1/subjects',
    { preHandler: [requireWorkspaceAuth(['catalog:read'])] },
    async (request, reply) => {
      try {
        const workspaceId = request.workspaceContext?.workspaceId;
        if (!workspaceId) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const query = ListSubjectsQuerySchema.parse(request.query ?? {});
        const subjects = await options.subjectService.listSubjects(workspaceId, query);
        return await reply.code(200).send({ subjects });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post(
    '/api/v1/subjects',
    { preHandler: [requireWorkspaceAuth(['catalog:manage'])] },
    async (request, reply) => {
      try {
        const workspaceId = request.workspaceContext?.workspaceId;
        const userId = request.workspaceContext?.userId;
        if (!workspaceId) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const subject = await options.subjectService.createSubject(
          workspaceId,
          request.body,
          userId
        );
        return await reply.code(201).send({ subject });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/subjects/:id',
    { preHandler: [requireWorkspaceAuth(['catalog:read'])] },
    async (request, reply) => {
      try {
        const workspaceId = request.workspaceContext?.workspaceId;
        if (!workspaceId) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const subject = await options.subjectService.getSubject(workspaceId, request.params.id);
        return await reply.code(200).send({ subject });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.patch<{ Params: { id: string } }>(
    '/api/v1/subjects/:id',
    { preHandler: [requireWorkspaceAuth(['catalog:manage'])] },
    async (request, reply) => {
      try {
        const workspaceId = request.workspaceContext?.workspaceId;
        const userId = request.workspaceContext?.userId;
        if (!workspaceId) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const subject = await options.subjectService.updateSubject(
          workspaceId,
          request.params.id,
          request.body,
          userId
        );
        return await reply.code(200).send({ subject });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/subjects/:id',
    { preHandler: [requireWorkspaceAuth(['catalog:manage'])] },
    async (request, reply) => {
      try {
        const workspaceId = request.workspaceContext?.workspaceId;
        if (!workspaceId) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const result = await options.subjectService.deleteSubject(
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
