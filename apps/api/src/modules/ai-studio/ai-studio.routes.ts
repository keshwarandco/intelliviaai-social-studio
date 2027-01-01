import type { FastifyInstance, FastifyReply } from 'fastify';
import { ZodError, z } from 'zod';
import {
  AspectRatioSchema,
  MultiRatioCreativeSchema,
  RunwayVideoRequestSchema,
} from '@intellivia/shared';
import { requireWorkspaceAuth } from '../../plugins/auth-guard.js';
import { CreditLedgerError, InsufficientCreditsError } from '../billing/credit-ledger.service.js';
import { BrandKitService, CatalogError } from '../catalog/brand-kit.service.js';
import { SubjectService } from '../catalog/subject.service.js';
import { IntegrationError } from '../integrations/integrations.service.js';
import { AiStudioError } from './claim-guard.js';
import {
  buildEdgeRenderUrl,
  CreativeStudioService,
  ASPECT_RATIO_DIMENSIONS,
} from './creative-studio.service.js';
import { AiCopyProviderSchema, UnifiedAIService } from './unified-ai.service.js';
import type { VideoStudioService } from './video-studio.service.js';

export interface AiStudioRoutesOptions {
  unifiedAIService: UnifiedAIService;
  creativeStudioService: CreativeStudioService;
  videoStudioService?: VideoStudioService;
  brandKitService: Pick<BrandKitService, 'getBrandKit'>;
  subjectService: Pick<SubjectService, 'getSubject'>;
  webBaseUrl?: string;
}

const AiVideoRouteBodySchema = RunwayVideoRequestSchema.extend({
  idempotencyKey: z.string().trim().min(1).max(160).optional(),
});

const AiVideoParamsSchema = z.object({
  taskId: z.string().trim().min(1).max(256),
});

const AiCopyRouteBodySchema = z
  .object({
    subjectId: z.string().trim().min(1).optional(),
    channel: z.string().trim().min(1).max(64),
    locale: z.string().trim().min(2).max(24).optional(),
    prompt: z.string().trim().max(4000).optional(),
    count: z.number().int().min(1).max(5).optional(),
    preferredProvider: AiCopyProviderSchema.optional(),
    idempotencyKey: z.string().trim().min(1).max(160).optional(),
  })
  .superRefine((data, ctx) => {
    if (!data.subjectId && !data.prompt?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['prompt'],
        message: 'Either subjectId or prompt is required',
      });
    }
  });

const AiImageRouteBodySchema = z.object({
  mode: z.enum(['edge_poster', 'gemini_visual']).optional(),
  subjectId: z.string().trim().min(1).optional(),
  prompt: z.string().trim().max(2000).optional(),
  headline: z.string().trim().max(160).optional(),
  subhead: z.string().trim().max(240).optional(),
  primaryColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
  accentColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
  theme: z.enum(['light', 'dark']).optional(),
  format: AspectRatioSchema.default('1:1'),
  idempotencyKey: z.string().trim().min(1).max(160).optional(),
});

const MediaPresignBodySchema = z.object({
  filename: z.string().trim().min(1).max(256),
  contentType: z.string().trim().min(1).max(128),
  contentLengthBytes: z.number().int().positive(),
  expiresInSeconds: z.number().int().min(60).max(900).optional(),
});

