import { randomBytes } from 'node:crypto';
import {
  CustomDomainCreateSchema,
  FunnelCreateSchema,
  ShortLinkCreateSchema,
} from '@intellivia/shared';
import { isValidObjectIdValue } from '../../plugins/tenant-plugin.js';
import type { CalendarBookingClient } from './booking.client.js';
import {
  createCompositeDomainProvider,
  type DomainProviderClient,
} from './domains.providers.js';
import { handleFunnelBooking } from './funnels.booking.js';
import {
  DomainProviderError,
  assertSafeCustomDomainHost,
  assertSafeShortLinkUrl,
} from './funnels.guards.js';
import {
  handlePublicDomainResolve,
  handlePublicFunnelLookup,
  handlePublicFunnelSubmit,
  handlePublicShortLinkRedirect,
  type PublicFunnelDeps,
  type PublicFunnelView,
} from './funnels.public.js';
import { MongoFunnelsStore } from './funnels.store.js';
import {
  FunnelsError,
  ListFunnelsQuerySchema,
  ListShortLinksQuerySchema,
  type FunnelAttributionTouchpointInput,
  type FunnelConversionEventInput,
  type FunnelsStore,
  type StoredCustomDomain,
  type StoredFunnelPage,
  type StoredShortLink,
} from './funnels.types.js';

export { InMemoryFunnelsStore } from './funnels.memory-store.js';
export { MongoFunnelsStore } from './funnels.store.js';
export {
  FunnelsError,
  type FunnelAttributionTouchpointInput,
  type FunnelConversionEventInput,
  type FunnelsStore,
  type StoredCustomDomain,
  type StoredFunnelPage,
  type StoredShortLink,
} from './funnels.types.js';
export type { PublicFunnelView };

export interface FunnelsServiceOptions {
  store?: FunnelsStore;
  domainProvider?: DomainProviderClient;
  bookingClient?: CalendarBookingClient;
  turnstileSecretKey?: string;
  fetchImpl?: typeof fetch;
  recordAttributionTouchpoint?: (input: FunnelAttributionTouchpointInput) => Promise<unknown>;
  recordConversionEvent?: (
    input: FunnelConversionEventInput
  ) => Promise<{ conversionId: string } | void>;
  signContactLinkToken?: (input: { workspaceId: string; contactId: string }) => string;
  now?: () => Date;
}

export class FunnelsService {
  private readonly store: FunnelsStore;
  private readonly domainProvider: DomainProviderClient;
  private readonly bookingClient?: CalendarBookingClient;
  private readonly publicDeps: PublicFunnelDeps;
  private readonly recordAttributionTouchpoint: (
    input: FunnelAttributionTouchpointInput
  ) => Promise<unknown>;
  private readonly recordConversionEvent: (
    input: FunnelConversionEventInput
  ) => Promise<{ conversionId: string } | void>;
  private readonly now: () => Date;

  constructor(options: FunnelsServiceOptions = {}) {
    this.store = options.store ?? new MongoFunnelsStore();
    this.domainProvider = options.domainProvider ?? createCompositeDomainProvider({});
    this.bookingClient = options.bookingClient;
    this.recordAttributionTouchpoint =
      options.recordAttributionTouchpoint ?? (async () => undefined);
    this.recordConversionEvent = options.recordConversionEvent ?? (async () => undefined);
    this.now = options.now ?? (() => new Date());
    this.publicDeps = {
      store: this.store,
      turnstileSecretKey: options.turnstileSecretKey?.trim() || undefined,
      fetchImpl: options.fetchImpl,
      recordAttributionTouchpoint: this.recordAttributionTouchpoint,
      recordConversionEvent: this.recordConversionEvent,
      signContactLinkToken: options.signContactLinkToken,
      now: this.now,
    };
  }

