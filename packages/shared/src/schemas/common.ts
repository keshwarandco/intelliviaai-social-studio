import { z } from 'zod';

const RESERVED_LOCAL_SUFFIXES = [
  '.localhost',
  '.local',
  '.localdomain',
  '.internal',
  '.arpa',
  '.lan',
  '.home',
  '.corp',
  '.intranet',
] as const;

/**
 * Validates that a hostname is a syntactically valid public DNS name,
 * rejecting IPv4/IPv6 literals, localhost, reserved/internal suffixes,
 * single-label hosts, and control/URL delimiter characters.
 */
export function isPublicHostname(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase();
  if (!host || host.length > 253) return false;
  if (/[\s\x00-\x1f\x7f:/\\?#@[\]]/.test(host)) return false;
  if (host === 'localhost') return false;
  if (RESERVED_LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return false;
  }
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    return false;
  }

  const labels = host.split('.');
  if (labels.length < 2) return false;

  for (const label of labels) {
    if (label.length < 1 || label.length > 63) return false;
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) return false;
  }

  const tld = labels[labels.length - 1] ?? '';
  return /^[a-z]{2,63}$/.test(tld) || /^xn--[a-z0-9]{2,59}$/.test(tld);
}

/**
 * Validates URLs strictly restricted to http: and https: protocols.
 */
export const httpUrlSchema = z
  .string()
  .trim()
  .url()
  .max(2048)
  .refine((value) => {
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'URL must use http or https protocol');

/**
 * Validates outbound push/webhook URLs restricted to public HTTPS hosts
 * without embedded credentials, IP literals, or loopback/internal hostnames.
 */
export const httpsPublicUrlSchema = z
  .string()
  .trim()
  .url()
  .max(2048)
  .refine((value) => {
    try {
      const parsed = new URL(value);
      if (parsed.protocol !== 'https:') return false;
      if (parsed.username || parsed.password) return false;
      return isPublicHostname(parsed.hostname);
    } catch {
      return false;
    }
  }, 'URL must be a public https URL without credentials, IP literals, or internal hosts');
