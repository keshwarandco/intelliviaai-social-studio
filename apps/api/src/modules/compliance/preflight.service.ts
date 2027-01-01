import {
  DIRECT_CHANNELS,
  TARGET_COUNTRIES,
  getRegulationProfile,
  type DirectChannel,
  type QuietHoursWindow,
  type TargetCountry,
} from '@intellivia/shared';

export interface WorkspaceComplianceConfig {
  country: TargetCountry;
  dltEntityId?: string;
  a2p10dlcApproved?: boolean;
  emailDkimVerified?: boolean;
  physicalAddress?: string;
}

export interface ContactComplianceState {
  country: TargetCountry;
  timezone?: string;
  smsOptIn?: boolean;
  emailOptIn?: boolean;
  whatsappOptIn?: boolean;
  rcsOptIn?: boolean;
  webPushOptIn?: boolean;
  suppressedChannels?: readonly DirectChannel[];
  caslConsentType?: 'express' | 'implied';
  caslConsentedAt?: Date;
  isErased?: boolean;
}

export interface ComplianceDecision {
  allowed: boolean;
  code?: string;
  deferUntilUtc?: Date;
  reason?: string;
}

interface LocalDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const TARGET_COUNTRY_SET = new Set<string>(TARGET_COUNTRIES);
const DIRECT_CHANNEL_SET = new Set<string>(DIRECT_CHANNELS);

const ONE_HOUR_MS = 3_600_000;
const ONE_MINUTE_MS = 60_000;
const DEFAULT_CASL_IMPLIED_MONTHS = 24;

/**
 * Validates that a string is a non-empty, recognized IANA timezone identifier.
 */