  async createFunnel(params: {
    workspaceId: string;
    organizationId: string;
    userId?: string;
    rawInput: unknown;
  }): Promise<StoredFunnelPage> {
    const parsed = FunnelCreateSchema.parse(params.rawInput);

    const blockIds = new Set<string>();
    for (const block of parsed.blocks) {
      if (blockIds.has(block.id)) {
        throw new FunnelsError(400, `Duplicate block id "${block.id}"`, 'DUPLICATE_BLOCK_ID');
      }
      blockIds.add(block.id);
    }

    if (parsed.subjectId && !isValidObjectIdValue(parsed.subjectId)) {
      throw new FunnelsError(400, 'Invalid subjectId', 'VALIDATION_ERROR');
    }
    if (parsed.customDomainId) {
      if (!isValidObjectIdValue(parsed.customDomainId)) {
        throw new FunnelsError(400, 'Invalid customDomainId', 'VALIDATION_ERROR');
      }
      const dom = await this.store.findCustomDomainById(params.workspaceId, parsed.customDomainId);
      if (!dom) {
        throw new FunnelsError(404, 'Custom domain not found', 'DOMAIN_NOT_FOUND');
      }
    }

    return this.store.createFunnel({
      workspaceId: params.workspaceId,
      organizationId: params.organizationId,
      name: parsed.name,
      slug: parsed.slug,
      subjectId: parsed.subjectId,
      blocks: parsed.blocks,
      metaPixelId: parsed.metaPixelId,
      ga4MeasurementId: parsed.ga4MeasurementId,
      turnstileEnabled: parsed.turnstileEnabled,
      gdprConsentRequired: parsed.gdprConsentRequired,
      customDomainId: parsed.customDomainId,
      status: parsed.status,
      createdByUserId: params.userId,
    });
  }

  async listFunnels(workspaceId: string, rawQuery?: unknown): Promise<StoredFunnelPage[]> {
    const query = ListFunnelsQuerySchema.parse(rawQuery ?? {});
    return this.store.listFunnels(workspaceId, query);
  }

  async createShortLink(params: {
    workspaceId: string;
    organizationId: string;
    userId?: string;
    rawInput: unknown;
  }): Promise<StoredShortLink> {
    const parsed = ShortLinkCreateSchema.parse(params.rawInput);
    const safeDestinationUrl = assertSafeShortLinkUrl(parsed.destinationUrl);

    if (parsed.adCampaignId && !isValidObjectIdValue(parsed.adCampaignId)) {
      throw new FunnelsError(400, 'Invalid adCampaignId', 'VALIDATION_ERROR');
    }
    if (parsed.funnelId) {
      if (!isValidObjectIdValue(parsed.funnelId)) {
        throw new FunnelsError(400, 'Invalid funnelId', 'VALIDATION_ERROR');
      }
      const funnel = await this.store.findFunnelById(params.workspaceId, parsed.funnelId);
      if (!funnel) {
        throw new FunnelsError(404, 'Funnel not found', 'FUNNEL_NOT_FOUND');
      }
    }

    const code = parsed.code ?? randomBytes(6).toString('base64url');
    return this.store.createShortLink({
      workspaceId: params.workspaceId,
      organizationId: params.organizationId,
      code,
      destinationUrl: safeDestinationUrl,
      title: parsed.title,
      utmSource: parsed.utmSource,
      utmMedium: parsed.utmMedium,
      utmCampaign: parsed.utmCampaign,
      adCampaignId: parsed.adCampaignId,
      funnelId: parsed.funnelId,
      createdByUserId: params.userId,
    });
  }

  async listShortLinks(workspaceId: string, rawQuery?: unknown): Promise<StoredShortLink[]> {
    const query = ListShortLinksQuerySchema.parse(rawQuery ?? {});
    return this.store.listShortLinks(workspaceId, query.limit);
  }

