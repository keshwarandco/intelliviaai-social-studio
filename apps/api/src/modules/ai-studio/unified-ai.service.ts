import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { BrandKitInput, MarketingSubjectInput } from '@intellivia/shared';
import type { IntegrationProvider } from '../../models/workspace-integration.model.js';
import { InsufficientCreditsError, type ReservationResult } from '../billing/credit-ledger.service.js';
import type { ResolvedProviderCredentials } from '../integrations/integrations.service.js';
import {
  AiStudioError,
  auditGeneratedCopy,
  extractProviderApiKey,
  postProviderJson,
  redactApiSecrets,
  reserveCreditsAllowingRefundRetry,
  type ClaimAuditResult,
  type CreditLedgerLike,
} from './claim-guard.js';

export { AiStudioError, type CreditLedgerLike };

export const AI_COPY_PROVIDERS = ['openai', 'anthropic', 'google_gemini'] as const;
export type AiCopyProvider = (typeof AI_COPY_PROVIDERS)[number];
export const AiCopyProviderSchema = z.enum(AI_COPY_PROVIDERS);

const DEFAULT_COPY_CREDITS = 2;
const DEFAULT_TIMEOUT_MS = 25_000;

export interface CredentialResolver {
  resolveProviderCredentials(workspaceId: string, provider: IntegrationProvider): Promise<ResolvedProviderCredentials>;
}

export interface BrandKitCopyContext extends Partial<BrandKitInput> {
  brandName: string;
  aiSystemPromptTemplate?: string;
}

export interface SubjectCopyContext extends Partial<MarketingSubjectInput> {
  id?: string;
  title: string;
}

export interface GeneratePostVariationsInput {
  workspaceId: string;
  organizationId: string;
  brandKit?: BrandKitCopyContext | null;
  subject?: SubjectCopyContext | null;
  channel: string;
  locale?: string;
  prompt?: string;
  count?: number;
  preferredProvider?: AiCopyProvider;
  providerOrder?: AiCopyProvider[];
  idempotencyKey?: string;
}

export interface RawAiVariation { headline?: string; body: string; cta?: string; hashtags?: string[]; }

export interface AiProviderRequest {
  provider: AiCopyProvider;
  workspaceId: string;
  channel: string;
  locale: string;
  prompt: string;
  systemPrompt: string;
  count: number;
  secrets: Record<string, string>;
}

export interface AiProviderResponse { model: string; variations: RawAiVariation[]; }
export type AiProviderAdapter = (request: AiProviderRequest) => Promise<AiProviderResponse>;

export interface PostVariationItem {
  headline: string;
  body: string;
  cta: string;
  hashtags: string[];
  outputWithDisclaimer: string;
  isAiGenerated: true;
  claimAudit: ClaimAuditResult;
}

export interface ProviderAttempt { provider: AiCopyProvider; ok: boolean; error?: string; }

export interface GeneratedVariation {
  workspaceId: string;
  organizationId: string;
  subjectId?: string;
  channel: string;
  locale: string;
  provider: AiCopyProvider;
  model: string;
  isByok: boolean;
  isAiGenerated: true;
  costCredits: number;
  idempotencyKey: string;
  claimAudit: ClaimAuditResult;
  variations: PostVariationItem[];
  attempts: ProviderAttempt[];
}

export interface UnifiedAIServiceOptions {
  integrationsService: CredentialResolver;
  creditLedgerService: CreditLedgerLike;
  adapters?: Partial<Record<AiCopyProvider, AiProviderAdapter>>;
  fetchImpl?: typeof fetch;
  copyCreditCost?: number;
  timeoutMs?: number;
}

const GenerateInputSchema = z
  .object({
    workspaceId: z.string().trim().min(1),
    organizationId: z.string().trim().min(1),
    channel: z.string().trim().min(1).max(64),
    locale: z.string().trim().min(2).max(24).optional(),
    prompt: z.string().trim().max(4000).optional(),
    count: z.number().int().min(1).max(5).default(3),
    preferredProvider: AiCopyProviderSchema.optional(),
    providerOrder: z.array(AiCopyProviderSchema).min(1).max(3).optional(),
    idempotencyKey: z.string().trim().min(1).max(160).optional(),
  })
  .passthrough();

