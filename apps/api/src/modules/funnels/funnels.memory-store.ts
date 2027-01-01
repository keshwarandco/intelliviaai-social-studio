import mongoose from 'mongoose';
import type { TargetCountry } from '@intellivia/shared';
import type { FunnelStatus } from '../../models/funnel-page.model.js';
import {
  FunnelsError,
  type CreateCustomDomainInput,
  type CreateFunnelInput,
  type CreateShortLinkInput,
  type FunnelsStore,
  type StoredCustomDomain,
  type StoredFunnelPage,
  type StoredShortLink,
  type UpdateCustomDomainPatch,
  type UpsertLeadContactInput,
} from './funnels.types.js';

export interface InMemoryFunnelsStoreOptions {
  defaultWorkspaceCountry?: TargetCountry;
}

export class InMemoryFunnelsStore implements FunnelsStore {
  private readonly funnels = new Map<string, StoredFunnelPage>();
  private readonly shortLinks = new Map<string, StoredShortLink>();
  private readonly domains = new Map<string, StoredCustomDomain>();
  private readonly contacts = new Map<string, { id: string; workspaceId: string; email: string }>();
  public readonly consentRecords: Array<UpsertLeadContactInput & { contactId: string; grantedAt: Date }> = [];

  constructor(_options: InMemoryFunnelsStoreOptions = {}) {}

  async createFunnel(input: CreateFunnelInput): Promise<StoredFunnelPage> {
    for (const existing of this.funnels.values()) {
      if (existing.slug === input.slug) {
        throw new FunnelsError(409, `Funnel slug "${input.slug}" already exists`, 'FUNNEL_SLUG_CONFLICT');
      }
    }
    const now = new Date();
    const record: StoredFunnelPage = {
      id: new mongoose.Types.ObjectId().toHexString(),
      workspaceId: input.workspaceId,
      organizationId: input.organizationId,
      name: input.name,
      slug: input.slug,
      ...(input.subjectId ? { subjectId: input.subjectId } : {}),
      blocks: input.blocks.map((b) => ({ ...b, props: { ...b.props } })),
      ...(input.metaPixelId !== undefined ? { metaPixelId: input.metaPixelId } : {}),
      ...(input.ga4MeasurementId !== undefined ? { ga4MeasurementId: input.ga4MeasurementId } : {}),
      turnstileEnabled: input.turnstileEnabled,
      gdprConsentRequired: input.gdprConsentRequired,
      ...(input.customDomainId ? { customDomainId: input.customDomainId } : {}),
      status: input.status,
      submissionsCount: 0,
      bookingsCount: 0,
      ...(input.createdByUserId !== undefined ? { createdByUserId: input.createdByUserId } : {}),
      createdAt: now,
      updatedAt: now,
    };
    this.funnels.set(record.id, record);
    return { ...record };
  }

