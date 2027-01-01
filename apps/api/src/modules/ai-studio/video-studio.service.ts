import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  ASPECT_RATIOS,
  RunwayVideoRequestSchema,
  type AspectRatio,
  type RunwayVideoRatio,
} from '@intellivia/shared';
import type { AiMediaJobStatus } from '../../models/ai-media-job.model.js';
import { InMemoryAiMediaJobStore, type AiMediaJobStore } from './ai-media-job.store.js';
import {
  AiStudioError,
  extractProviderApiKey,
  postProviderJson,
  redactApiSecrets,
  reserveCreditsAllowingRefundRetry,
  type CreditLedgerLike,
} from './claim-guard.js';
import { ASPECT_RATIO_DIMENSIONS, buildEdgeRenderUrl } from './creative-studio.service.js';
import type { CredentialResolver } from './unified-ai.service.js';

const DEFAULT_RUNWAY_BASE_URL = 'https://api.runwayml.com/v1';
const RUNWAY_API_VERSION = '2024-11-06';
const DEFAULT_TIMEOUT_MS = 30_000;
const RUNWAY_MODEL = 'seedance2_5' as const;

export interface BrandKitSnapshot {
  brandName?: string;
  primaryColor?: string;
  accentColor?: string;
}

export interface SubjectSnapshot {
  id?: string;
  title?: string;
  subtitle?: string;
}

export interface GenerateVideoInput {
  workspaceId: string;
  organizationId: string;
  userId?: string;
  subjectId?: string;
  imageUrl: string;
  prompt: string;
  durationSec?: 5 | 10;
  ratio?: RunwayVideoRatio;
  idempotencyKey?: string;
}

export interface GenerateVideoResult {
  taskId: string;
  status: AiMediaJobStatus;
  provider: 'runway';
  model: typeof RUNWAY_MODEL;
  isAiGenerated: true;
  byokBypass: boolean;
  creditsUsed: number;
}

export interface VideoStatusResult {
  taskId: string;
  status: AiMediaJobStatus;
  videoUrl?: string;
  errorMessage?: string;
}

export interface GenerateMultiRatioPackInput {
  webBaseUrl: string;
  brandKit?: BrandKitSnapshot | null;
  subject?: SubjectSnapshot | null;
  headline?: string;
  subhead?: string;
  ratios?: AspectRatio[];
}

export interface MultiRatioCreativeCard {
  format: AspectRatio;
  url: string;
  width: number;
  height: number;
}

export interface VideoStudioServiceOptions {
  integrationsService: CredentialResolver;
  creditLedgerService: CreditLedgerLike;
  jobStore?: AiMediaJobStore;
  fetchImpl?: typeof fetch;
  runwayBaseUrl?: string;
  timeoutMs?: number;
}

const GenerateVideoContextSchema = z.object({
  workspaceId: z.string().trim().min(1),
  organizationId: z.string().trim().min(1),
  userId: z.string().trim().min(1).optional(),
  idempotencyKey: z.string().trim().min(1).max(160).optional(),
});

function normalizeRunwayStatus(rawStatus: unknown): AiMediaJobStatus {
  const normalized = typeof rawStatus === 'string' ? rawStatus.trim().toUpperCase() : '';
  if (normalized === 'SUCCEEDED') return 'succeeded';
  if (normalized === 'FAILED' || normalized === 'CANCELLED' || normalized === 'CANCELED') {
    return 'failed';
  }
  if (normalized === 'RUNNING' || normalized === 'PROCESSING') return 'processing';
  return 'queued';
}

function extractRunwayVideoUrl(payload: Record<string, unknown>): string | undefined {
  if (Array.isArray(payload.output) && typeof payload.output[0] === 'string' && payload.output[0].trim()) {
    return payload.output[0].trim();
  }
  if (typeof payload.videoUrl === 'string' && payload.videoUrl.trim()) return payload.videoUrl.trim();
  const artifactUrl = Array.isArray(payload.artifacts) ? (payload.artifacts[0] as { url?: unknown } | undefined)?.url : undefined;
  return typeof artifactUrl === 'string' && artifactUrl.trim() ? artifactUrl.trim() : undefined;
}

function toGenerateVideoResult(job: {
  taskId: string;
  status: AiMediaJobStatus;
  provider: 'runway';
  model: typeof RUNWAY_MODEL;
  isAiGenerated: true;
  byokBypass: boolean;
  costCredits: number;
}): GenerateVideoResult {
  return {
    taskId: job.taskId,
    status: job.status,
    provider: job.provider,
    model: job.model,
    isAiGenerated: job.isAiGenerated,
    byokBypass: job.byokBypass,
    creditsUsed: job.costCredits,
  };
}