function buildSystemPrompt(
  brandKit: BrandKitCopyContext | null | undefined,
  subject: SubjectCopyContext | null | undefined,
  channel: string,
  locale: string
): string {
  const lines = [
    brandKit?.aiSystemPromptTemplate?.trim() || 'You are an expert compliant brand copywriter generating social marketing posts.',
    `Channel: ${channel}. Locale: ${locale}.`,
  ];
  if (brandKit) {
    lines.push(`Brand: ${brandKit.brandName}. Tone: ${brandKit.tone ?? 'authoritative'}.`);
    if (brandKit.prohibitedClaims?.length) lines.push(`Never state prohibited claims: ${brandKit.prohibitedClaims.join(', ')}.`);
    if (brandKit.mandatoryDisclaimers?.length) lines.push(`Mandatory disclaimer: ${brandKit.mandatoryDisclaimers[0]}.`);
  }
  if (subject) {
    lines.push(`Subject: ${subject.title}.`);
    if (subject.complianceFacts?.length) lines.push(`Verified facts: ${subject.complianceFacts.join('; ')}.`);
  }
  lines.push('Respond strictly as JSON: {"variations":[{"headline":"...","body":"...","cta":"...","hashtags":["#..."]}]}.');
  return lines.join(' ');
}

function buildUserPrompt(input: GeneratePostVariationsInput, locale: string, count: number): string {
  const parts: string[] = [`Generate ${count} social post variation(s) for ${input.channel} in ${locale}.`];
  if (input.subject) {
    parts.push(`Offer: ${input.subject.title}`);
    if (input.subject.subtitle) parts.push(`Subtitle: ${input.subject.subtitle}`);
    if (input.subject.description) parts.push(`Details: ${input.subject.description}`);
  }
  if (input.prompt?.trim()) parts.push(`Brief: ${input.prompt.trim()}`);
  return parts.join('\n');
}

function parseVariationsPayload(rawText: string, fallbackHeadline: string): RawAiVariation[] {
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(rawText.trim());
  const cleaned = fenced ? fenced[1].trim() : rawText.trim();
  if (!cleaned) throw new AiStudioError(502, 'Provider returned empty content', 'EMPTY_AI_RESPONSE');

  try {
    const parsed = JSON.parse(cleaned) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as { variations?: unknown }).variations)
        ? (parsed as { variations: unknown[] }).variations
        : null;
    if (list && list.length > 0) {
      const normalized = list
        .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
        .map((rec) => ({
          headline: typeof rec.headline === 'string' ? rec.headline.trim() : fallbackHeadline,
          body: typeof rec.body === 'string' ? rec.body.trim() : '',
          cta: typeof rec.cta === 'string' ? rec.cta.trim() : '',
          hashtags: Array.isArray(rec.hashtags)
            ? rec.hashtags.filter((tag): tag is string => typeof tag === 'string' && tag.trim().length > 0)
            : [],
        }))
        .filter((v) => v.body.length > 0);
      if (normalized.length > 0) return normalized;
    }
  } catch {
    // Plain-text fallback below.
  }
  return [{ headline: fallbackHeadline, body: cleaned, cta: '', hashtags: [] }];
}

