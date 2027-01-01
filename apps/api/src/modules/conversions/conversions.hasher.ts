import { createHash } from 'node:crypto';
import type { SupportedCurrency } from '@intellivia/shared';
import type { HashedUserDataDoc } from '../../models/conversion-event.model.js';

export interface HashPiiForCapiInput {
  email?: string;
  phone?: string;
  firstName?: string;
  lastName?: string;
  country?: string;
  fbp?: string;
  fbc?: string;
  gclid?: string;
  eventSourceUrl?: string;
  valueMinor?: number;
  currency?: SupportedCurrency;
  eventName?: string;
  eventTimeUnix?: number;
}

export interface HashedCapiResult extends HashedUserDataDoc {
  fbp?: string;
  fbc?: string;
  gclid?: string;
  eventSourceUrl?: string;
  valueMinor?: number;
  currency?: SupportedCurrency;
  eventName?: string;
  eventTimeUnix?: number;
}

function sha256Hex(normalized: string): string {
  return createHash('sha256').update(normalized, 'utf8').digest('hex');
}

function normalizeEmail(raw?: string): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const normalized = raw.trim().toLowerCase();
  if (!normalized || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    return undefined;
  }
  return normalized;
}

function normalizePhoneDigits(raw?: string): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 5 || digits.length > 15 || /^0+$/.test(digits)) {
    return undefined;
  }
  return digits;
}

function normalizeAlphaName(raw?: string): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const normalized = raw.trim().toLowerCase().replace(/[^\p{L}]/gu, '');
  return normalized.length > 0 ? normalized : undefined;
}

function normalizeCountryCode(raw?: string): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const normalized = raw.trim().toLowerCase();
  return /^[a-z]{2}$/.test(normalized) ? normalized : undefined;
}

function cleanOptionalString(raw?: string): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Normalizes and SHA-256 hashes PII fields (`email`, `phone`, `firstName`, `lastName`, `country`)
 * for Meta CAPI and Google Enhanced Conversions, omitting empty/invalid inputs and returning
 * ONLY hashed fields plus safe non-PII attribution parameters.
 */
export function hashPiiForCapi(input: HashPiiForCapiInput): HashedCapiResult {
  const result: HashedCapiResult = {};

  const email = normalizeEmail(input.email);
  if (email) result.em = sha256Hex(email);

  const phone = normalizePhoneDigits(input.phone);
  if (phone) result.ph = sha256Hex(phone);

  const firstName = normalizeAlphaName(input.firstName);
  if (firstName) result.fn = sha256Hex(firstName);

  const lastName = normalizeAlphaName(input.lastName);
  if (lastName) result.ln = sha256Hex(lastName);

  const country = normalizeCountryCode(input.country);
  if (country) result.country = sha256Hex(country);

  const fbp = cleanOptionalString(input.fbp);
  if (fbp) result.fbp = fbp;

  const fbc = cleanOptionalString(input.fbc);
  if (fbc) result.fbc = fbc;

  const gclid = cleanOptionalString(input.gclid);
  if (gclid) result.gclid = gclid;

  const eventSourceUrl = cleanOptionalString(input.eventSourceUrl);
  if (eventSourceUrl) result.eventSourceUrl = eventSourceUrl;

  if (typeof input.valueMinor === 'number' && Number.isInteger(input.valueMinor) && input.valueMinor >= 0) {
    result.valueMinor = input.valueMinor;
  }

  if (input.currency) {
    result.currency = input.currency;
  }

  const eventName = cleanOptionalString(input.eventName);
  if (eventName) result.eventName = eventName;

  if (typeof input.eventTimeUnix === 'number' && Number.isInteger(input.eventTimeUnix) && input.eventTimeUnix > 0) {
    result.eventTimeUnix = input.eventTimeUnix;
  }

  return result;
}

/**
 * Extracts only defined SHA-256 hashed user data fields (`em`, `ph`, `fn`, `ln`, `country`).
 */
export function extractHashedUserData(hashed: HashedCapiResult): HashedUserDataDoc {
  const userData: HashedUserDataDoc = {};
  if (hashed.em) userData.em = hashed.em;
  if (hashed.ph) userData.ph = hashed.ph;
  if (hashed.fn) userData.fn = hashed.fn;
  if (hashed.ln) userData.ln = hashed.ln;
  if (hashed.country) userData.country = hashed.country;
  return userData;
}
