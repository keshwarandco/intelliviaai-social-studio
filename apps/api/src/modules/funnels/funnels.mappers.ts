import type { CustomDomainDoc } from '../../models/custom-domain.model.js';
import type { FunnelPageDoc } from '../../models/funnel-page.model.js';
import type { ShortLinkDoc } from '../../models/short-link.model.js';
import type {
  StoredCustomDomain,
  StoredFunnelPage,
  StoredShortLink,
} from './funnels.types.js';

export type LeanFunnel = FunnelPageDoc & { _id: { toHexString(): string } };
export type LeanShortLink = ShortLinkDoc & { _id: { toHexString(): string } };
export type LeanCustomDomain = CustomDomainDoc & { _id: { toHexString(): string } };

export function isMongoDuplicateKey(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 11000
  );
}

export function mapFunnelDoc(doc: LeanFunnel): StoredFunnelPage {
  return {
    id: doc._id.toHexString(),
    workspaceId: doc.workspaceId.toHexString(),
    organizationId: doc.organizationId.toHexString(),
    name: doc.name,
    slug: doc.slug,
    ...(doc.subjectId ? { subjectId: doc.subjectId.toHexString() } : {}),
    blocks: (doc.blocks ?? []).map((b) => ({
      id: b.id,
      type: b.type,
      props: (b.props ?? {}) as Record<string, unknown>,
    })),
    ...(doc.metaPixelId !== undefined ? { metaPixelId: doc.metaPixelId } : {}),
    ...(doc.ga4MeasurementId !== undefined ? { ga4MeasurementId: doc.ga4MeasurementId } : {}),
    turnstileEnabled: Boolean(doc.turnstileEnabled),
    gdprConsentRequired: Boolean(doc.gdprConsentRequired),
    ...(doc.customDomainId ? { customDomainId: doc.customDomainId.toHexString() } : {}),
    status: doc.status,
    submissionsCount: doc.submissionsCount ?? 0,
    bookingsCount: doc.bookingsCount ?? 0,
    ...(doc.createdByUserId !== undefined ? { createdByUserId: doc.createdByUserId } : {}),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function mapShortLinkDoc(doc: LeanShortLink): StoredShortLink {
  return {
    id: doc._id.toHexString(),
    workspaceId: doc.workspaceId.toHexString(),
    organizationId: doc.organizationId.toHexString(),
    code: doc.code,
    destinationUrl: doc.destinationUrl,
    ...(doc.title !== undefined ? { title: doc.title } : {}),
    ...(doc.utmSource !== undefined ? { utmSource: doc.utmSource } : {}),
    ...(doc.utmMedium !== undefined ? { utmMedium: doc.utmMedium } : {}),
    ...(doc.utmCampaign !== undefined ? { utmCampaign: doc.utmCampaign } : {}),
    ...(doc.adCampaignId ? { adCampaignId: doc.adCampaignId.toHexString() } : {}),
    ...(doc.funnelId ? { funnelId: doc.funnelId.toHexString() } : {}),
    clicksCount: doc.clicksCount ?? 0,
    ...(doc.lastClickedAt !== undefined ? { lastClickedAt: doc.lastClickedAt } : {}),
    ...(doc.createdByUserId !== undefined ? { createdByUserId: doc.createdByUserId } : {}),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function mapCustomDomainDoc(doc: LeanCustomDomain): StoredCustomDomain {
  return {
    id: doc._id.toHexString(),
    workspaceId: doc.workspaceId.toHexString(),
    organizationId: doc.organizationId.toHexString(),
    hostname: doc.hostname,
    purpose: doc.purpose,
    provider: doc.provider,
    ...(doc.targetFunnelId ? { targetFunnelId: doc.targetFunnelId.toHexString() } : {}),
    status: doc.status,
    ...(doc.providerDomainId !== undefined ? { providerDomainId: doc.providerDomainId } : {}),
    cnameTarget: doc.cnameTarget,
    ...(doc.txtVerificationName !== undefined
      ? { txtVerificationName: doc.txtVerificationName }
      : {}),
    ...(doc.txtVerificationValue !== undefined
      ? { txtVerificationValue: doc.txtVerificationValue }
      : {}),
    ...(doc.sslStatus !== undefined ? { sslStatus: doc.sslStatus } : {}),
    ...(doc.lastCheckedAt !== undefined ? { lastCheckedAt: doc.lastCheckedAt } : {}),
    ...(doc.verifiedAt !== undefined ? { verifiedAt: doc.verifiedAt } : {}),
    ...(doc.lastError !== undefined ? { lastError: doc.lastError } : {}),
    ...(doc.createdByUserId !== undefined ? { createdByUserId: doc.createdByUserId } : {}),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}
