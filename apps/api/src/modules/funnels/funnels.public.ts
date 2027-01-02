import { randomUUID } from 'node:crypto';
import { isValidObjectIdValue } from '../../plugins/tenant-plugin.js';
import {
  assertSafeCustomDomainHost,
  buildTrackedRedirectUrl,
  verifyTurnstileToken,
} from './funnels.guards.js';
import {
  DomainResolveQuerySchema,
  FunnelSubmitSchema,
  FunnelsError,
  type FunnelAttributionTouchpointInput,
  type FunnelConversionEventInput,
  type FunnelsStore,
  type StoredCustomDomain,
  type StoredFunnelPage,
} from './funnels.types.js';

export interface PublicFunnelView {
  id: string;
  name: string;
  slug: string;
  blocks: StoredFunnelPage['blocks'];
  metaPixelId?: string;
  ga4MeasurementId?: string;
  turnstileEnabled: boolean;
  gdprConsentRequired: boolean;
  status: StoredFunnelPage['status'];
}

export interface PublicFunnelDeps {
  store: FunnelsStore;
  turnstileSecretKey?: string;
  fetchImpl?: typeof fetch;
  recordAttributionTouchpoint: (input: FunnelAttributionTouchpointInput) => Promise<unknown>;
  recordConversionEvent: (
    input: FunnelConversionEventInput
  ) => Promise<{ conversionId: string } | void>;
  signContactLinkToken?: (input: { workspaceId: string; contactId: string }) => string;
  now: () => Date;
}

export function toPublicFunnelView(funnel: StoredFunnelPage): PublicFunnelView {
  return {
    id: funnel.id,
    name: funnel.name,
    slug: funnel.slug,
    blocks: funnel.blocks,
    ...(funnel.metaPixelId !== undefined ? { metaPixelId: funnel.metaPixelId } : {}),
    ...(funnel.ga4MeasurementId !== undefined ? { ga4MeasurementId: funnel.ga4MeasurementId } : {}),
    turnstileEnabled: funnel.turnstileEnabled,
    gdprConsentRequired: funnel.gdprConsentRequired,
    status: funnel.status,
  };
}

export async function handlePublicFunnelLookup(
  deps: PublicFunnelDeps,
  slug: string
): Promise<PublicFunnelView> {
  const funnel = await deps.store.findPublishedFunnelBySlugPublic(slug);
  if (!funnel) {
    throw new FunnelsError(404, 'Published funnel not found', 'FUNNEL_NOT_FOUND');
  }
  return toPublicFunnelView(funnel);
}

export async function handlePublicFunnelSubmit(
  deps: PublicFunnelDeps,
  params: {
    slug: string;
    rawInput: unknown;
    remoteIp?: string;
    userAgent?: string;
  }
): Promise<{ submitted: true; funnelId: string; contactId: string; conversionEventId?: string }> {
  const funnel = await deps.store.findPublishedFunnelBySlugPublic(params.slug);
  if (!funnel) {
    throw new FunnelsError(404, 'Published funnel not found', 'FUNNEL_NOT_FOUND');
  }

  const parsed = FunnelSubmitSchema.parse(params.rawInput);
  if (!parsed.gdprConsent) {
    throw new FunnelsError(
      400,
      'Explicit GDPR consent is required before submitting this funnel',
      'GDPR_CONSENT_REQUIRED'
    );
  }

  if (funnel.turnstileEnabled && deps.turnstileSecretKey) {
    if (!parsed.turnstileToken) {
      throw new FunnelsError(
        400,
        'Turnstile verification token is required',
        'TURNSTILE_TOKEN_REQUIRED'
      );
    }
    const verified = await verifyTurnstileToken({
      secretKey: deps.turnstileSecretKey,
      token: parsed.turnstileToken,
      remoteIp: params.remoteIp,
      fetchImpl: deps.fetchImpl,
    });
    if (!verified.success) {
      throw new FunnelsError(
        403,
        'Turnstile verification failed',
        'TURNSTILE_VERIFICATION_FAILED'
      );
    }
  }

  if (parsed.adCampaignId && !isValidObjectIdValue(parsed.adCampaignId)) {
    throw new FunnelsError(400, 'Invalid adCampaignId', 'VALIDATION_ERROR');
  }

  const { contactId } = await deps.store.upsertLeadContactAndConsent({
    workspaceId: funnel.workspaceId,
    email: parsed.email,
    phone: parsed.phone,
    firstName: parsed.firstName,
    lastName: parsed.lastName,
    country: parsed.country,
    source: `funnel:${funnel.slug}`,
    purpose: 'Funnel lead submission',
    formUrl: parsed.eventSourceUrl,
    ipAddress: params.remoteIp,
    userAgent: params.userAgent,
  });

  await deps.store.incrementFunnelCounter(funnel.workspaceId, funnel.id, 'submissionsCount');

  const conversionResult = await deps.recordConversionEvent({
    workspaceId: funnel.workspaceId,
    organizationId: funnel.organizationId,
    idempotencyKey:
      parsed.idempotencyKey ?? `funnel_submit:${funnel.id}:${contactId}:${randomUUID()}`,
    source: 'lead_form',
    eventName: 'Lead',
    valueMinor: parsed.valueMinor,
    currency: parsed.currency,
    contactId,
    adCampaignId: parsed.adCampaignId,
    email: parsed.email,
    phone: parsed.phone,
    firstName: parsed.firstName,
    lastName: parsed.lastName,
    country: parsed.country,
    fbp: parsed.fbp,
    fbc: parsed.fbc,
    gclid: parsed.gclid,
    eventSourceUrl: parsed.eventSourceUrl,
  });
  const conversionEventId =
    conversionResult && typeof conversionResult === 'object'
      ? conversionResult.conversionId
      : undefined;

  await deps.recordAttributionTouchpoint({
    workspaceId: funnel.workspaceId,
    organizationId: funnel.organizationId,
    touchpointType: 'funnel_submit',
    channel: parsed.utmSource?.trim() || undefined,
    occurredAt: deps.now(),
    contactId,
    funnelId: funnel.id,
    shortCode: parsed.shortCode,
    adCampaignId: parsed.adCampaignId,
    utmSource: parsed.utmSource,
    utmMedium: parsed.utmMedium,
    utmCampaign: parsed.utmCampaign,
    utmTerm: parsed.utmTerm,
    utmContent: parsed.utmContent,
    conversionEventId,
    valueMinor: parsed.valueMinor,
    currency: parsed.currency,
  });

  return {
    submitted: true,
    funnelId: funnel.id,
    contactId,
    ...(conversionEventId ? { conversionEventId } : {}),
    ...(deps.signContactLinkToken
      ? {
          webPushContactToken: deps.signContactLinkToken({
            workspaceId: funnel.workspaceId,
            contactId,
          }),
        }
      : {}),
  };
}

