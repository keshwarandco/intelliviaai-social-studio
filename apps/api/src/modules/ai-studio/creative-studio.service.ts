import { createHash, createHmac, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AspectRatioSchema, httpUrlSchema, type AspectRatio } from '@intellivia/shared';
import {
  AiStudioError,
  extractProviderApiKey,
  postProviderJson,
  redactApiSecrets,
  reserveCreditsAllowingRefundRetry,
  type CreditLedgerLike,
} from './claim-guard.js';
import type { CredentialResolver } from './unified-ai.service.js';

export const ASPECT_RATIO_DIMENSIONS: Record<AspectRatio, { width: number; height: number }> = {
  '1:1': { width: 1080, height: 1080 },
  '4:5': { width: 1080, height: 1350 },
  '9:16': { width: 1080, height: 1920 },
  '16:9': { width: 1200, height: 675 },
};

export const ALLOWED_MEDIA_CONTENT_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/quicktime',
  'video/webm',
] as const;

const CONTENT_TYPE_EXTENSION: Record<(typeof ALLOWED_MEDIA_CONTENT_TYPES)[number], string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
};

const HEX_COLOR_SCHEMA = z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Hex color like #0F172A required');
const SAFE_WORKSPACE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
const DEFAULT_IMAGE_CREDITS = 5;
const DEFAULT_MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const DEFAULT_PRESIGN_TTL_SECONDS = 300;
const DEFAULT_TIMEOUT_MS = 30_000;

const EdgeRenderUrlSchema = z.object({
  webBaseUrl: httpUrlSchema,
  headline: z.string().trim().min(1).max(160),
  subhead: z.string().trim().max(240).optional(),
  primaryColor: HEX_COLOR_SCHEMA,
  accentColor: HEX_COLOR_SCHEMA.optional(),
  brandName: z.string().trim().max(80).optional(),
  theme: z.enum(['light', 'dark']).optional(),
  format: AspectRatioSchema,
});

export type EdgeRenderUrlParams = z.input<typeof EdgeRenderUrlSchema>;

/**
 * Builds a zero-RAM Vercel Edge @vercel/og render URL with strict aspect ratio dimensions.
 */
export function buildEdgeRenderUrl(params: EdgeRenderUrlParams): string {
  const parsed = EdgeRenderUrlSchema.parse(params);
  const base = new URL(parsed.webBaseUrl);
  const dims = ASPECT_RATIO_DIMENSIONS[parsed.format];
  const query = new URLSearchParams({
    w: String(dims.width),
    h: String(dims.height),
    format: parsed.format,
    headline: parsed.headline,
    primaryColor: parsed.primaryColor,
  });
  if (parsed.subhead) query.set('subhead', parsed.subhead);
  if (parsed.accentColor) query.set('accentColor', parsed.accentColor);
  if (parsed.brandName) query.set('brandName', parsed.brandName);
  if (parsed.theme) query.set('theme', parsed.theme);
  return `${base.origin}/api/og/creative?${query.toString()}`;
}

export interface R2PresignConfig {
  accountId?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  bucket?: string;
  publicBaseUrl?: string;
  endpoint?: string;
}

export interface GeminiVisualRequest {
  workspaceId: string;
  prompt: string;
  format: AspectRatio;
  secrets: Record<string, string>;
}

export interface GeminiVisualResponse {
  model: string;
  mediaUrl: string;
  mimeType: string;
}

export type GeminiVisualAdapter = (request: GeminiVisualRequest) => Promise<GeminiVisualResponse>;

export interface GenerateGeminiVisualInput {
  workspaceId: string;
  organizationId: string;
  subjectId?: string;
  prompt: string;
  format?: AspectRatio;
  brandKit?: { brandName?: string; primaryColor?: string } | null;
  idempotencyKey?: string;
}

export interface GeneratedVisualResult {
  workspaceId: string;
  subjectId?: string;
  provider: 'google_gemini';
  model: string;
  isByok: boolean;
  isAiGenerated: true;
  costCredits: number;
  idempotencyKey: string;
  format: AspectRatio;
  dimensions: { width: number; height: number };
  mediaUrl: string;
  mimeType: string;
  createdAt: string;
}

export interface CreateR2PresignInput {
  workspaceId: string;
  filename: string;
  contentType: string;
  contentLengthBytes: number;
  expiresInSeconds?: number;
}

export interface PresignedUploadResult {
  uploadUrl: string;
  method: 'PUT';
  objectKey: string;
  publicUrl?: string;
  headers: { 'Content-Type': string; 'Content-Length': string };
  expiresInSeconds: number;
  expiresAt: string;
}

export interface CreativeStudioServiceOptions {
  integrationsService: CredentialResolver;
  creditLedgerService: CreditLedgerLike;
  r2Config?: R2PresignConfig;
  geminiVisualAdapter?: GeminiVisualAdapter;
  fetchImpl?: typeof fetch;
  imageCreditCost?: number;
  maxUploadBytes?: number;
  presignTtlSeconds?: number;
  now?: () => Date;
}

