import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { WebPushSubscribeSchema } from '@intellivia/shared';
import type { DnsLookupFn } from '../journeys/journeys.ssrf.js';
import { assertSafeExternalUrl } from './seo.publishers.js';
import {
  SeoError,
  type SeoStore,
  type StoredWebPushSubscription,
} from './seo.types.js';

const PublicWebPushContextSchema = z.object({
  workspaceSlug: z.string().trim().toLowerCase().min(1).max(100).optional(),
  funnelSlug: z.string().trim().toLowerCase().min(1).max(120).optional(),
  contactToken: z.string().trim().min(1).max(512).optional(),
});

const DEFAULT_CONTACT_TOKEN_TTL_SECONDS = 3600;

/**
 * Signs a short-lived HMAC-SHA256 token binding `workspaceId` and `contactId`
 * for authenticated contact linking on the public `web-push/subscribe` endpoint.
 */
export function createContactLinkToken(params: {
  workspaceId: string;
  contactId: string;
  secret: string;
  ttlSeconds?: number;
  nowMs?: number;
}): string {
  const secret = params.secret.trim();
  if (!secret) {
    throw new SeoError(500, 'Contact link signing secret is not configured', 'CONTACT_TOKEN_UNCONFIGURED');
  }
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const exp = nowSec + Math.max(60, Math.floor(params.ttlSeconds ?? DEFAULT_CONTACT_TOKEN_TTL_SECONDS));
  const payload = Buffer.from(
    JSON.stringify({ w: params.workspaceId, c: params.contactId, exp }),
    'utf8'
  ).toString('base64url');
  const sig = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

/**
 * Verifies an HMAC-SHA256 `contactToken` in constant time, failing closed on
 * expired, tampered, or cross-workspace/cross-contact tokens.
 */
export function verifyContactLinkToken(params: {
  token: string;
  workspaceId: string;
  contactId: string;
  secret: string;
  nowMs?: number;
}): boolean {
  const secret = params.secret.trim();
  if (!secret || !params.token) return false;
  const parts = params.token.trim().split('.');
  if (parts.length !== 2) return false;
  const [payloadB64, providedSig] = parts as [string, string];
  if (!payloadB64 || !providedSig) return false;

  const expectedSig = createHmac('sha256', secret).update(payloadB64).digest('base64url');
  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      w?: unknown;
      c?: unknown;
      exp?: unknown;
    };
    const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
    return (
      parsed.w === params.workspaceId &&
      parsed.c === params.contactId &&
      typeof parsed.exp === 'number' &&
      Number.isFinite(parsed.exp) &&
      parsed.exp >= nowSec
    );
  } catch {
    return false;
  }
}

export async function subscribeWorkspaceWebPush(
  deps: {
    store: SeoStore;
    dnsLookup?: DnsLookupFn;
    contactLinkSecret?: string;
    onWebPushSubscribed?: (sub: StoredWebPushSubscription) => Promise<void> | void;
    now: () => Date;
  },
  params: {
    rawInput: unknown;
    headerContactToken?: string;
    ipAddress?: string;
    userAgent?: string;
  }
): Promise<StoredWebPushSubscription> {
  if (
    params.rawInput &&
    typeof params.rawInput === 'object' &&
    !Array.isArray(params.rawInput) &&
    Object.prototype.hasOwnProperty.call(params.rawInput, 'workspaceId')
  ) {
    throw new SeoError(
      400,
      'Unauthenticated workspaceId is not accepted; provide workspaceSlug or funnelSlug',
      'UNTRUSTED_WORKSPACE_ID'
    );
  }

  const subInput = WebPushSubscribeSchema.parse(params.rawInput);
  const ctxInput = PublicWebPushContextSchema.parse(params.rawInput);
  await assertSafeExternalUrl(subInput.endpoint, deps.dnsLookup);

  let workspaceId: string;
  let organizationId: string;
  let funnelId = subInput.funnelId;

  if (ctxInput.funnelSlug) {
    const funnel = await deps.store.findPublishedFunnelTargetPublic({
      funnelSlug: ctxInput.funnelSlug,
    });
    if (!funnel) {
      throw new SeoError(404, 'Published funnel not found', 'FUNNEL_NOT_FOUND');
    }
    workspaceId = funnel.workspaceId;
    organizationId = funnel.organizationId;
    funnelId = funnel.funnelId;
  } else if (ctxInput.workspaceSlug) {
    const ws = await deps.store.findActiveWorkspaceBySlugPublic(ctxInput.workspaceSlug);
    if (!ws) {
      throw new SeoError(404, 'Active workspace not found', 'WORKSPACE_NOT_FOUND');
    }
    workspaceId = ws.id;
    organizationId = ws.organizationId;
    if (funnelId && !(await deps.store.verifyFunnelInWorkspace(workspaceId, funnelId))) {
      throw new SeoError(404, 'Published funnel not found in workspace', 'FUNNEL_NOT_FOUND');
    }
  } else if (funnelId) {
    const funnel = await deps.store.findPublishedFunnelTargetPublic({ funnelId });
    if (!funnel) {
      throw new SeoError(404, 'Published funnel not found', 'FUNNEL_NOT_FOUND');
    }
    workspaceId = funnel.workspaceId;
    organizationId = funnel.organizationId;
  } else {
    throw new SeoError(
      400,
      'Public web-push subscription requires workspaceSlug, funnelSlug, or published funnelId',
      'WORKSPACE_RESOLUTION_REQUIRED'
    );
  }

  if (subInput.contactId) {
    const token = ctxInput.contactToken ?? params.headerContactToken?.trim();
    const secret = deps.contactLinkSecret?.trim() ?? '';
    if (
      !secret ||
      !token ||
      !verifyContactLinkToken({
        token,
        workspaceId,
        contactId: subInput.contactId,
        secret,
        nowMs: deps.now().getTime(),
      })
    ) {
      throw new SeoError(
        403,
        'Valid signed contactToken is required to bind a contactId',
        'INVALID_CONTACT_LINK_TOKEN'
      );
    }

    const linked = await deps.store.verifyAndOptInWebPushContact({
      workspaceId,
      contactId: subInput.contactId,
      purpose: 'Customer web push notifications',
      source: ctxInput.funnelSlug
        ? `funnel:${ctxInput.funnelSlug}`
        : `workspace:${ctxInput.workspaceSlug ?? workspaceId}`,
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });
    if (!linked) {
      throw new SeoError(404, 'Contact not found in workspace', 'CONTACT_NOT_FOUND');
    }
  }

  const sub = await deps.store.upsertWebPushSubscription({
    workspaceId,
    organizationId,
    endpoint: subInput.endpoint,
    keys: subInput.keys,
    expirationTime: subInput.expirationTime ?? null,
    funnelId,
    contactId: subInput.contactId,
    userAgent: params.userAgent,
  });
  await deps.onWebPushSubscribed?.(sub);
  return sub;
}