export async function handlePublicShortLinkRedirect(
  deps: PublicFunnelDeps,
  code: string
): Promise<{
  code: string;
  redirectUrl: string;
  clicksCount: number;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
}> {
  const existing = await deps.store.findShortLinkByCodePublic(code);
  if (!existing) {
    throw new FunnelsError(404, 'Short link not found', 'SHORT_LINK_NOT_FOUND');
  }

  const redirectUrl = buildTrackedRedirectUrl({
    destinationUrl: existing.destinationUrl,
    utmSource: existing.utmSource,
    utmMedium: existing.utmMedium,
    utmCampaign: existing.utmCampaign,
  });

  const updated = (await deps.store.incrementShortLinkClickPublic(existing.code)) ?? existing;

  await deps.recordAttributionTouchpoint({
    workspaceId: updated.workspaceId,
    organizationId: updated.organizationId,
    touchpointType: 'short_link_click',
    channel: updated.utmSource ?? 'short_link',
    occurredAt: deps.now(),
    funnelId: updated.funnelId,
    shortLinkId: updated.id,
    shortCode: updated.code,
    adCampaignId: updated.adCampaignId,
    utmSource: updated.utmSource,
    utmMedium: updated.utmMedium,
    utmCampaign: updated.utmCampaign,
  });

  return {
    code: updated.code,
    redirectUrl,
    clicksCount: updated.clicksCount,
    ...(updated.utmSource !== undefined ? { utmSource: updated.utmSource } : {}),
    ...(updated.utmMedium !== undefined ? { utmMedium: updated.utmMedium } : {}),
    ...(updated.utmCampaign !== undefined ? { utmCampaign: updated.utmCampaign } : {}),
  };
}

export async function handlePublicDomainResolve(
  deps: PublicFunnelDeps,
  rawQuery: unknown
): Promise<{
  hostname: string;
  purpose: StoredCustomDomain['purpose'];
  workspaceId: string;
  status: 'ACTIVE';
  targetFunnelId?: string;
  targetFunnelSlug?: string;
}> {
  const parsed = DomainResolveQuerySchema.parse(rawQuery);
  const hostname = assertSafeCustomDomainHost(parsed.host);

  const domain = await deps.store.findActiveDomainByHostnamePublic(hostname);
  if (!domain) {
    throw new FunnelsError(404, 'Verified custom domain not found', 'DOMAIN_NOT_FOUND');
  }

  let targetFunnelSlug: string | undefined;
  if (domain.targetFunnelId) {
    const funnel = await deps.store.findFunnelById(domain.workspaceId, domain.targetFunnelId);
    if (funnel?.status === 'PUBLISHED') {
      targetFunnelSlug = funnel.slug;
    }
  }

  return {
    hostname: domain.hostname,
    purpose: domain.purpose,
    workspaceId: domain.workspaceId,
    status: 'ACTIVE',
    ...(domain.targetFunnelId ? { targetFunnelId: domain.targetFunnelId } : {}),
    ...(targetFunnelSlug ? { targetFunnelSlug } : {}),
  };
}