async function fetchRunwayTaskJson(
  fetchImpl: typeof fetch,
  url: string,
  apiKey: string,
  secrets: Record<string, string>,
  timeoutMs: number
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}`, 'X-Runway-Version': RUNWAY_API_VERSION },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Network error';
    throw new AiStudioError(502, `Provider runway status request failed: ${redactApiSecrets(msg, secrets)}`, 'AI_PROVIDER_NETWORK_ERROR');
  }
  if (!response.ok) {
    const rawErr = await response.text().catch(() => '');
    throw new AiStudioError(502, `Provider runway returned ${response.status}: ${redactApiSecrets(rawErr || response.statusText, secrets)}`, 'AI_PROVIDER_HTTP_ERROR');
  }
  return (await response.json()) as Record<string, unknown>;
}

/**
 * Orchestrates Runway `seedance2_5` video generation with credit reservation/refunds,
 * BYOK bypass, durable AiMediaJob metadata, and zero-RAM multi-ratio Edge card packs.
 */
export class VideoStudioService {
  private readonly integrationsService: CredentialResolver;
  private readonly creditLedgerService: CreditLedgerLike;
  private readonly jobStore: AiMediaJobStore;
  private readonly fetchImpl: typeof fetch;
  private readonly runwayBaseUrl: string;
  private readonly timeoutMs: number;

  constructor(options: VideoStudioServiceOptions) {
    this.integrationsService = options.integrationsService;
    this.creditLedgerService = options.creditLedgerService;
    this.jobStore = options.jobStore ?? new InMemoryAiMediaJobStore();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.runwayBaseUrl = (options.runwayBaseUrl ?? DEFAULT_RUNWAY_BASE_URL).replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async generateVideo(input: GenerateVideoInput): Promise<GenerateVideoResult> {
    const ctx = GenerateVideoContextSchema.parse({
      workspaceId: input.workspaceId,
      organizationId: input.organizationId,
      userId: input.userId,
      idempotencyKey: input.idempotencyKey,
    });
    const req = RunwayVideoRequestSchema.parse({
      subjectId: input.subjectId,
      imageUrl: input.imageUrl,
      prompt: input.prompt,
      durationSec: input.durationSec,
      ratio: input.ratio,
    });

    const credits = req.durationSec === 10 ? 25 : 15;
    if (ctx.idempotencyKey) {
      const existing = await this.jobStore.findByIdempotencyKey(ctx.workspaceId, ctx.idempotencyKey);
      if (existing) return toGenerateVideoResult(existing);
    }

    const idempotencyKey = ctx.idempotencyKey ?? `ai-video:${randomUUID()}`;
    const creds = await this.integrationsService.resolveProviderCredentials(ctx.workspaceId, 'runway');
    const reservation = await reserveCreditsAllowingRefundRetry(this.creditLedgerService, {
      organizationId: ctx.organizationId,
      workspaceId: ctx.workspaceId,
      idempotencyKey,
      amount: credits,
      category: 'ai_video',
      byokBypass: creds.isByok,
    });
    const activeKey = reservation.idempotencyKey;
    if (reservation.idempotentReplay) {
      const replayJob = await this.jobStore.findByIdempotencyKey(ctx.workspaceId, activeKey);
      if (replayJob) return toGenerateVideoResult(replayJob);
      if (reservation.status === 'settled') {
        throw new AiStudioError(409, 'Idempotency key already settled without a video job', 'IDEMPOTENCY_CONFLICT');
      }
    }

    let settled = reservation.status === 'settled';
    let jobPersisted = false;

    try {
      const apiKey = extractProviderApiKey('runway', creds.secrets);
      const data = (await postProviderJson(
        this.fetchImpl,
        'runway',
        `${this.runwayBaseUrl}/image_to_video`,
        {
          Authorization: `Bearer ${apiKey}`,
          'X-Runway-Version': RUNWAY_API_VERSION,
        },
        {
          model: RUNWAY_MODEL,
          promptImage: req.imageUrl,
          promptText: req.prompt,
          duration: req.durationSec,
          ratio: req.ratio,
        },
        creds.secrets,
        this.timeoutMs
      )) as { id?: unknown; status?: unknown };

      const taskId = typeof data?.id === 'string' ? data.id.trim() : '';
      if (!taskId) {
        throw new AiStudioError(502, 'Runway returned no task id', 'EMPTY_VIDEO_RESPONSE');
      }

      const initialStatus: 'queued' | 'processing' =
        normalizeRunwayStatus(data.status) === 'processing' ? 'processing' : 'queued';

      const createdJob = await this.jobStore.create({
        workspaceId: ctx.workspaceId,
        organizationId: ctx.organizationId,
        subjectId: req.subjectId,
        createdByUserId: ctx.userId,
        taskId,
        provider: 'runway',
        model: RUNWAY_MODEL,
        status: initialStatus,
        imageUrl: req.imageUrl,
        prompt: req.prompt,
        ratio: req.ratio,
        durationSec: req.durationSec,
        costCredits: reservation.reservedAmount,
        byokBypass: creds.isByok,
        isAiGenerated: true,
        idempotencyKey: activeKey,
      });
      jobPersisted = true;

      await this.creditLedgerService.settleReservation(activeKey, ctx.organizationId);
      settled = true;

      return toGenerateVideoResult(createdJob);
    } catch (err) {
      const safeReason = err instanceof Error ? redactApiSecrets(err.message, creds.secrets) : 'Runway video generation failed';
      if (!settled && !jobPersisted) {
        await this.creditLedgerService.refundReservation(activeKey, safeReason, ctx.organizationId);
      }
      if (err instanceof AiStudioError) throw new AiStudioError(err.statusCode, safeReason, err.code);
      throw new AiStudioError(502, safeReason, 'RUNWAY_VIDEO_FAILED');
    }
  }

  async getVideoStatus(input: { workspaceId: string; taskId: string }): Promise<VideoStatusResult> {
    const workspaceId = input.workspaceId.trim();
    const taskId = input.taskId.trim();
    if (!workspaceId || !taskId) {
      throw new AiStudioError(400, 'workspaceId and taskId are required', 'INVALID_VIDEO_QUERY');
    }

    const job = await this.jobStore.findByTaskId(workspaceId, taskId);
    if (!job) {
      throw new AiStudioError(404, 'Video generation task not found', 'VIDEO_TASK_NOT_FOUND');
    }

    if (job.status === 'succeeded' || job.status === 'failed') {
      return {
        taskId: job.taskId,
        status: job.status,
        ...(job.videoUrl ? { videoUrl: job.videoUrl } : {}),
        ...(job.errorMessage ? { errorMessage: job.errorMessage } : {}),
      };
    }

    const creds = await this.integrationsService.resolveProviderCredentials(workspaceId, 'runway');
    const apiKey = extractProviderApiKey('runway', creds.secrets);
    const payload = await fetchRunwayTaskJson(
      this.fetchImpl,
      `${this.runwayBaseUrl}/tasks/${encodeURIComponent(taskId)}`,
      apiKey,
      creds.secrets,
      this.timeoutMs
    );
    const parsedStatus = normalizeRunwayStatus(payload.status);
    const extractedVideoUrl = parsedStatus === 'succeeded' ? extractRunwayVideoUrl(payload) : undefined;
    const missingOutputError =
      parsedStatus === 'succeeded' && !extractedVideoUrl
        ? 'Runway task succeeded without output videoUrl'
        : undefined;
    const status: AiMediaJobStatus = missingOutputError ? 'failed' : parsedStatus;
    const videoUrl = status === 'succeeded' ? extractedVideoUrl : undefined;
    const rawError =
      missingOutputError ??
      (status === 'failed'
        ? (typeof payload.failure === 'string' && payload.failure) ||
          (typeof payload.error === 'string' && payload.error) ||
          (typeof payload.failureCode === 'string' && payload.failureCode) ||
          'Runway video generation failed'
        : undefined);
    const errorMessage = rawError ? redactApiSecrets(rawError, creds.secrets) : undefined;

    await this.jobStore.updateByTaskId(workspaceId, taskId, {
      status,
      ...(videoUrl !== undefined ? { videoUrl } : {}),
      ...(errorMessage !== undefined ? { errorMessage } : {}),
    });

    return {
      taskId: job.taskId,
      status,
      ...(videoUrl ? { videoUrl } : {}),
      ...(errorMessage ? { errorMessage } : {}),
    };
  }

  generateMultiRatioPack(input: GenerateMultiRatioPackInput): MultiRatioCreativeCard[] {
    const uniqueRatios = [...new Set(input.ratios?.length ? input.ratios : [...ASPECT_RATIOS])];
    const headline = (input.headline ?? input.subject?.title ?? input.brandKit?.brandName ?? '').trim().slice(0, 160).trim();
    if (!headline) {
      throw new AiStudioError(400, 'headline, subjectId, or brandKit brandName is required for creative pack', 'MISSING_HEADLINE');
    }
    const subhead = (input.subhead ?? input.subject?.subtitle)?.trim().slice(0, 240).trim() || undefined;
    const brandName = input.brandKit?.brandName?.trim().slice(0, 80).trim() || undefined;
    const primaryColor = input.brandKit?.primaryColor ?? '#0F172A';

    return uniqueRatios.map((format) => {
      const dims = ASPECT_RATIO_DIMENSIONS[format];
      const url = buildEdgeRenderUrl({
        webBaseUrl: input.webBaseUrl,
        headline,
        subhead,
        primaryColor,
        accentColor: input.brandKit?.accentColor,
        brandName,
        format,
      });
      return { format, url, width: dims.width, height: dims.height };
    });
  }
}
