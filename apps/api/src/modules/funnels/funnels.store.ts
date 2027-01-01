import mongoose from 'mongoose';
import { getRegulationProfile } from '@intellivia/shared';
import { ConsentRecordModel } from '../../models/consent-record.model.js';
import { ContactModel } from '../../models/contact.model.js';
import { CustomDomainModel } from '../../models/custom-domain.model.js';
import { FunnelPageModel, type FunnelStatus } from '../../models/funnel-page.model.js';
import { ShortLinkModel } from '../../models/short-link.model.js';
import { WorkspaceModel } from '../../models/workspace.model.js';
import {
  isValidObjectIdValue,
  runWithSystemTenantBypass,
} from '../../plugins/tenant-plugin.js';
import {
  isMongoDuplicateKey,
  mapCustomDomainDoc,
  mapFunnelDoc,
  mapShortLinkDoc,
  type LeanCustomDomain,
  type LeanFunnel,
  type LeanShortLink,
} from './funnels.mappers.js';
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

export class MongoFunnelsStore implements FunnelsStore {
  async createFunnel(input: CreateFunnelInput): Promise<StoredFunnelPage> {
    if (!isValidObjectIdValue(input.workspaceId) || !isValidObjectIdValue(input.organizationId)) {
      throw new FunnelsError(400, 'Invalid workspaceId or organizationId', 'VALIDATION_ERROR');
    }
    try {
      const doc = await FunnelPageModel.create({
        workspaceId: new mongoose.Types.ObjectId(input.workspaceId),
        organizationId: new mongoose.Types.ObjectId(input.organizationId),
        name: input.name,
        slug: input.slug,
        ...(input.subjectId ? { subjectId: new mongoose.Types.ObjectId(input.subjectId) } : {}),
        blocks: input.blocks,
        metaPixelId: input.metaPixelId,
        ga4MeasurementId: input.ga4MeasurementId,
        turnstileEnabled: input.turnstileEnabled,
        gdprConsentRequired: input.gdprConsentRequired,
        ...(input.customDomainId
          ? { customDomainId: new mongoose.Types.ObjectId(input.customDomainId) }
          : {}),
        status: input.status,
        createdByUserId: input.createdByUserId,
      });
      return mapFunnelDoc(doc.toObject() as LeanFunnel);
    } catch (err) {
      if (isMongoDuplicateKey(err)) {
        throw new FunnelsError(
          409,
          `Funnel slug "${input.slug}" already exists`,
          'FUNNEL_SLUG_CONFLICT'
        );
      }
      throw err;
    }
  }

  async listFunnels(
    workspaceId: string,
    filter: { status?: FunnelStatus; limit?: number } = {}
  ): Promise<StoredFunnelPage[]> {
    if (!isValidObjectIdValue(workspaceId)) return [];
    const query: Record<string, unknown> = { workspaceId };
    if (filter.status) query.status = filter.status;
    const docs = await FunnelPageModel.find(query)
      .sort({ createdAt: -1 })
      .limit(filter.limit ?? 100)
      .lean();
    return docs.map((d) => mapFunnelDoc(d as LeanFunnel));
  }