  async listFunnels(
    workspaceId: string,
    filter: { status?: FunnelStatus; limit?: number } = {}
  ): Promise<StoredFunnelPage[]> {
    return Array.from(this.funnels.values())
      .filter((f) => f.workspaceId === workspaceId && (!filter.status || f.status === filter.status))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, filter.limit ?? 100);
  }

  async findFunnelById(workspaceId: string, funnelId: string): Promise<StoredFunnelPage | null> {
    const record = this.funnels.get(funnelId);
    if (!record || record.workspaceId !== workspaceId) return null;
    return { ...record };
  }

  async findPublishedFunnelBySlugPublic(slug: string): Promise<StoredFunnelPage | null> {
    const normalized = slug.trim().toLowerCase();
    for (const record of this.funnels.values()) {
      if (record.slug === normalized && record.status === 'PUBLISHED') {
        return { ...record };
      }
    }
    return null;
  }

  async incrementFunnelCounter(
    workspaceId: string,
    funnelId: string,
    field: 'submissionsCount' | 'bookingsCount'
  ): Promise<void> {
    const record = this.funnels.get(funnelId);
    if (!record || record.workspaceId !== workspaceId) return;
    record[field] += 1;
    record.updatedAt = new Date();
  }

  async createShortLink(input: CreateShortLinkInput): Promise<StoredShortLink> {
    for (const existing of this.shortLinks.values()) {
      if (existing.code === input.code) {
        throw new FunnelsError(409, `Short link code "${input.code}" already exists`, 'SHORT_LINK_CODE_CONFLICT');
      }
    }
    const now = new Date();
    const record: StoredShortLink = {
      id: new mongoose.Types.ObjectId().toHexString(),
      workspaceId: input.workspaceId,
      organizationId: input.organizationId,
      code: input.code,
      destinationUrl: input.destinationUrl,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.utmSource !== undefined ? { utmSource: input.utmSource } : {}),
      ...(input.utmMedium !== undefined ? { utmMedium: input.utmMedium } : {}),
      ...(input.utmCampaign !== undefined ? { utmCampaign: input.utmCampaign } : {}),
      ...(input.adCampaignId ? { adCampaignId: input.adCampaignId } : {}),
      ...(input.funnelId ? { funnelId: input.funnelId } : {}),
      clicksCount: 0,
      ...(input.createdByUserId !== undefined ? { createdByUserId: input.createdByUserId } : {}),
      createdAt: now,
      updatedAt: now,
    };
    this.shortLinks.set(record.id, record);
    return { ...record };
  }

  async listShortLinks(workspaceId: string, limit = 100): Promise<StoredShortLink[]> {
    return Array.from(this.shortLinks.values())
      .filter((s) => s.workspaceId === workspaceId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit);
  }

  async findShortLinkByCodePublic(code: string): Promise<StoredShortLink | null> {
    const trimmed = code.trim();
    for (const record of this.shortLinks.values()) {
      if (record.code === trimmed) return { ...record };
    }
    return null;
  }

  async incrementShortLinkClickPublic(code: string): Promise<StoredShortLink | null> {
    const trimmed = code.trim();
    for (const record of this.shortLinks.values()) {
      if (record.code === trimmed) {
        record.clicksCount += 1;
        record.lastClickedAt = new Date();
        record.updatedAt = new Date();
        return { ...record };
      }
    }
    return null;
  }

  async createCustomDomain(input: CreateCustomDomainInput): Promise<StoredCustomDomain> {
    for (const existing of this.domains.values()) {
      if (existing.hostname === input.hostname) {
        throw new FunnelsError(409, `Custom domain "${input.hostname}" is already registered`, 'DOMAIN_CONFLICT');
      }
    }
    const now = new Date();
    const record: StoredCustomDomain = {
      id: new mongoose.Types.ObjectId().toHexString(),
      workspaceId: input.workspaceId,
      organizationId: input.organizationId,
      hostname: input.hostname,
      purpose: input.purpose,
      provider: input.provider,
      ...(input.targetFunnelId ? { targetFunnelId: input.targetFunnelId } : {}),
      status: input.status,
      ...(input.providerDomainId !== undefined ? { providerDomainId: input.providerDomainId } : {}),
      cnameTarget: input.cnameTarget,
      ...(input.txtVerificationName !== undefined
        ? { txtVerificationName: input.txtVerificationName }
        : {}),
      ...(input.txtVerificationValue !== undefined
        ? { txtVerificationValue: input.txtVerificationValue }
        : {}),
      ...(input.sslStatus !== undefined ? { sslStatus: input.sslStatus } : {}),
      ...(input.lastCheckedAt !== undefined ? { lastCheckedAt: input.lastCheckedAt } : {}),
      ...(input.verifiedAt !== undefined ? { verifiedAt: input.verifiedAt } : {}),
      ...(input.createdByUserId !== undefined ? { createdByUserId: input.createdByUserId } : {}),
      createdAt: now,
      updatedAt: now,
    };
    this.domains.set(record.id, record);
    return { ...record };
  }

  async existsCustomDomainByHostname(hostname: string): Promise<boolean> {
    const normalized = hostname.trim().toLowerCase();
    for (const existing of this.domains.values()) {
      if (existing.hostname === normalized) return true;
    }
    return false;
  }

  async listCustomDomains(workspaceId: string): Promise<StoredCustomDomain[]> {
    return Array.from(this.domains.values())
      .filter((d) => d.workspaceId === workspaceId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async findCustomDomainById(
    workspaceId: string,
    domainId: string
  ): Promise<StoredCustomDomain | null> {
    const record = this.domains.get(domainId);
    if (!record || record.workspaceId !== workspaceId) return null;
    return { ...record };
  }

  async updateCustomDomain(
    workspaceId: string,
    domainId: string,
    patch: UpdateCustomDomainPatch
  ): Promise<StoredCustomDomain | null> {
    const record = this.domains.get(domainId);
    if (!record || record.workspaceId !== workspaceId) return null;
    record.status = patch.status;
    record.lastCheckedAt = patch.lastCheckedAt;
    if (patch.providerDomainId !== undefined) record.providerDomainId = patch.providerDomainId;
    if (patch.cnameTarget !== undefined) record.cnameTarget = patch.cnameTarget;
    if (patch.txtVerificationName !== undefined) record.txtVerificationName = patch.txtVerificationName;
    if (patch.txtVerificationValue !== undefined) record.txtVerificationValue = patch.txtVerificationValue;
    if (patch.sslStatus !== undefined) record.sslStatus = patch.sslStatus;
    if (patch.verifiedAt !== undefined) record.verifiedAt = patch.verifiedAt;
    if (patch.lastError === null) delete record.lastError;
    else if (patch.lastError !== undefined) record.lastError = patch.lastError;
    record.updatedAt = new Date();
    return { ...record };
  }

  async findActiveDomainByHostnamePublic(hostname: string): Promise<StoredCustomDomain | null> {
    const normalized = hostname.trim().toLowerCase();
    for (const record of this.domains.values()) {
      if (record.hostname === normalized && record.status === 'ACTIVE') {
        return { ...record };
      }
    }
    return null;
  }

  async upsertLeadContactAndConsent(
    input: UpsertLeadContactInput
  ): Promise<{ contactId: string }> {
    const normalizedEmail = input.email.trim().toLowerCase();
    const key = `${input.workspaceId}:${normalizedEmail}`;
    let existing = this.contacts.get(key);
    if (!existing) {
      existing = {
        id: new mongoose.Types.ObjectId().toHexString(),
        workspaceId: input.workspaceId,
        email: normalizedEmail,
      };
      this.contacts.set(key, existing);
    }
    this.consentRecords.push({
      ...input,
      contactId: existing.id,
      grantedAt: new Date(),
    });
    return { contactId: existing.id };
  }
}
