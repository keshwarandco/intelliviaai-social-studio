import { randomUUID } from 'node:crypto';
import type { CreditLedgerService, ReservationParams, ReservationResult } from '../billing/credit-ledger.service.js';
import { redactSecretValues } from '../integrations/vault-crypto.js';

export type CreditLedgerLike = Pick<
  CreditLedgerService,
  'reserveCredits' | 'settleReservation' | 'refundReservation'
>;

export class AiStudioError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, message: string, code = 'AI_STUDIO_ERROR') {
    super(message);
    this.name = 'AiStudioError';
    this.statusCode = statusCode;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface ClaimAuditRules {
  prohibitedClaims: string[];
  complianceFacts: string[];
  disclaimer?: string;
}

export interface ClaimAuditResult {
  passed: boolean;
  violations: string[];
  matchedFacts: string[];
  unmatchedFacts: string[];
  disclaimerAppended: boolean;
  outputWithDisclaimer: string;
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function dedupeTrimmed(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

/**
 * Audits AI-generated copy against workspace prohibited claims and verified compliance facts,
 * appending the mandatory disclaimer once when not already present.
 */
export function auditGeneratedCopy(text: string, rules: ClaimAuditRules): ClaimAuditResult {
  const normalizedText = text.trim();
  const prohibitedClaims = dedupeTrimmed(rules.prohibitedClaims);
  const complianceFacts = dedupeTrimmed(rules.complianceFacts);

  const violations: string[] = [];
  for (const claim of prohibitedClaims) {
    if (new RegExp(escapeRegExp(claim), 'i').test(normalizedText)) {
      violations.push(claim);
    }
  }

  const matchedFacts: string[] = [];
  const unmatchedFacts: string[] = [];
  for (const fact of complianceFacts) {
    if (new RegExp(escapeRegExp(fact), 'i').test(normalizedText)) {
      matchedFacts.push(fact);
    } else {
      unmatchedFacts.push(fact);
    }
  }

  const trimmedDisclaimer = rules.disclaimer?.trim() ?? '';
  let outputWithDisclaimer = normalizedText;
  let disclaimerAppended = false;

  if (trimmedDisclaimer.length > 0 && !new RegExp(escapeRegExp(trimmedDisclaimer), 'i').test(normalizedText)) {
    outputWithDisclaimer =
      normalizedText.length > 0 ? `${normalizedText}\n\n${trimmedDisclaimer}` : trimmedDisclaimer;
    disclaimerAppended = true;
  }

  return {
    passed: violations.length === 0,
    violations,
    matchedFacts,
    unmatchedFacts,
    disclaimerAppended,
    outputWithDisclaimer,
  };
}

/**
 * Scrubs explicit secret values and common LLM API key prefixes from error messages.
 */
export function redactApiSecrets(message: string, secrets?: Record<string, string>): string {
  let scrubbed = secrets ? redactSecretValues(message, secrets) : message;
  scrubbed = scrubbed
    .replace(/\b(sk-[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{8,})\b/g, '[REDACTED]')
    .replace(/\b(Bearer\s+)[A-Za-z0-9._-]{8,}/gi, '$1[REDACTED]');
  return scrubbed.slice(0, 500);
}

export function extractProviderApiKey(provider: string, secrets: Record<string, string>): string {
  const key = secrets.apiKey ?? secrets.api_key ?? secrets.token ?? secrets.key;
  if (!key || key.trim().length === 0) {
    throw new AiStudioError(503, `Missing API key for provider ${provider}`, 'MISSING_CREDENTIALS');
  }
  return key.trim();
}

/**
 * Reserves credits under the caller's idempotencyKey, allocating a fresh `:retry:<suffix>` key
 * when the original reservation was already refunded after a transient failure.
 */
export async function reserveCreditsAllowingRefundRetry(
  creditLedgerService: CreditLedgerLike,
  params: ReservationParams
): Promise<ReservationResult> {
  const reservation = await creditLedgerService.reserveCredits(params);
  if (reservation.status !== 'refunded') {
    return reservation;
  }
  return creditLedgerService.reserveCredits({
    ...params,
    idempotencyKey: `${params.idempotencyKey}:retry:${randomUUID().slice(0, 8)}`,
  });
}

export async function postProviderJson(
  fetchImpl: typeof fetch,
  provider: string,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  secrets: Record<string, string>,
  timeoutMs: number
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Network error';
    throw new AiStudioError(
      502,
      `Provider ${provider} request failed: ${redactApiSecrets(message, secrets)}`,
      'AI_PROVIDER_NETWORK_ERROR'
    );
  }

  if (!response.ok) {
    const rawErr = await response.text().catch(() => '');
    throw new AiStudioError(
      502,
      `Provider ${provider} returned ${response.status}: ${redactApiSecrets(rawErr || response.statusText, secrets)}`,
      'AI_PROVIDER_HTTP_ERROR'
    );
  }

  return response.json();
}