async function handleRouteError(reply: FastifyReply, err: unknown): Promise<void> {
  if (
    err instanceof AiStudioError ||
    err instanceof CatalogError ||
    err instanceof IntegrationError ||
    err instanceof InsufficientCreditsError ||
    err instanceof CreditLedgerError
  ) {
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

export function registerAiStudioRoutes(
  app: FastifyInstance,
  options: AiStudioRoutesOptions
): void {
  const webBaseUrl = options.webBaseUrl ?? process.env.WEB_BASE_URL ?? 'https://app.intelliviaai.com';

  app.post(
    '/api/v1/ai/copy',
    { preHandler: [requireWorkspaceAuth(['ai:generate'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const body = AiCopyRouteBodySchema.parse(request.body ?? {});
        const [brandKit, subject] = await Promise.all([
          options.brandKitService.getBrandKit(ctx.workspaceId),
          body.subjectId
            ? options.subjectService.getSubject(ctx.workspaceId, body.subjectId)
            : Promise.resolve(null),
        ]);

        const result = await options.unifiedAIService.generatePostVariations({
          workspaceId: ctx.workspaceId,
          organizationId: ctx.organizationId,
          brandKit,
          subject,
          channel: body.channel,
          locale: body.locale,
          prompt: body.prompt,
          count: body.count,
          preferredProvider: body.preferredProvider,
          idempotencyKey: body.idempotencyKey,
        });

        return await reply.code(200).send(result);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post(
    '/api/v1/ai/image',
    { preHandler: [requireWorkspaceAuth(['ai:generate'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const body = AiImageRouteBodySchema.parse(request.body ?? {});
        const [brandKit, subject] = await Promise.all([
          options.brandKitService.getBrandKit(ctx.workspaceId),
          body.subjectId
            ? options.subjectService.getSubject(ctx.workspaceId, body.subjectId)
            : Promise.resolve(null),
        ]);

        const mode = body.mode ?? (!body.prompt && (body.headline || subject?.title) ? 'edge_poster' : 'gemini_visual');

        if (mode === 'edge_poster') {
          const rawHeadline = body.headline ?? subject?.title;
          const headline = rawHeadline?.trim().slice(0, 160).trim();
          if (!headline) {
            return await reply.code(400).send({ error: 'headline or subjectId is required for edge_poster mode' });
          }
          const rawSubhead = body.subhead ?? subject?.subtitle;
          const subhead = rawSubhead?.trim().slice(0, 240).trim();
          const primaryColor = body.primaryColor ?? brandKit?.primaryColor ?? '#0F172A';
          const mediaUrl = buildEdgeRenderUrl({
            webBaseUrl,
            headline,
            subhead: subhead || undefined,
            primaryColor,
            accentColor: body.accentColor ?? brandKit?.accentColor,
            brandName: brandKit?.brandName,
            theme: body.theme,
            format: body.format,
          });
          return await reply.code(200).send({
            mode: 'edge_poster',
            workspaceId: ctx.workspaceId,
            ...(subject ? { subjectId: subject.id } : {}),
            format: body.format,
            dimensions: ASPECT_RATIO_DIMENSIONS[body.format],
            mediaUrl,
            isAiGenerated: false,
            costCredits: 0,
          });
        }

        const prompt = body.prompt ?? (subject ? `Create a promotional visual for ${subject.title}` : '');
        if (!prompt) {
          return await reply.code(400).send({ error: 'prompt or subjectId is required for gemini_visual mode' });
        }

        const result = await options.creativeStudioService.generateGeminiVisual({
          workspaceId: ctx.workspaceId,
          organizationId: ctx.organizationId,
          subjectId: subject?.id ?? body.subjectId,
          prompt,
          format: body.format,
          brandKit,
          idempotencyKey: body.idempotencyKey,
        });

        return await reply.code(200).send({ mode: 'gemini_visual', ...result });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post(
    '/api/v1/media/presign',
    { preHandler: [requireWorkspaceAuth(['ai:generate'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const body = MediaPresignBodySchema.parse(request.body ?? {});
        const result = options.creativeStudioService.createR2PresignedUpload({
          workspaceId: ctx.workspaceId,
          filename: body.filename,
          contentType: body.contentType,
          contentLengthBytes: body.contentLengthBytes,
          expiresInSeconds: body.expiresInSeconds,
        });
        return await reply.code(200).send(result);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post(
    '/api/v1/ai/video',
    { preHandler: [requireWorkspaceAuth(['ai:generate'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        if (!options.videoStudioService) {
          return await reply
            .code(503)
            .send({ error: 'Video studio service is not configured', code: 'SERVICE_UNAVAILABLE' });
        }
        const body = AiVideoRouteBodySchema.parse(request.body ?? {});
        const subject = body.subjectId
          ? await options.subjectService.getSubject(ctx.workspaceId, body.subjectId)
          : null;

        const result = await options.videoStudioService.generateVideo({
          workspaceId: ctx.workspaceId,
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          subjectId: subject?.id ?? body.subjectId,
          imageUrl: body.imageUrl,
          prompt: body.prompt,
          durationSec: body.durationSec,
          ratio: body.ratio,
          idempotencyKey: body.idempotencyKey,
        });
        return await reply.code(200).send(result);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.get(
    '/api/v1/ai/video/:taskId',
    { preHandler: [requireWorkspaceAuth(['ai:generate'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        if (!options.videoStudioService) {
          return await reply
            .code(503)
            .send({ error: 'Video studio service is not configured', code: 'SERVICE_UNAVAILABLE' });
        }
        const { taskId } = AiVideoParamsSchema.parse(request.params ?? {});
        const result = await options.videoStudioService.getVideoStatus({
          workspaceId: ctx.workspaceId,
          taskId,
        });
        return await reply.code(200).send(result);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post(
    '/api/v1/ai/creative-pack',
    { preHandler: [requireWorkspaceAuth(['ai:generate'])] },
    async (request, reply) => {
      try {
        const ctx = request.workspaceContext;
        if (!ctx) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        if (!options.videoStudioService) {
          return await reply
            .code(503)
            .send({ error: 'Video studio service is not configured', code: 'SERVICE_UNAVAILABLE' });
        }
        const body = MultiRatioCreativeSchema.parse(request.body ?? {});
        const [brandKit, subject] = await Promise.all([
          options.brandKitService.getBrandKit(ctx.workspaceId),
          body.subjectId
            ? options.subjectService.getSubject(ctx.workspaceId, body.subjectId)
            : Promise.resolve(null),
        ]);
        const cards = options.videoStudioService.generateMultiRatioPack({
          webBaseUrl,
          brandKit,
          subject,
          headline: body.headline,
          subhead: body.subhead,
          ratios: body.ratios,
        });
        return await reply.code(200).send({
          workspaceId: ctx.workspaceId,
          ...(subject ? { subjectId: subject.id } : {}),
          cards,
          isAiGenerated: false,
          costCredits: 0,
        });
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );
}