  async findFunnelById(workspaceId: string, funnelId: string): Promise<StoredFunnelPage | null> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(funnelId)) return null;
    const doc = await FunnelPageModel.findOne({ _id: funnelId, workspaceId }).lean();
    return doc ? mapFunnelDoc(doc as LeanFunnel) : null;
  }

  async findPublishedFunnelBySlugPublic(slug: string): Promise<StoredFunnelPage | null> {
    const normalized = slug.trim().toLowerCase();
    if (!normalized) return null;
    const doc = await runWithSystemTenantBypass('public funnel lookup by slug', async () =>
      FunnelPageModel.findOne({ slug: normalized, status: 'PUBLISHED' }).lean()
    );
    return doc ? mapFunnelDoc(doc as LeanFunnel) : null;
  }

  async incrementFunnelCounter(
    workspaceId: string,
    funnelId: string,
    field: 'submissionsCount' | 'bookingsCount'
  ): Promise<void> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(funnelId)) return;
    await FunnelPageModel.updateOne({ _id: funnelId, workspaceId }, { $inc: { [field]: 1 } });
  }

  async createShortLink(input: CreateShortLinkInput): Promise<StoredShortLink> {
    if (!isValidObjectIdValue(input.workspaceId) || !isValidObjectIdValue(input.organizationId)) {
      throw new FunnelsError(400, 'Invalid workspaceId or organizationId', 'VALIDATION_ERROR');
    }
    try {
      const doc = await ShortLinkModel.create({
        workspaceId: new mongoose.Types.ObjectId(input.workspaceId),
        organizationId: new mongoose.Types.ObjectId(input.organizationId),
        code: input.code,
        destinationUrl: input.destinationUrl,
        title: input.title,
        utmSource: input.utmSource,
        utmMedium: input.utmMedium,
        utmCampaign: input.utmCampaign,
        ...(input.adCampaignId
          ? { adCampaignId: new mongoose.Types.ObjectId(input.adCampaignId) }
          : {}),
        ...(input.funnelId ? { funnelId: new mongoose.Types.ObjectId(input.funnelId) } : {}),
        createdByUserId: input.createdByUserId,
      });
      return mapShortLinkDoc(doc.toObject() as LeanShortLink);
    } catch (err) {
      if (isMongoDuplicateKey(err)) {
        throw new FunnelsError(
          409,
          `Short link code "${input.code}" already exists`,
          'SHORT_LINK_CODE_CONFLICT'
        );
      }
      throw err;
    }
  }

  async listShortLinks(workspaceId: string, limit = 100): Promise<StoredShortLink[]> {
    if (!isValidObjectIdValue(workspaceId)) return [];
    const docs = await ShortLinkModel.find({ workspaceId })
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean();
    return docs.map((d) => mapShortLinkDoc(d as LeanShortLink));
  }

  async findShortLinkByCodePublic(code: string): Promise<StoredShortLink | null> {
    const trimmed = code.trim();
    if (!trimmed) return null;
    const doc = await runWithSystemTenantBypass('public short link lookup by code', async () =>
      ShortLinkModel.findOne({ code: trimmed }).lean()
    );
    return doc ? mapShortLinkDoc(doc as LeanShortLink) : null;
  }

  async incrementShortLinkClickPublic(code: string): Promise<StoredShortLink | null> {
    const trimmed = code.trim();
    if (!trimmed) return null;
    const doc = await runWithSystemTenantBypass('public short link click counter', async () =>
      ShortLinkModel.findOneAndUpdate(
        { code: trimmed },
        { $inc: { clicksCount: 1 }, $set: { lastClickedAt: new Date() } },
        { new: true }
      ).lean()
    );
    return doc ? mapShortLinkDoc(doc as LeanShortLink) : null;
  }

  async createCustomDomain(input: CreateCustomDomainInput): Promise<StoredCustomDomain> {
    if (!isValidObjectIdValue(input.workspaceId) || !isValidObjectIdValue(input.organizationId)) {
      throw new FunnelsError(400, 'Invalid workspaceId or organizationId', 'VALIDATION_ERROR');
    }
    try {
      const doc = await CustomDomainModel.create({
        workspaceId: new mongoose.Types.ObjectId(input.workspaceId),
        organizationId: new mongoose.Types.ObjectId(input.organizationId),
        hostname: input.hostname,
        purpose: input.purpose,
        provider: input.provider,
        ...(input.targetFunnelId
          ? { targetFunnelId: new mongoose.Types.ObjectId(input.targetFunnelId) }
          : {}),
        status: input.status,
        providerDomainId: input.providerDomainId,
        cnameTarget: input.cnameTarget,
        txtVerificationName: input.txtVerificationName,
        txtVerificationValue: input.txtVerificationValue,
        sslStatus: input.sslStatus,
        lastCheckedAt: input.lastCheckedAt,
        verifiedAt: input.verifiedAt,
        createdByUserId: input.createdByUserId,
      });
      return mapCustomDomainDoc(doc.toObject() as LeanCustomDomain);
    } catch (err) {
      if (isMongoDuplicateKey(err)) {
        throw new FunnelsError(
          409,
          `Custom domain "${input.hostname}" is already registered`,
          'DOMAIN_CONFLICT'
        );
      }
      throw err;
    }
  }

  async existsCustomDomainByHostname(hostname: string): Promise<boolean> {
    const normalized = hostname.trim().toLowerCase();
    if (!normalized) return false;
    const found = await runWithSystemTenantBypass('custom domain uniqueness precheck', async () =>
      CustomDomainModel.findOne({ hostname: normalized }).select({ _id: 1 }).lean()
    );
    return found !== null;
  }

  async listCustomDomains(workspaceId: string): Promise<StoredCustomDomain[]> {
    if (!isValidObjectIdValue(workspaceId)) return [];
    const docs = await CustomDomainModel.find({ workspaceId }).sort({ createdAt: -1 }).lean();
    return docs.map((d) => mapCustomDomainDoc(d as LeanCustomDomain));
  }

  async findCustomDomainById(
    workspaceId: string,
    domainId: string
  ): Promise<StoredCustomDomain | null> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(domainId)) return null;
    const doc = await CustomDomainModel.findOne({ _id: domainId, workspaceId }).lean();
    return doc ? mapCustomDomainDoc(doc as LeanCustomDomain) : null;
  }

  async updateCustomDomain(
    workspaceId: string,
    domainId: string,
    patch: UpdateCustomDomainPatch
  ): Promise<StoredCustomDomain | null> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(domainId)) return null;
    const set: Record<string, unknown> = {
      status: patch.status,
      lastCheckedAt: patch.lastCheckedAt,
    };
    const unset: Record<string, 1> = {};
    if (patch.providerDomainId !== undefined) set.providerDomainId = patch.providerDomainId;
    if (patch.cnameTarget !== undefined) set.cnameTarget = patch.cnameTarget;
    if (patch.txtVerificationName !== undefined) set.txtVerificationName = patch.txtVerificationName;
    if (patch.txtVerificationValue !== undefined) {
      set.txtVerificationValue = patch.txtVerificationValue;
    }
    if (patch.sslStatus !== undefined) set.sslStatus = patch.sslStatus;
    if (patch.verifiedAt !== undefined) set.verifiedAt = patch.verifiedAt;
    if (patch.lastError === null) unset.lastError = 1;
    else if (patch.lastError !== undefined) set.lastError = patch.lastError;

    const doc = await CustomDomainModel.findOneAndUpdate(
      { _id: domainId, workspaceId },
      { $set: set, ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}) },
      { new: true }
    ).lean();
    return doc ? mapCustomDomainDoc(doc as LeanCustomDomain) : null;
  }

  async findActiveDomainByHostnamePublic(hostname: string): Promise<StoredCustomDomain | null> {
    const normalized = hostname.trim().toLowerCase();
    if (!normalized) return null;
    const doc = await runWithSystemTenantBypass('public custom domain resolve', async () =>
      CustomDomainModel.findOne({ hostname: normalized, status: 'ACTIVE' }).lean()
    );
    return doc ? mapCustomDomainDoc(doc as LeanCustomDomain) : null;
  }

  async upsertLeadContactAndConsent(
    input: UpsertLeadContactInput
  ): Promise<{ contactId: string }> {
    const ws = await WorkspaceModel.findById(input.workspaceId).select({ country: 1 }).lean();
    const country = input.country ?? ws?.country ?? 'GB';
    const profile = getRegulationProfile(country);
    const normalizedEmail = input.email.trim().toLowerCase();

    const contact = await ContactModel.findOneAndUpdate(
      { workspaceId: input.workspaceId, email: normalizedEmail },
      {
        $setOnInsert: {
          workspaceId: new mongoose.Types.ObjectId(input.workspaceId),
          email: normalizedEmail,
          country,
          source: input.source,
          tags: ['funnel-lead'],
        },
        $set: {
          ...(input.phone ? { phone: input.phone } : {}),
          ...(input.firstName ? { firstName: input.firstName } : {}),
          ...(input.lastName ? { lastName: input.lastName } : {}),
          emailOptIn: true,
          consentModel: profile.consentModel,
        },
      },
      { upsert: true, new: true }
    ).lean();

    if (!contact) {
      throw new FunnelsError(500, 'Failed to persist lead contact', 'CONTACT_PERSIST_FAILED');
    }

    await ConsentRecordModel.create({
      workspaceId: new mongoose.Types.ObjectId(input.workspaceId),
      contactId: contact._id,
      subjectEmail: normalizedEmail,
      ...(input.phone ? { subjectPhone: input.phone } : {}),
      channel: 'email',
      consentType: 'express',
      consentModel: profile.consentModel,
      purpose: input.purpose,
      source: input.source,
      granted: true,
      grantedAt: new Date(),
      evidence: {
        ...(input.ipAddress ? { ipAddress: input.ipAddress } : {}),
        ...(input.userAgent ? { userAgent: input.userAgent } : {}),
        ...(input.formUrl ? { formUrl: input.formUrl } : {}),
      },
    });

    return { contactId: contact._id.toHexString() };
  }
}
