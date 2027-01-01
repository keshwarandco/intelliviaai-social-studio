export interface LegacyLeadScoreInput {
  systemInterest?: string | null;
  budget?: string | null;
  responseStatus?: string | null;
  source?: string | null;
  submittedAt?: string | Date | null;
}

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

const SERVICE_INTEREST_SCORES = new Map<string, number>([
  ['Full Brand Control System', 25],
  ['Brand Identity System', 20],
  ['Brand Presence', 15],
  ['Performance & Growth', 15],
  ['Custom Requirement', 10],
]);

const BUDGET_UNIT_MULTIPLIERS = new Map<string, number>([
  ['k', 1_000],
  ['l', 100_000],
  ['lakh', 100_000],
  ['lakhs', 100_000],
  ['m', 1_000_000],
  ['mn', 1_000_000],
  ['million', 1_000_000],
  ['cr', 10_000_000],
  ['crore', 10_000_000],
  ['crores', 10_000_000],
]);

function parseMaxBudgetAmount(budget: string): number | null {
  const tokenPattern = /(\d[\d,]*(?:\.\d+)?)\s*(crores?|cr|lakhs?|l|million|mn|m|k)?(?=$|[^a-zA-Z0-9])/gi;
  let maxAmount: number | null = null;

  for (const match of budget.matchAll(tokenPattern)) {
    const rawNum = match[1]?.replace(/,/g, '');
    if (!rawNum) continue;

    const base = Number(rawNum);
    if (!Number.isFinite(base)) continue;

    const unitKey = match[2]?.toLowerCase();
    const multiplier = unitKey ? (BUDGET_UNIT_MULTIPLIERS.get(unitKey) ?? 1) : 1;
    const total = base * multiplier;

    if (Number.isFinite(total) && (maxAmount === null || total > maxAmount)) {
      maxAmount = total;
    }
  }

  return maxAmount;
}

function scoreBudget(budget?: string | null): number {
  if (!budget) return 5;
  const amount = parseMaxBudgetAmount(budget);
  if (amount === null) return 5;

  if (amount >= 500_000) return 25;
  if (amount >= 250_000) return 20;
  if (amount >= 100_000) return 15;
  if (amount >= 50_000) return 10;
  return 5;
}

function scoreResponseStatus(status?: string | null): number {
  if (status === 'Responded') return 20;
  if (status === 'Form Sent') return 8;
  return 0;
}

function scoreSource(source?: string | null): number {
  if (!source) return 5;
  const normalized = source.toLowerCase();
  if (normalized.includes('referral')) return 15;
  if (normalized.includes('organic') || normalized.includes('search')) return 12;
  if (normalized.includes('instagram') || normalized.includes('social')) return 8;
  return 5;
}

function scoreRecency(submittedAt?: string | Date | null, now: Date = new Date()): number {
  if (!submittedAt) return 0;
  const submittedMs = submittedAt instanceof Date ? submittedAt.getTime() : Date.parse(submittedAt);
  if (Number.isNaN(submittedMs)) return 0;

  const ageMs = Math.max(0, now.getTime() - submittedMs);
  if (ageMs < ONE_DAY_MS) return 15;
  if (ageMs < 3 * ONE_DAY_MS) return 10;
  if (ageMs < 7 * ONE_DAY_MS) return 5;
  return 0;
}

/**
 * Computes the 0-100 legacy Intellivia lead score preserving intellivia-api/server.js weights.
 */
export function computeLegacyLeadScore(lead: LegacyLeadScoreInput, now: Date = new Date()): number {
  const interestScore = (lead.systemInterest ? SERVICE_INTEREST_SCORES.get(lead.systemInterest) : undefined) ?? 5;
  const total =
    interestScore +
    scoreBudget(lead.budget) +
    scoreResponseStatus(lead.responseStatus) +
    scoreSource(lead.source) +
    scoreRecency(lead.submittedAt, now);

  return Math.min(100, Math.max(0, total));
}