export function isValidIanaTimeZone(timeZone: string | undefined | null): timeZone is string {
  if (typeof timeZone !== 'string') {
    return false;
  }
  const trimmed = timeZone.trim();
  if (trimmed.length === 0) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

/**
 * Adds calendar months in UTC, clamping end-of-month dates (e.g., Feb 29 -> Feb 28).
 */
export function addMonthsUtc(date: Date, months: number): Date {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const rawMonth = month + months;
  const targetYear = year + Math.floor(rawMonth / 12);
  const targetMonth = ((rawMonth % 12) + 12) % 12;
  const maxDayInTarget = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();

  return new Date(
    Date.UTC(
      targetYear,
      targetMonth,
      Math.min(day, maxDayInTarget),
      date.getUTCHours(),
      date.getUTCMinutes(),
      date.getUTCSeconds(),
      date.getUTCMilliseconds()
    )
  );
}

function getLocalDateParts(date: Date, timeZone: string): LocalDateParts {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  const parts = formatter.formatToParts(date);
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;

  for (const part of parts) {
    if (part.type === 'year') year = Number(part.value);
    else if (part.type === 'month') month = Number(part.value);
    else if (part.type === 'day') day = Number(part.value);
    else if (part.type === 'hour') hour = Number(part.value);
    else if (part.type === 'minute') minute = Number(part.value);
    else if (part.type === 'second') second = Number(part.value);
  }

  if (hour === 24) {
    hour = 0;
  }

  return { year, month, day, hour, minute, second };
}

function getTimeZoneOffsetMs(utcMs: number, timeZone: string): number {
  const truncatedMs = Math.floor(utcMs / 1000) * 1000;
  const p = getLocalDateParts(new Date(truncatedMs), timeZone);
  const localAsUtcMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return localAsUtcMs - truncatedMs;
}

function isWithinAllowedHours(localHour: number, quietHours: QuietHoursWindow): boolean {
  if (quietHours.startHour < quietHours.endHour) {
    return localHour >= quietHours.startHour && localHour < quietHours.endHour;
  }
  if (quietHours.startHour > quietHours.endHour) {
    return localHour >= quietHours.startHour || localHour < quietHours.endHour;
  }
  return false;
}

/**
 * Computes the earliest UTC instant strictly after `nowUtc` when the recipient's
 * local wall clock enters the allowed sending window (`quietHours.startHour:00`),
 * converging across DST transitions and non-integer timezone offsets.
 */
function computeNextAllowedUtc(
  nowUtc: Date,
  timeZone: string,
  quietHours: QuietHoursWindow
): Date {
  const local = getLocalDateParts(nowUtc, timeZone);
  const dayOffset =
    quietHours.startHour < quietHours.endHour && local.hour >= quietHours.endHour ? 1 : 0;

  const targetWallAsUtcMs = Date.UTC(
    local.year,
    local.month - 1,
    local.day + dayOffset,
    quietHours.startHour,
    0,
    0
  );

  let candidateMs = targetWallAsUtcMs - getTimeZoneOffsetMs(targetWallAsUtcMs, timeZone);
  for (let i = 0; i < 3; i += 1) {
    const refined = targetWallAsUtcMs - getTimeZoneOffsetMs(candidateMs, timeZone);
    if (refined === candidateMs) {
      break;
    }
    candidateMs = refined;
  }

  // On fall-back DST days where startHour occurs twice, prefer the earliest instant strictly after nowUtc.
  const earlierCandidateMs = candidateMs - ONE_HOUR_MS;
  if (earlierCandidateMs > nowUtc.getTime()) {
    const earlierLocal = getLocalDateParts(new Date(earlierCandidateMs), timeZone);
    if (earlierLocal.hour === quietHours.startHour && earlierLocal.minute === 0) {
      candidateMs = earlierCandidateMs;
    }
  }

  // Guard against spring-forward gaps or clock skew so returned instant is strictly allowed and in the future.
  const maxSteps = 36 * 60;
  let steps = 0;
  while (
    (candidateMs <= nowUtc.getTime() ||
      !isWithinAllowedHours(getLocalDateParts(new Date(candidateMs), timeZone).hour, quietHours)) &&
    steps < maxSteps
  ) {
    candidateMs += ONE_MINUTE_MS;
    steps += 1;
  }

  return new Date(candidateMs);
}

function hasChannelOptIn(contact: ContactComplianceState, channel: DirectChannel): boolean {
  switch (channel) {
    case 'sms':
      return contact.smsOptIn === true;
    case 'email':
      return contact.emailOptIn === true;
    case 'whatsapp':
      return contact.whatsappOptIn === true;
    case 'rcs':
      return contact.rcsOptIn === true;
    case 'web_push':
      return contact.webPushOptIn === true;
  }
}

/**
 * Evaluates 7-market regulatory, suppression, consent, sender-registration,
 * and recipient-local quiet-hour rules before any direct outbound message send.
 */
export function checkRecipientCompliance(input: {
  workspace: WorkspaceComplianceConfig;
  contact: ContactComplianceState;
  channel: DirectChannel;
  nowUtc: Date;
  dltTemplateId?: string;
}): ComplianceDecision {
  const { workspace, contact, channel, nowUtc, dltTemplateId } = input;

  if (!(nowUtc instanceof Date) || !Number.isFinite(nowUtc.getTime())) {
    return {
      allowed: false,
      code: 'INVALID_TIMESTAMP',
      reason: 'nowUtc must be a valid Date instance',
    };
  }

  if (!TARGET_COUNTRY_SET.has(contact.country)) {
    return {
      allowed: false,
      code: 'UNSUPPORTED_COUNTRY',
      reason: `Unsupported recipient country: ${String(contact.country)}`,
    };
  }

  if (!DIRECT_CHANNEL_SET.has(channel)) {
    return {
      allowed: false,
      code: 'UNSUPPORTED_CHANNEL',
      reason: `Unsupported direct channel: ${String(channel)}`,
    };
  }

  if (contact.isErased === true) {
    return {
      allowed: false,
      code: 'CONTACT_ERASED',
      reason: 'Contact has been anonymized via DSAR erasure',
    };
  }

  if (contact.suppressedChannels?.includes(channel)) {
    return {
      allowed: false,
      code: 'CHANNEL_SUPPRESSED',
      reason: `Recipient is suppressed on channel ${channel}`,
    };
  }

  if (!isValidIanaTimeZone(contact.timezone)) {
    return {
      allowed: false,
      code: 'MISSING_RECIPIENT_TIMEZONE',
      reason: 'Recipient timezone is missing or not a valid IANA timezone',
    };
  }

  const recipientTz = contact.timezone.trim();
  const profile = getRegulationProfile(contact.country);

  if (!hasChannelOptIn(contact, channel)) {
    return {
      allowed: false,
      code: 'MISSING_OPT_IN',
      reason: `Recipient has not opted in to ${channel}`,
    };
  }

  if (profile.consentModel === 'CASL' && contact.caslConsentType === 'implied') {
    const expiryMonths = profile.caslImpliedExpiryMonths ?? DEFAULT_CASL_IMPLIED_MONTHS;
    if (
      !(contact.caslConsentedAt instanceof Date) ||
      !Number.isFinite(contact.caslConsentedAt.getTime())
    ) {
      return {
        allowed: false,
        code: 'CASL_IMPLIED_EXPIRED',
        reason: 'CASL implied consent timestamp is missing or invalid',
      };
    }
    const expiresAt = addMonthsUtc(contact.caslConsentedAt, expiryMonths);
    if (nowUtc.getTime() >= expiresAt.getTime()) {
      return {
        allowed: false,
        code: 'CASL_IMPLIED_EXPIRED',
        reason: `CASL implied consent expired after ${expiryMonths} months`,
      };
    }
  }

  if (channel === 'sms') {
    if (profile.requiresDltSms) {
      if (!workspace.dltEntityId || workspace.dltEntityId.trim().length === 0) {
        return {
          allowed: false,
          code: 'MISSING_DLT_ENTITY_ID',
          reason: 'India SMS requires a registered TRAI DLT entity ID',
        };
      }
      if (!dltTemplateId || dltTemplateId.trim().length === 0) {
        return {
          allowed: false,
          code: 'MISSING_DLT_TEMPLATE_ID',
          reason: 'India SMS requires an approved TRAI DLT template ID',
        };
      }
    }

    if (profile.requiresA2p10Dlc && workspace.a2p10dlcApproved !== true) {
      return {
        allowed: false,
        code: 'MISSING_A2P_10DLC',
        reason: `${profile.country} SMS requires approved A2P 10DLC registration`,
      };
    }
  }

  if (channel === 'email') {
    if (workspace.emailDkimVerified !== true) {
      return {
        allowed: false,
        code: 'EMAIL_DKIM_UNVERIFIED',
        reason: 'Email sending requires verified DKIM domain authentication',
      };
    }
    if (
      profile.requiresPhysicalAddressInEmail &&
      workspace.physicalAddress !== undefined &&
      workspace.physicalAddress.trim().length === 0
    ) {
      return {
        allowed: false,
        code: 'MISSING_PHYSICAL_ADDRESS',
        reason: `${profile.country} email compliance requires a physical mailing address`,
      };
    }
  }

  const localNow = getLocalDateParts(nowUtc, recipientTz);
  if (!isWithinAllowedHours(localNow.hour, profile.quietHours)) {
    const deferUntilUtc = computeNextAllowedUtc(nowUtc, recipientTz, profile.quietHours);
    return {
      allowed: false,
      code: 'QUIET_HOURS_DEFERRED',
      deferUntilUtc,
      reason: `Outside ${profile.country} quiet hours (${profile.quietHours.startHour}:00-${profile.quietHours.endHour}:00 ${recipientTz})`,
    };
  }

  return { allowed: true };
}