const GenerateVisualSchema = z.object({
  workspaceId: z.string().trim().min(1),
  organizationId: z.string().trim().min(1),
  subjectId: z.string().trim().min(1).optional(),
  prompt: z.string().trim().min(1).max(2000),
  format: AspectRatioSchema.default('1:1'),
  idempotencyKey: z.string().trim().min(1).max(160).optional(),
});

function sanitizeUploadFilename(rawFilename: string, contentType: (typeof ALLOWED_MEDIA_CONTENT_TYPES)[number]): string {
  const baseName = rawFilename.replace(/\\/g, '/').split('/').pop() ?? '';
  const cleaned = baseName
    .replace(/\.\./g, '')
    .replace(/[^a-zA-Z0-9._-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[._-]+/, '')
    .replace(/[._-]+$/, '')
    .slice(0, 120);
  const ext = CONTENT_TYPE_EXTENSION[contentType];
  if (!cleaned) return `asset${ext}`;
  // Strip any user-supplied extension so contentType strictly controls the stored extension.
  const withoutExt = cleaned.replace(/\.[^.]+$/, '').replace(/[._-]+$/, '');
  const stem = (withoutExt || 'asset').slice(0, 120 - ext.length);
  return `${stem}${ext}`;
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

function createDefaultGeminiVisualAdapter(fetchImpl: typeof fetch): GeminiVisualAdapter {
  return async (req) => {
    const apiKey = extractProviderApiKey('google_gemini', req.secrets);
    const model = req.secrets.imageModel?.trim() || 'imagen-3.0-generate-002';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:predict`;
    const data = (await postProviderJson(
      fetchImpl,
      'google_gemini',
      url,
      { 'x-goog-api-key': apiKey },
      { instances: [{ prompt: req.prompt }], parameters: { sampleCount: 1, aspectRatio: req.format } },
      req.secrets,
      DEFAULT_TIMEOUT_MS
    )) as { predictions?: Array<{ bytesBase64Encoded?: string; mimeType?: string; gcsUri?: string }> };

    const prediction = data.predictions?.[0];
    const mimeType = prediction?.mimeType ?? 'image/png';
    const mediaUrl = prediction?.gcsUri
      ? prediction.gcsUri
      : prediction?.bytesBase64Encoded
        ? `data:${mimeType};base64,${prediction.bytesBase64Encoded}`
        : '';
    if (!mediaUrl) {
      throw new AiStudioError(502, 'Gemini visual returned no image output', 'EMPTY_VISUAL_RESPONSE');
    }
    return { model, mediaUrl, mimeType };
  };
}

export class CreativeStudioService {
  private readonly integrationsService: CredentialResolver;
  private readonly creditLedgerService: CreditLedgerLike;
  private readonly r2Config: R2PresignConfig;
  private readonly geminiVisualAdapter: GeminiVisualAdapter;
  private readonly imageCreditCost: number;
  private readonly maxUploadBytes: number;
  private readonly presignTtlSeconds: number;
  private readonly now: () => Date;

  constructor(options: CreativeStudioServiceOptions) {
    this.integrationsService = options.integrationsService;
    this.creditLedgerService = options.creditLedgerService;
    this.r2Config = options.r2Config ?? {};
    this.geminiVisualAdapter = options.geminiVisualAdapter ?? createDefaultGeminiVisualAdapter(options.fetchImpl ?? fetch);
    this.imageCreditCost = options.imageCreditCost ?? DEFAULT_IMAGE_CREDITS;
    this.maxUploadBytes = options.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
    this.presignTtlSeconds = options.presignTtlSeconds ?? DEFAULT_PRESIGN_TTL_SECONDS;
    this.now = options.now ?? (() => new Date());
  }

  async generateGeminiVisual(input: GenerateGeminiVisualInput): Promise<GeneratedVisualResult> {
    const parsed = GenerateVisualSchema.parse(input);
    const idempotencyKey = parsed.idempotencyKey ?? `ai-image:${randomUUID()}`;
    const creds = await this.integrationsService.resolveProviderCredentials(parsed.workspaceId, 'google_gemini');
    const reservation = await reserveCreditsAllowingRefundRetry(this.creditLedgerService, {
      organizationId: parsed.organizationId,
      workspaceId: parsed.workspaceId,
      idempotencyKey,
      amount: this.imageCreditCost,
      category: 'ai_image',
      byokBypass: creds.isByok,
    });
    const activeKey = reservation.idempotencyKey;
    let settled = reservation.status === 'settled';

    const prompt = input.brandKit?.brandName
      ? `${parsed.prompt} (Brand: ${input.brandKit.brandName}, Primary color: ${input.brandKit.primaryColor ?? '#0F172A'})`
      : parsed.prompt;

    try {
      const output = await this.geminiVisualAdapter({
        workspaceId: parsed.workspaceId,
        prompt,
        format: parsed.format,
        secrets: { ...creds.secrets },
      });
      await this.creditLedgerService.settleReservation(activeKey, parsed.organizationId);
      settled = true;
      return {
        workspaceId: parsed.workspaceId,
        ...(parsed.subjectId ? { subjectId: parsed.subjectId } : {}),
        provider: 'google_gemini',
        model: output.model,
        isByok: creds.isByok,
        isAiGenerated: true,
        costCredits: reservation.reservedAmount,
        idempotencyKey: activeKey,
        format: parsed.format,
        dimensions: ASPECT_RATIO_DIMENSIONS[parsed.format],
        mediaUrl: output.mediaUrl,
        mimeType: output.mimeType,
        createdAt: this.now().toISOString(),
      };
    } catch (err) {
      const safeReason = err instanceof Error ? redactApiSecrets(err.message, creds.secrets) : 'Gemini visual generation failed';
      if (!settled) {
        await this.creditLedgerService.refundReservation(activeKey, safeReason, parsed.organizationId);
      }
      if (err instanceof AiStudioError) throw new AiStudioError(err.statusCode, safeReason, err.code);
      throw new AiStudioError(502, safeReason, 'GEMINI_VISUAL_FAILED');
    }
  }

  createR2PresignedUpload(input: CreateR2PresignInput): PresignedUploadResult {
    const accountId = this.r2Config.accountId?.trim();
    const accessKeyId = this.r2Config.accessKeyId?.trim();
    const secretAccessKey = this.r2Config.secretAccessKey?.trim();
    const bucket = this.r2Config.bucket?.trim();
    if (!accountId || !accessKeyId || !secretAccessKey || !bucket) {
      throw new AiStudioError(503, 'Cloudflare R2 storage credentials are not configured', 'R2_UNCONFIGURED');
    }

    const workspaceId = input.workspaceId.trim();
    if (!SAFE_WORKSPACE_ID_REGEX.test(workspaceId)) {
      throw new AiStudioError(400, 'Invalid workspaceId for media upload', 'INVALID_WORKSPACE');
    }

    const contentType = input.contentType.trim().toLowerCase();
    if (!(ALLOWED_MEDIA_CONTENT_TYPES as readonly string[]).includes(contentType)) {
      throw new AiStudioError(400, `Unsupported media contentType: ${input.contentType}`, 'UNSUPPORTED_MEDIA_TYPE');
    }

    if (!Number.isInteger(input.contentLengthBytes) || input.contentLengthBytes <= 0) {
      throw new AiStudioError(400, 'contentLengthBytes must be a positive integer', 'INVALID_UPLOAD_SIZE');
    }
    if (input.contentLengthBytes > this.maxUploadBytes) {
      throw new AiStudioError(400, `Upload exceeds maximum allowed size of ${this.maxUploadBytes} bytes`, 'UPLOAD_TOO_LARGE');
    }

    const safeName = sanitizeUploadFilename(input.filename, contentType as (typeof ALLOWED_MEDIA_CONTENT_TYPES)[number]);
    const issuedAt = this.now();
    const objectKey = `intellivia-saas/${workspaceId}/media/${issuedAt.getTime()}-${randomUUID()}-${safeName}`;
    if (objectKey.includes('..')) throw new AiStudioError(400, 'Invalid object key', 'INVALID_FILENAME');

    const ttl = Math.min(900, Math.max(60, Math.round(input.expiresInSeconds ?? this.presignTtlSeconds)));
    const endpointUrl = new URL(this.r2Config.endpoint?.trim() || `https://${accountId}.r2.cloudflarestorage.com`);
    const host = endpointUrl.host;
    const amzDate = issuedAt.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const credentialScope = `${dateStamp}/auto/s3/aws4_request`;
    const canonicalUri = `/${[bucket, ...objectKey.split('/')].map(encodeRfc3986).join('/')}`;

    const contentLengthStr = String(input.contentLengthBytes);
    const signedHeaders = 'content-length;content-type;host';
    const queryPairs: Array<[string, string]> = [
      ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
      ['X-Amz-Credential', `${accessKeyId}/${credentialScope}`],
      ['X-Amz-Date', amzDate],
      ['X-Amz-Expires', String(ttl)],
      ['X-Amz-SignedHeaders', signedHeaders],
    ];
    queryPairs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const canonicalQuery = queryPairs.map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`).join('&');
    const canonicalRequest = [
      'PUT',
      canonicalUri,
      canonicalQuery,
      `content-length:${contentLengthStr}\ncontent-type:${contentType}\nhost:${host}\n`,
      signedHeaders,
      'UNSIGNED-PAYLOAD',
    ].join('\n');

    const hashHex = createHash('sha256').update(canonicalRequest, 'utf8').digest('hex');
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, hashHex].join('\n');
    const hmac = (key: Buffer | string, data: string) => createHmac('sha256', key).update(data, 'utf8').digest();
    const kSigning = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, dateStamp), 'auto'), 's3'), 'aws4_request');
    const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

    const publicBase = this.r2Config.publicBaseUrl?.trim().replace(/\/+$/, '');
    return {
      uploadUrl: `${endpointUrl.protocol}//${host}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`,
      method: 'PUT',
      objectKey,
      ...(publicBase ? { publicUrl: `${publicBase}/${objectKey}` } : {}),
      headers: { 'Content-Type': contentType, 'Content-Length': contentLengthStr },
      expiresInSeconds: ttl,
      expiresAt: new Date(issuedAt.getTime() + ttl * 1000).toISOString(),
    };
  }
}