  async createCustomDomain(params: {
    workspaceId: string;
    organizationId: string;
    userId?: string;
    rawInput: unknown;
  }): Promise<StoredCustomDomain> {
    const parsed = CustomDomainCreateSchema.parse(params.rawInput);
    const hostname = assertSafeCustomDomainHost(parsed.hostname);

    if (parsed.targetFunnelId) {
      if (!isValidObjectIdValue(parsed.targetFunnelId)) {
        throw new FunnelsError(400, 'Invalid targetFunnelId', 'VALIDATION_ERROR');
      }
      const funnel = await this.store.findFunnelById(params.workspaceId, parsed.targetFunnelId);
      if (!funnel) {
        throw new FunnelsError(404, 'Target funnel not found', 'FUNNEL_NOT_FOUND');
      }
    }

    if (await this.store.existsCustomDomainByHostname(hostname)) {
      throw new FunnelsError(
        409,
        `Custom domain "${hostname}" is already registered`,
        'DOMAIN_CONFLICT'
      );
    }

    const provisioned = await this.domainProvider.provisionDomain({
      hostname,
      provider: parsed.provider,
    });
    const now = this.now();

    return this.store.createCustomDomain({
      workspaceId: params.workspaceId,
      organizationId: params.organizationId,
      hostname,
      purpose: parsed.purpose,
      provider: parsed.provider,
      targetFunnelId: parsed.targetFunnelId,
      status: provisioned.status,
      providerDomainId: provisioned.providerDomainId,
      cnameTarget: provisioned.cnameTarget,
      txtVerificationName: provisioned.txtVerificationName,
      txtVerificationValue: provisioned.txtVerificationValue,
      sslStatus: provisioned.sslStatus,
      lastCheckedAt: now,
      ...(provisioned.status === 'ACTIVE' ? { verifiedAt: now } : {}),
      createdByUserId: params.userId,
    });
  }

  async listCustomDomains(workspaceId: string): Promise<StoredCustomDomain[]> {
    return this.store.listCustomDomains(workspaceId);
  }

  async verifyCustomDomain(workspaceId: string, domainId: string): Promise<StoredCustomDomain> {
    const existing = await this.store.findCustomDomainById(workspaceId, domainId);
    if (!existing) {
      throw new FunnelsError(404, 'Custom domain not found', 'DOMAIN_NOT_FOUND');
    }

    const now = this.now();
    try {
      const result = await this.domainProvider.verifyDomain({
        hostname: existing.hostname,
        provider: existing.provider,
        providerDomainId: existing.providerDomainId,
      });

      const updated = await this.store.updateCustomDomain(workspaceId, domainId, {
        status: result.status,
        providerDomainId: result.providerDomainId,
        cnameTarget: result.cnameTarget,
        txtVerificationName: result.txtVerificationName,
        txtVerificationValue: result.txtVerificationValue,
        sslStatus: result.sslStatus,
        lastCheckedAt: now,
        ...(result.status === 'ACTIVE' ? { verifiedAt: existing.verifiedAt ?? now } : {}),
        lastError: null,
      });
      if (!updated) {
        throw new FunnelsError(404, 'Custom domain not found', 'DOMAIN_NOT_FOUND');
      }
      return updated;
    } catch (err) {
      if (err instanceof DomainProviderError) {
        await this.store.updateCustomDomain(workspaceId, domainId, {
          status: 'FAILED',
          lastCheckedAt: now,
          lastError: err.message,
        });
      }
      throw err;
    }
  }

  bookFunnelAppointment(params: {
    workspaceId: string;
    organizationId: string;
    funnelId: string;
    rawInput: unknown;
  }) {
    return handleFunnelBooking(
      {
        store: this.store,
        bookingClient: this.bookingClient,
        recordAttributionTouchpoint: this.recordAttributionTouchpoint,
        recordConversionEvent: this.recordConversionEvent,
        now: this.now,
      },
      params
    );
  }

  getPublicFunnelBySlug(slug: string): Promise<PublicFunnelView> {
    return handlePublicFunnelLookup(this.publicDeps, slug);
  }

  submitPublicFunnel(params: {
    slug: string;
    rawInput: unknown;
    remoteIp?: string;
    userAgent?: string;
  }) {
    return handlePublicFunnelSubmit(this.publicDeps, params);
  }

  resolveShortLinkRedirect(code: string) {
    return handlePublicShortLinkRedirect(this.publicDeps, code);
  }

  resolvePublicDomain(rawQuery: unknown) {
    return handlePublicDomainResolve(this.publicDeps, rawQuery);
  }
}
