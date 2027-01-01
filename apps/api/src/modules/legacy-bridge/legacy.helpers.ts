import { randomBytes } from 'node:crypto';

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const STANDARD_LEAD_FIELDS = new Set([
  'contact',
  'company',
  'brandName',
  'email',
  'phone',
  'budget',
  'systemInterest',
  'market',
  'value',
  'source',
  'location',
  'flag',
  'utm',
  'role',
  'brandAge',
  'brandDesc',
  'holdingBack',
  'heardAbout',
  'status',
  'notes',
]);

const PROTECTED_LEAD_FIELDS = new Set(['id', 'workspaceId', 'organizationId', 'responseStatus', 'leadScore']);

const BUDGET_UNIT_MULTIPLIERS: Record<string, number> = {
  k: 1_000,
  l: 100_000,
  lakh: 100_000,
  lakhs: 100_000,
  m: 1_000_000,
  mn: 1_000_000,
  million: 1_000_000,
  cr: 10_000_000,
  crore: 10_000_000,
  crores: 10_000_000,
};

export function generateLegacyId(prefix: string, now: Date = new Date()): string {
  return `${prefix}-${now.getTime()}-${randomBytes(3).toString('hex')}`;
}

export function generateFormToken(): string {
  return randomBytes(16).toString('hex');
}

/**
 * Derives numeric deal value from budget strings (e.g. $50k -> 50000, $100k -> 100000, $250k -> 250000, $500k -> 500000).
 */
export function deriveLeadValueFromBudget(budget: unknown): number | undefined {
  if (typeof budget !== 'string' || budget.trim().length === 0) {
    return undefined;
  }

  const tokenPattern = /(\d[\d,]*(?:\.\d+)?)\s*(crores?|cr|lakhs?|l|million|mn|m|k)?(?=$|[^a-zA-Z0-9])/gi;
  let maxAmount: number | null = null;

  for (const match of budget.matchAll(tokenPattern)) {
    const rawNum = match[1]?.replace(/,/g, '');
    if (!rawNum) continue;
    const base = Number(rawNum);
    if (!Number.isFinite(base)) continue;
    const unitKey = match[2]?.toLowerCase();
    const multiplier = unitKey ? (BUDGET_UNIT_MULTIPLIERS[unitKey] ?? 1) : 1;
    const total = base * multiplier;
    if (Number.isFinite(total) && (maxAmount === null || total > maxAmount)) {
      maxAmount = total;
    }
  }

  if (maxAmount === null) return undefined;
  if (maxAmount >= 500_000) return 500_000;
  if (maxAmount >= 250_000) return 250_000;
  if (maxAmount >= 100_000) return 100_000;
  if (maxAmount >= 50_000) return 50_000;
  return Math.round(maxAmount);
}

/**
 * Applies form linkedRecord.mapping answers onto a lead patch and customFields safely.
 */
export function buildLeadUpdateFromSubmission(params: {
  existingLead: Record<string, unknown>;
  answers: Record<string, unknown>;
  mapping?: Record<string, string>;
}): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  const existingCustom =
    typeof params.existingLead.customFields === 'object' && params.existingLead.customFields !== null
      ? { ...(params.existingLead.customFields as Record<string, unknown>) }
      : {};

  let customChanged = false;

  if (params.mapping) {
    for (const [answerKey, targetField] of Object.entries(params.mapping)) {
      if (
        DANGEROUS_KEYS.has(answerKey) ||
        DANGEROUS_KEYS.has(targetField) ||
        PROTECTED_LEAD_FIELDS.has(targetField)
      ) {
        continue;
      }
      const val = params.answers[answerKey];
      if (val === undefined) continue;

      if (STANDARD_LEAD_FIELDS.has(targetField)) {
        patch[targetField] = val;
      } else {
        existingCustom[targetField] = val;
        customChanged = true;
      }
    }
  }

  if (customChanged) {
    patch.customFields = existingCustom;
  }

  const effectiveBudget = patch.budget ?? params.answers.budget ?? params.existingLead.budget;
  if (patch.value === undefined) {
    const derivedValue = deriveLeadValueFromBudget(effectiveBudget);
    if (derivedValue !== undefined) {
      patch.value = derivedValue;
    }
  }

  return patch;
}

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly maxBuckets: number;
  private readonly now: () => number;
  private lastSweepAt: number;

  constructor(options: {
    maxRequests: number;
    windowMs: number;
    maxBuckets?: number;
    now?: () => number;
  }) {
    this.maxRequests = options.maxRequests;
    this.windowMs = options.windowMs;
    this.maxBuckets = Math.max(1, options.maxBuckets ?? 10_000);
    this.now = options.now ?? (() => Date.now());
    this.lastSweepAt = this.now();
  }

  get size(): number {
    return this.buckets.size;
  }

  consume(key: string): boolean {
    const current = this.now();
    const cutoff = current - this.windowMs;

    if (
      current < this.lastSweepAt ||
      current - this.lastSweepAt >= this.windowMs ||
      (!this.buckets.has(key) && this.buckets.size >= this.maxBuckets)
    ) {
      this.sweepExpired(cutoff, current);
    }

    const hadKey = this.buckets.has(key);
    const existing = this.buckets.get(key);
    const timestamps = existing ? existing.filter((ts) => ts > cutoff) : [];

    if (hadKey && timestamps.length === 0) {
      this.buckets.delete(key);
    }

    if (timestamps.length >= this.maxRequests) {
      if (timestamps.length > 0) {
        this.buckets.delete(key);
        this.buckets.set(key, timestamps);
      }
      return false;
    }

    if (!this.buckets.has(key)) {
      while (this.buckets.size >= this.maxBuckets) {
        const oldestKey = this.buckets.keys().next().value;
        if (oldestKey === undefined) break;
        this.buckets.delete(oldestKey);
      }
    }

    timestamps.push(current);
    this.buckets.delete(key);
    this.buckets.set(key, timestamps);
    return true;
  }

  private sweepExpired(cutoff: number, current: number): void {
    for (const [bucketKey, timestamps] of this.buckets.entries()) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        this.buckets.delete(bucketKey);
      } else if (active.length !== timestamps.length) {
        this.buckets.set(bucketKey, active);
      }
    }
    this.lastSweepAt = current;
  }
}