function createDefaultAdapters(fetchImpl: typeof fetch, timeoutMs: number): Record<AiCopyProvider, AiProviderAdapter> {
  return {
    async openai(req) {
      const apiKey = extractProviderApiKey('openai', req.secrets);
      const model = req.secrets.model?.trim() || 'gpt-4o-mini';
      const data = (await postProviderJson(
        fetchImpl, 'openai', 'https://api.openai.com/v1/chat/completions',
        { authorization: `Bearer ${apiKey}` },
        { model, temperature: 0.7, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: req.systemPrompt }, { role: 'user', content: req.prompt }] },
        req.secrets, timeoutMs
      )) as { choices?: Array<{ message?: { content?: string } }> };
      return { model, variations: parseVariationsPayload(data.choices?.[0]?.message?.content ?? '', 'Campaign Spotlight') };
    },
    async anthropic(req) {
      const apiKey = extractProviderApiKey('anthropic', req.secrets);
      const model = req.secrets.model?.trim() || 'claude-3-5-haiku-latest';
      const data = (await postProviderJson(
        fetchImpl, 'anthropic', 'https://api.anthropic.com/v1/messages',
        { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        { model, max_tokens: 1200, system: req.systemPrompt, messages: [{ role: 'user', content: req.prompt }] },
        req.secrets, timeoutMs
      )) as { content?: Array<{ type?: string; text?: string }> };
      const text = data.content?.find((block) => block.type === 'text')?.text ?? '';
      return { model, variations: parseVariationsPayload(text, 'Campaign Spotlight') };
    },
    async google_gemini(req) {
      const apiKey = extractProviderApiKey('google_gemini', req.secrets);
      const model = req.secrets.model?.trim() || 'gemini-2.0-flash';
      const data = (await postProviderJson(
        fetchImpl, 'google_gemini', `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        { 'x-goog-api-key': apiKey },
        { systemInstruction: { parts: [{ text: req.systemPrompt }] }, contents: [{ role: 'user', parts: [{ text: req.prompt }] }], generationConfig: { responseMimeType: 'application/json' } },
        req.secrets, timeoutMs
      )) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
      return { model, variations: parseVariationsPayload(data.candidates?.[0]?.content?.parts?.[0]?.text ?? '', 'Campaign Spotlight') };
    },
  };
}

export class UnifiedAIService {
  private readonly integrationsService: CredentialResolver;
  private readonly creditLedgerService: CreditLedgerLike;
  private readonly adapters: Record<AiCopyProvider, AiProviderAdapter>;
  private readonly copyCreditCost: number;

  constructor(options: UnifiedAIServiceOptions) {
    this.integrationsService = options.integrationsService;
    this.creditLedgerService = options.creditLedgerService;
    const defaults = createDefaultAdapters(options.fetchImpl ?? fetch, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    this.adapters = {
      openai: options.adapters?.openai ?? defaults.openai,
      anthropic: options.adapters?.anthropic ?? defaults.anthropic,
      google_gemini: options.adapters?.google_gemini ?? defaults.google_gemini,
    };
    this.copyCreditCost = options.copyCreditCost ?? DEFAULT_COPY_CREDITS;
  }

  async generatePostVariations(input: GeneratePostVariationsInput): Promise<GeneratedVariation> {
    const parsed = GenerateInputSchema.parse(input);
    const locale = parsed.locale ?? input.brandKit?.primaryLanguage ?? 'en-GB';
    const baseKey = parsed.idempotencyKey ?? `ai-copy:${randomUUID()}`;
    const order = Array.from(
      new Set([...(parsed.preferredProvider ? [parsed.preferredProvider] : []), ...(parsed.providerOrder ?? AI_COPY_PROVIDERS)])
    );

    const candidates: Array<{ provider: AiCopyProvider; creds: ResolvedProviderCredentials }> = [];
    const attempts: ProviderAttempt[] = [];
    for (const provider of order) {
      try {
        candidates.push({ provider, creds: await this.integrationsService.resolveProviderCredentials(parsed.workspaceId, provider) });
      } catch (err) {
        attempts.push({ provider, ok: false, error: redactApiSecrets(err instanceof Error ? err.message : 'Credentials unavailable') });
      }
    }
    if (candidates.length === 0) {
      throw new AiStudioError(503, 'No active AI copy provider configured for workspace', 'NO_AI_PROVIDER');
    }

    const systemPrompt = buildSystemPrompt(input.brandKit, input.subject, parsed.channel, locale);
    const userPrompt = buildUserPrompt(input, locale, parsed.count);
    const prohibitedClaims = input.brandKit?.prohibitedClaims ?? [];
    const complianceFacts = input.subject?.complianceFacts ?? [];
    const disclaimer = input.brandKit?.mandatoryDisclaimers?.[0];

    let activeReservation: { key: string; reservation: ReservationResult } | null = null;
    let settled = false;
    let insufficientCreditsErr: InsufficientCreditsError | null = null;
    let hasNonCreditFailure = false;
    const refundActive = async (reason: string): Promise<void> => {
      if (!activeReservation || settled || activeReservation.reservation.status === 'settled') return;
      const key = activeReservation.key;
      activeReservation = null;
      await this.creditLedgerService.refundReservation(key, reason, parsed.organizationId);
    };

    try {
      for (let i = 0; i < candidates.length; i++) {
        const { provider, creds } = candidates[i];
        try {
          if (!activeReservation || activeReservation.reservation.byokBypass !== creds.isByok) {
            if (activeReservation) await refundActive(`Switched to ${creds.isByok ? 'BYOK' : 'platform'} provider ${provider}`);
            const reservationKey = i === 0 ? baseKey : `${baseKey}:${provider}`;
            const reservation = await reserveCreditsAllowingRefundRetry(this.creditLedgerService, {
              organizationId: parsed.organizationId,
              workspaceId: parsed.workspaceId,
              idempotencyKey: reservationKey,
              amount: this.copyCreditCost,
              category: 'ai_copy',
              byokBypass: creds.isByok,
            });
            activeReservation = { key: reservation.idempotencyKey, reservation };
          }

          const response = await this.adapters[provider]({
            provider,
            workspaceId: parsed.workspaceId,
            channel: parsed.channel,
            locale,
            prompt: userPrompt,
            systemPrompt,
            count: parsed.count,
            secrets: { ...creds.secrets },
          });
          if (!response.variations?.length) {
            throw new AiStudioError(502, `Provider ${provider} returned zero variations`, 'EMPTY_VARIATIONS');
          }

          const auditedVariations: PostVariationItem[] = response.variations.slice(0, parsed.count).map((v) => {
            const audit = auditGeneratedCopy([v.headline, v.body, v.cta].filter(Boolean).join('\n'), {
              prohibitedClaims,
              complianceFacts,
              disclaimer,
            });
            return {
              headline: v.headline?.trim() || input.subject?.title || 'Campaign Post',
              body: v.body.trim(),
              cta: v.cta?.trim() || '',
              hashtags: [...(v.hashtags ?? [])],
              outputWithDisclaimer: audit.outputWithDisclaimer,
              isAiGenerated: true,
              claimAudit: audit,
            };
          });

          const passingVariations = auditedVariations.filter((v) => v.claimAudit.passed);
          if (passingVariations.length === 0) {
            const violations = Array.from(new Set(auditedVariations.flatMap((v) => v.claimAudit.violations)));
            throw new AiStudioError(
              422,
              `Generated copy violated brand prohibited claims: ${violations.join(', ')}`,
              'CLAIM_GUARD_BLOCKED'
            );
          }

          const matchedFacts = Array.from(new Set(passingVariations.flatMap((v) => v.claimAudit.matchedFacts)));
          const claimAudit: ClaimAuditResult = {
            passed: true,
            violations: [],
            matchedFacts,
            unmatchedFacts: complianceFacts.filter((f) => !matchedFacts.includes(f)),
            disclaimerAppended: passingVariations.some((v) => v.claimAudit.disclaimerAppended),
            outputWithDisclaimer: passingVariations[0].outputWithDisclaimer,
          };

          await this.creditLedgerService.settleReservation(activeReservation.key, parsed.organizationId);
          settled = true;
          attempts.push({ provider, ok: true });

          return {
            workspaceId: parsed.workspaceId,
            organizationId: parsed.organizationId,
            ...(input.subject?.id ? { subjectId: input.subject.id } : {}),
            channel: parsed.channel,
            locale,
            provider,
            model: response.model,
            isByok: creds.isByok,
            isAiGenerated: true,
            costCredits: activeReservation.reservation.reservedAmount,
            idempotencyKey: activeReservation.key,
            claimAudit,
            variations: passingVariations,
            attempts,
          };
        } catch (err) {
          if (err instanceof AiStudioError && err.code === 'CLAIM_GUARD_BLOCKED') {
            throw err;
          }
          if (err instanceof InsufficientCreditsError) {
            insufficientCreditsErr ??= err;
          } else {
            hasNonCreditFailure = true;
          }
          attempts.push({
            provider,
            ok: false,
            error: redactApiSecrets(err instanceof Error ? err.message : 'Execution failed', creds.secrets),
          });
        }
      }

      if (!hasNonCreditFailure && insufficientCreditsErr) {
        throw insufficientCreditsErr;
      }
      const summary = attempts.map((a) => `${a.provider}: ${a.error ?? 'failed'}`).join('; ');
      await refundActive(`AI copy generation failed across all providers: ${summary}`);
      throw new AiStudioError(502, `All AI copy providers failed: ${summary}`, 'AI_ALL_PROVIDERS_FAILED');
    } catch (err) {
      await refundActive(err instanceof Error ? redactApiSecrets(err.message) : 'AI copy generation aborted');
      throw err;
    }
  }
}
