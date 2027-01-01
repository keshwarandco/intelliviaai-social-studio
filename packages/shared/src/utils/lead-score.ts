export interface LegacyLeadScoreInput {
  systemInterest?: string | null;
  budget?: string | null;
  responseStatus?: string | null;
  source?: string | null;
  submittedAt?: string | Date | null;
}

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

const SERVICE_INTEREST_SCORES: Record<string, number> = {
  'Full Brand Control System': 25,
  'Brand Identity System': 20,
  'Brand Presence': 15,
  'Performance & Growth': 15,
  'Custom Requirement': 10,
};

function scoreBudget(budget?: string | null): number {
  if (!budget) return 5;
  const normalized = budget.toLowerCase();
  if (normalized.includes('500,000') || normalized.includes('500k')) return 25;
  if (normalized.includes('250,000') || normalized.includes('250k')) return 20;
  if (normalized.includes('100,000') || normalized.includes('100k')) return 15;
  if (normalized.includes('50,000') || normalized.includes('50k')) return 10;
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
  const interestScore = (lead.systemInterest && SERVICE_INTEREST_SCORES[lead.systemInterest]) || 5;
  const total =
    interestScore +
    scoreBudget(lead.budget) +
    scoreResponseStatus(lead.responseStatus) +
    scoreSource(lead.source) +
    scoreRecency(lead.submittedAt, now);

  return Math.min(100, Math.max(0, total));
}
