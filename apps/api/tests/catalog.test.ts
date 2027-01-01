import { afterEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import mongoose from 'mongoose';
import { INDUSTRY_PACK_IDS, getRegulationProfile } from '@intellivia/shared';
import { BrandKitModel } from '../src/models/brand-kit.model.js';
import { MarketingSubjectModel } from '../src/models/marketing-subject.model.js';
import {
  BrandKitService,
  createMongoBrandKitStore,
  type BrandKitStore,
  type StoredBrandKit,
} from '../src/modules/catalog/brand-kit.service.js';
import {
  SubjectService,
  buildCatalogPayload,
  validateSubjectByType,
  type StoredMarketingSubject,
  type SubjectStore,
} from '../src/modules/catalog/subject.service.js';

function createInMemoryBrandKitStore(): BrandKitStore & { records: Map<string, StoredBrandKit> } {
  const records = new Map<string, StoredBrandKit>();
  return {
    records,
    async findByWorkspaceId(workspaceId) {
      const found = records.get(workspaceId);
      return found ? { ...found } : null;
    },
    async upsertByWorkspaceId(workspaceId, data) {
      const existing = records.get(workspaceId);
      const now = new Date();
      const base: Record<string, unknown> = existing
        ? { ...existing }
        : {
            id: new mongoose.Types.ObjectId().toHexString(),
            workspaceId,
            primaryColor: '#0F172A',
            watermarkEnabled: false,
            defaultAspectRatios: ['1:1', '4:5'],
            tone: 'authoritative',
            targetAudiences: [],
            valuePropositions: [],
            proofPoints: [],
            ctaStyles: [],
            prohibitedClaims: [],
            mandatoryDisclaimers: [],
            aiDisclosureEnabled: false,
            primaryLanguage: 'en-GB',
            spellingVariant: 'en-GB',
            currency: 'GBP',
            contentPillars: [],
            suggestedSequences: [],
            posterArchetypes: [],
            funnelTemplates: [],
            createdAt: now,
          };

      for (const [key, value] of Object.entries(data)) {
        if (value === undefined) continue;
        if (value === null) {
          delete base[key];
        } else {
          base[key] = Array.isArray(value) ? [...value] : value;
        }
      }
      base.updatedAt = now;

      const stored = base as unknown as StoredBrandKit;
      records.set(workspaceId, stored);
      return { ...stored };
    },
  };
}

function createInMemorySubjectStore(): SubjectStore & { records: Map<string, StoredMarketingSubject> } {
  const records = new Map<string, StoredMarketingSubject>();
  return {
    records,
    async listByWorkspace(workspaceId, filter) {
      const searchLower = filter?.search?.toLowerCase();
      const results: StoredMarketingSubject[] = [];
      for (const rec of records.values()) {
        if (rec.workspaceId !== workspaceId) continue;
        if (filter?.subjectType && rec.subjectType !== filter.subjectType) continue;
        if (filter?.status && rec.status !== filter.status) continue;
        if (filter?.category && rec.category !== filter.category) continue;
        if (searchLower) {
          const hay = `${rec.title} ${rec.subtitle ?? ''} ${rec.description ?? ''}`.toLowerCase();
          if (!hay.includes(searchLower)) continue;
        }
        results.push({ ...rec });
      }
      return results.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
    },
    async findById(workspaceId, subjectId) {
      const found = records.get(subjectId);
      if (!found || found.workspaceId !== workspaceId) return null;
      return { ...found };
    },
    async create(data) {
      const id = new mongoose.Types.ObjectId().toHexString();
      const now = new Date();
      const stored: StoredMarketingSubject = {
        ...data,
        id,
        pricing: data.pricing ? { ...data.pricing } : undefined,
        mediaAssets: [...data.mediaAssets],
        attributes: { ...data.attributes },
        complianceFacts: [...data.complianceFacts],
        createdAt: now,
        updatedAt: now,
      };
      records.set(id, stored);
      return { ...stored };
    },
    async updateById(workspaceId, subjectId, data) {
      const existing = records.get(subjectId);
      if (!existing || existing.workspaceId !== workspaceId) return null;
      const updated: StoredMarketingSubject = {
        ...existing,
        ...data,
        pricing: data.pricing ? { ...data.pricing } : undefined,
        mediaAssets: [...data.mediaAssets],
        attributes: { ...data.attributes },
        complianceFacts: [...data.complianceFacts],
        updatedAt: new Date(),
      };
      records.set(subjectId, updated);
      return { ...updated };
    },
    async deleteById(workspaceId, subjectId) {
      const existing = records.get(subjectId);
      if (!existing || existing.workspaceId !== workspaceId) return false;
      records.delete(subjectId);
      return true;
    },
  };
}
import { registerCatalogRoutes } from '../src/modules/catalog/catalog.routes.js';
import { MissingTenantScopeError } from '../src/plugins/tenant-plugin.js';
import { configureAuthGuard, signAccessToken } from '../src/plugins/auth-guard.js';
import { createInMemoryAuthStore, TEST_JWT_SECRET } from './helpers/auth-test-app.js';

describe('BrandKit + polymorphic MarketingSubject catalog', () => {
  it('supports healthcare consultation in UK and D2C SKU in India with verified complianceFacts', () => {
    const clinic = validateSubjectByType({
      subjectType: 'profession_consultation',
      title: 'Private Dental Implant Consult',
      pricing: { amount: 150, currency: 'GBP', billingPeriod: 'one_time' },
      attributes: { practitioner: 'Dr. Smith', clinicCity: 'London' },
      complianceFacts: ['GDC registered clinic'],
    });
    const sku = validateSubjectByType({
      subjectType: 'product',
      title: 'Ayurvedic Hair Serum',
      pricing: { amount: 899, currency: 'INR', billingPeriod: 'one_time' },
      attributes: { sku: 'AHS-100', stock: 45 },
      complianceFacts: ['Dermatologically tested batch #42'],
    });
    expect(buildCatalogPayload(clinic).currency).toBe('GBP');
    expect(buildCatalogPayload(sku).attributes.sku).toBe('AHS-100');
  });

  it('rejects prototype-polluting attributes, non-http(s) URLs, and invalid typed product attributes', () => {
    const protoPayload = JSON.parse(
      '{"subjectType":"product","title":"Serum","attributes":{"__proto__":{"polluted":true}}}'
    );
    expect(() => validateSubjectByType(protoPayload)).toThrow();

    expect(() =>
      validateSubjectByType({
        subjectType: 'product',
        title: 'Serum',
        attributes: { nested: JSON.parse('{"constructor":{"prototype":{"x":1}}}') },
      })
    ).toThrow();

    expect(() =>
      validateSubjectByType({
        subjectType: 'service',
        title: 'Audit',
        landingUrl: 'javascript:alert(1)',
      })
    ).toThrow();

    expect(() =>
      validateSubjectByType({
        subjectType: 'service',
        title: 'Audit',
        bookingUrl: 'data:text/html,<h1>x</h1>',
      })
    ).toThrow();

    expect(() =>
      validateSubjectByType({
        subjectType: 'product',
        title: 'Serum',
        mediaAssets: ['ftp://files.example.com/serum.png'],
      })
    ).toThrow();

    expect(() =>
      validateSubjectByType({
        subjectType: 'product',
        title: 'Serum',
        attributes: { sku: 'AHS-100', stock: -5 },
      })
    ).toThrow();
  });

  it('attaches tenantPlugin and unique workspaceId index on BrandKit and MarketingSubject models', async () => {
    await expect(BrandKitModel.find({})).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(BrandKitModel.aggregate([{ $group: { _id: '$tone' } }])).rejects.toBeInstanceOf(
      MissingTenantScopeError
    );

    await expect(MarketingSubjectModel.find({})).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(
      MarketingSubjectModel.aggregate([{ $group: { _id: '$subjectType' } }])
    ).rejects.toBeInstanceOf(MissingTenantScopeError);

    const uniqueWsIndex = BrandKitModel.schema
      .indexes()
      .find(([spec, opts]) => spec.workspaceId === 1 && opts?.unique === true);
    expect(uniqueWsIndex).toBeDefined();

    const wsId = new mongoose.Types.ObjectId();
    const validBrandKit = new BrandKitModel({
      workspaceId: wsId,
      brandName: 'Northstar Dental',
      primaryColor: '#0F172A',
      lightLogoUrl: 'https://cdn.example.com/logo-light.svg',
      tone: 'clinical',
      currency: 'GBP',
    });
    await expect(validBrandKit.validate()).resolves.toBeUndefined();

    const badBrandKit = new BrandKitModel({
      workspaceId: wsId,
      brandName: 'Northstar Dental',
      lightLogoUrl: 'javascript:alert(1)',
    });
    await expect(badBrandKit.validate()).rejects.toBeDefined();

    const validSubject = new MarketingSubjectModel({
      workspaceId: wsId,
      subjectType: 'property',
      title: 'Skyline Residence 3B',
      pricing: { amount: 450000, currency: 'GBP', billingPeriod: 'one_time' },
      landingUrl: 'https://example.com/skyline-3b',
      mediaAssets: ['https://cdn.example.com/skyline-1.jpg'],
      attributes: { bedrooms: 3, carpetAreaSqFt: 1450 },
      complianceFacts: ['EPC Rating A'],
    });
    await expect(validSubject.validate()).resolves.toBeUndefined();
  });

  it('aligns validateSubjectByType and MarketingSubjectModel.validate() on nested arrays, limits, and unsafe values', async () => {
    const wsId = new mongoose.Types.ObjectId();
    const nestedArrayInput = {
      subjectType: 'profession_consultation' as const,
      title: 'Physiotherapy Session',
      attributes: { slots: [['09:00', '10:00'], ['14:00', '15:00']] },
    };

    const validated = validateSubjectByType(nestedArrayInput);
    expect(validated.attributes.slots).toEqual([
      ['09:00', '10:00'],
      ['14:00', '15:00'],
    ]);

    const docWithNestedArrays = new MarketingSubjectModel({
      workspaceId: wsId,
      ...validated,
    });
    await expect(docWithNestedArrays.validate()).resolves.toBeUndefined();

    // Reject prototype keys inside nested arrays in both service and Mongoose model
    const nestedProtoInArray = {
      subjectType: 'service' as const,
      title: 'Unsafe Nested Array',
      attributes: {
        items: [[JSON.parse('{"constructor":{"bad":true}}')]],
      },
    };
    expect(() => validateSubjectByType(nestedProtoInArray)).toThrow();
    await expect(
      new MarketingSubjectModel({
        workspaceId: wsId,
        ...nestedProtoInArray,
      }).validate()
    ).rejects.toBeDefined();

    // Reject non-finite numbers inside nested arrays in both service and Mongoose model
    const nestedNaNInArray = {
      subjectType: 'service' as const,
      title: 'Unsafe Number In Array',
      attributes: { matrix: [[1, Number.NaN]] },
    };
    expect(() => validateSubjectByType(nestedNaNInArray)).toThrow();
    await expect(
      new MarketingSubjectModel({
        workspaceId: wsId,
        ...nestedNaNInArray,
      }).validate()
    ).rejects.toBeDefined();

    // Reject excessive nesting depth (> 5) in both service and Mongoose model
    const tooDeepArrays = {
      subjectType: 'service' as const,
      title: 'Too Deep Nested Array',
      attributes: { deep: [[[[['too-deep']]]]] },
    };
    expect(() => validateSubjectByType(tooDeepArrays)).toThrow();
    await expect(
      new MarketingSubjectModel({
        workspaceId: wsId,
        ...tooDeepArrays,
      }).validate()
    ).rejects.toBeDefined();
  });
});

describe('Catalog HTTP routes, IndustryPack seeding, RBAC, and tenant isolation', () => {
  const appsToClose: Array<{ close: () => Promise<void> }> = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    while (appsToClose.length > 0) {
      await appsToClose.pop()?.close();
    }
  });

  async function buildCatalogTestApp() {
    const authStore = createInMemoryAuthStore();
    const brandKitStore = createInMemoryBrandKitStore();
    const subjectStore = createInMemorySubjectStore();

    const orgAId = new mongoose.Types.ObjectId().toHexString();
    const orgBId = new mongoose.Types.ObjectId().toHexString();
    const wsAId = new mongoose.Types.ObjectId().toHexString();
    const wsBId = new mongoose.Types.ObjectId().toHexString();
    const adminAId = new mongoose.Types.ObjectId().toHexString();
    const managerAId = new mongoose.Types.ObjectId().toHexString();
    const creatorAId = new mongoose.Types.ObjectId().toHexString();
    const analystAId = new mongoose.Types.ObjectId().toHexString();
    const ownerBId = new mongoose.Types.ObjectId().toHexString();

    const uk = getRegulationProfile('GB');
    const india = getRegulationProfile('IN');

    authStore.seedOrganization({
      id: orgAId,
      name: 'Org Alpha',
      slug: 'org-alpha',
      dataRegion: uk.dataRegion,
      billingCountry: 'GB',
      primaryCurrency: uk.currency,
      creditBalance: 0,
      status: 'active',
      ownerUserId: adminAId,
    });
    authStore.seedWorkspace({
      id: wsAId,
      organizationId: orgAId,
      name: 'Alpha Healthcare',
      slug: 'alpha-healthcare',
      country: 'GB',
      currency: uk.currency,
      timezone: uk.defaultTimezone,
      locale: uk.defaultLocale,
      dataRegion: uk.dataRegion,
      status: 'active',
    });
    authStore.seedMembership({
      organizationId: orgAId,
      workspaceId: wsAId,
      userId: adminAId,
      role: 'WORKSPACE_ADMIN',
      status: 'active',
    });
    authStore.seedMembership({
      organizationId: orgAId,
      workspaceId: wsAId,
      userId: managerAId,
      role: 'MARKETING_MANAGER',
      status: 'active',
    });
    authStore.seedMembership({
      organizationId: orgAId,
      workspaceId: wsAId,
      userId: creatorAId,
      role: 'CREATOR',
      status: 'active',
    });
    authStore.seedMembership({
      organizationId: orgAId,
      workspaceId: wsAId,
      userId: analystAId,
      role: 'ANALYST_READONLY',
      status: 'active',
    });

    authStore.seedOrganization({
      id: orgBId,
      name: 'Org Beta',
      slug: 'org-beta',
      dataRegion: india.dataRegion,
      billingCountry: 'IN',
      primaryCurrency: india.currency,
      creditBalance: 0,
      status: 'active',
      ownerUserId: ownerBId,
    });
    authStore.seedWorkspace({
      id: wsBId,
      organizationId: orgBId,
      name: 'Beta D2C',
      slug: 'beta-d2c',
      country: 'IN',
      currency: india.currency,
      timezone: india.defaultTimezone,
      locale: india.defaultLocale,
      dataRegion: india.dataRegion,
      status: 'active',
    });
    authStore.seedMembership({
      organizationId: orgBId,
      workspaceId: wsBId,
      userId: ownerBId,
      role: 'ORG_OWNER',
      status: 'active',
    });

    const app = Fastify({ logger: false });
    await app.register(cookie);
    configureAuthGuard(app, {
      jwtSecret: TEST_JWT_SECRET,
      resolveMembership: (input) => authStore.resolveMembership(input),
    });

    const brandKitService = new BrandKitService({
      store: brandKitStore,
      getWorkspaceDefaults: async (workspaceId) => {
        const ws = authStore.workspaces.get(workspaceId);
        if (!ws) return null;
        return {
          name: ws.name,
          country: ws.country,
          currency: ws.currency,
          locale: ws.locale,
        };
      },
    });
    const subjectService = new SubjectService({
      store: subjectStore,
    });

    registerCatalogRoutes(app, {
      brandKitService,
      subjectService,
      jwtSecret: TEST_JWT_SECRET,
    });

    await app.ready();
    appsToClose.push(app);

    const adminAToken = await signAccessToken(
      { userId: adminAId, organizationId: orgAId, defaultWorkspaceId: wsAId },
      TEST_JWT_SECRET
    );
    const managerAToken = await signAccessToken(
      { userId: managerAId, organizationId: orgAId, defaultWorkspaceId: wsAId },
      TEST_JWT_SECRET
    );
    const creatorAToken = await signAccessToken(
      { userId: creatorAId, organizationId: orgAId, defaultWorkspaceId: wsAId },
      TEST_JWT_SECRET
    );
    const analystAToken = await signAccessToken(
      { userId: analystAId, organizationId: orgAId, defaultWorkspaceId: wsAId },
      TEST_JWT_SECRET
    );
    const ownerBToken = await signAccessToken(
      { userId: ownerBId, organizationId: orgBId, defaultWorkspaceId: wsBId },
      TEST_JWT_SECRET
    );

    return {
      app,
      wsAId,
      wsBId,
      adminAToken,
      managerAToken,
      creatorAToken,
      analystAToken,
      ownerBToken,
    };
  }

  it('lists industry packs, applies pack seeding, and enforces RBAC on BrandKit routes', async () => {
    const { app, wsAId, wsBId, adminAToken, managerAToken, creatorAToken, analystAToken, ownerBToken } =
      await buildCatalogTestApp();

    // Unauthenticated rejected with 401
    expect((await app.inject({ method: 'GET', url: '/api/v1/industry-packs' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/v1/brand-kit' })).statusCode).toBe(401);

    // Authenticated CREATOR can list all 8 industry packs without X-Workspace-Id
    const packsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/industry-packs',
      headers: { authorization: `Bearer ${creatorAToken}` },
    });
    expect(packsRes.statusCode).toBe(200);
    const packsBody = packsRes.json();
    expect(packsBody.industryPacks).toHaveLength(INDUSTRY_PACK_IDS.length);

    // CREATOR and ANALYST_READONLY cannot mutate BrandKit -> 403
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/brand-kit/apply-pack',
          headers: { authorization: `Bearer ${creatorAToken}`, 'x-workspace-id': wsAId },
          payload: { packId: 'healthcare_clinic' },
        })
      ).statusCode
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: 'PUT',
          url: '/api/v1/brand-kit',
          headers: { authorization: `Bearer ${analystAToken}`, 'x-workspace-id': wsAId },
          payload: { brandName: 'Blocked Update' },
        })
      ).statusCode
    ).toBe(403);

    // Initial GET before setup returns null
    const emptyBrandKitRes = await app.inject({
      method: 'GET',
      url: '/api/v1/brand-kit',
      headers: { authorization: `Bearer ${creatorAToken}`, 'x-workspace-id': wsAId },
    });
    expect(emptyBrandKitRes.statusCode).toBe(200);
    expect(emptyBrandKitRes.json().brandKit).toBeNull();

    // MARKETING_MANAGER applies healthcare_clinic pack to UK workspace -> seeds GB defaults & pack pillars
    const applyRes = await app.inject({
      method: 'POST',
      url: '/api/v1/brand-kit/apply-pack',
      headers: { authorization: `Bearer ${managerAToken}`, 'x-workspace-id': wsAId },
      payload: { packId: 'healthcare_clinic' },
    });
    expect(applyRes.statusCode).toBe(200);
    const applied = applyRes.json();
    expect(applied.brandKit.workspaceId).toBe(wsAId);
    expect(applied.brandKit.brandName).toBe('Alpha Healthcare');
    expect(applied.brandKit.industryPackId).toBe('healthcare_clinic');
    expect(applied.brandKit.tone).toBe('clinical');
    expect(applied.brandKit.currency).toBe('GBP');
    expect(applied.brandKit.aiDisclosureEnabled).toBe(true);
    expect(applied.brandKit.prohibitedClaims).toContain('guaranteed cure');
    expect(applied.brandKit.mandatoryDisclaimers.length).toBeGreaterThan(0);
    expect(applied.brandKit.contentPillars).toContain('Patient Education');
    expect(applied.pack.defaultSubjectType).toBe('profession_consultation');

    // WORKSPACE_ADMIN updates BrandKit via PUT while rejecting invalid logo URL
    const badPutRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/brand-kit',
      headers: { authorization: `Bearer ${adminAToken}`, 'x-workspace-id': wsAId },
      payload: {
        brandName: 'Alpha Dental Clinic',
        lightLogoUrl: 'javascript:alert(1)',
      },
    });
    expect(badPutRes.statusCode).toBe(400);

    const putRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/brand-kit',
      headers: { authorization: `Bearer ${adminAToken}`, 'x-workspace-id': wsAId },
      payload: {
        brandName: 'Alpha Dental Clinic',
        primaryColor: '#1E3A8A',
        lightLogoUrl: 'https://cdn.example.com/alpha-light.png',
        tone: 'clinical',
        currency: 'GBP',
        industryPackId: 'healthcare_clinic',
      },
    });
    expect(putRes.statusCode).toBe(200);
    expect(putRes.json().brandKit.brandName).toBe('Alpha Dental Clinic');
    expect(putRes.json().brandKit.primaryColor).toBe('#1E3A8A');
    expect(putRes.json().brandKit.contentPillars).toContain('Patient Education');
    expect(putRes.json().brandKit.prohibitedClaims).toContain('guaranteed cure');
    expect(putRes.json().brandKit.mandatoryDisclaimers.length).toBeGreaterThan(0);
    expect(putRes.json().brandKit.aiDisclosureEnabled).toBe(true);

    // Partial PUT omitting compliance guardrails & brandName preserves pack-seeded guardrails, tone, currency, and contentPillars
    const partialPutRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/brand-kit',
      headers: { authorization: `Bearer ${adminAToken}`, 'x-workspace-id': wsAId },
      payload: {
        primaryColor: '#123456',
      },
    });
    expect(partialPutRes.statusCode).toBe(200);
    const partialKit = partialPutRes.json().brandKit;
    expect(partialKit.primaryColor).toBe('#123456');
    expect(partialKit.brandName).toBe('Alpha Dental Clinic');
    expect(partialKit.lightLogoUrl).toBe('https://cdn.example.com/alpha-light.png');
    expect(partialKit.tone).toBe('clinical');
    expect(partialKit.currency).toBe('GBP');
    expect(partialKit.aiDisclosureEnabled).toBe(true);
    expect(partialKit.prohibitedClaims).toContain('guaranteed cure');
    expect(partialKit.mandatoryDisclaimers.length).toBeGreaterThan(0);
    expect(partialKit.contentPillars).toContain('Patient Education');

    // Explicit null clears optional fields like lightLogoUrl while preserving everything else
    const clearLogoRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/brand-kit',
      headers: { authorization: `Bearer ${adminAToken}`, 'x-workspace-id': wsAId },
      payload: {
        lightLogoUrl: null,
      },
    });
    expect(clearLogoRes.statusCode).toBe(200);
    expect(clearLogoRes.json().brandKit.lightLogoUrl).toBeUndefined();
    expect(clearLogoRes.json().brandKit.primaryColor).toBe('#123456');
    expect(clearLogoRes.json().brandKit.prohibitedClaims).toContain('guaranteed cure');

    // Workspace B still has no BrandKit and cannot read Workspace A's BrandKit via header tampering
    const crossHeaderRes = await app.inject({
      method: 'GET',
      url: '/api/v1/brand-kit',
      headers: { authorization: `Bearer ${ownerBToken}`, 'x-workspace-id': wsAId },
    });
    expect(crossHeaderRes.statusCode).toBe(403);

    const wsBEmptyRes = await app.inject({
      method: 'GET',
      url: '/api/v1/brand-kit',
      headers: { authorization: `Bearer ${ownerBToken}`, 'x-workspace-id': wsBId },
    });
    expect(wsBEmptyRes.statusCode).toBe(200);
    expect(wsBEmptyRes.json().brandKit).toBeNull();
  });

  it('enforces CRUD, filtering, RBAC, and tenant isolation on polymorphic MarketingSubject routes', async () => {
    const { app, wsAId, wsBId, managerAToken, creatorAToken, ownerBToken } =
      await buildCatalogTestApp();

    // CREATOR cannot create a subject -> 403
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/subjects',
          headers: { authorization: `Bearer ${creatorAToken}`, 'x-workspace-id': wsAId },
          payload: { subjectType: 'service', title: 'Forbidden Create' },
        })
      ).statusCode
    ).toBe(403);

    // MARKETING_MANAGER creates consultation + course subjects in Workspace A
    const createConsult = await app.inject({
      method: 'POST',
      url: '/api/v1/subjects',
      headers: { authorization: `Bearer ${managerAToken}`, 'x-workspace-id': wsAId },
      payload: {
        subjectType: 'profession_consultation',
        title: 'Private Dental Implant Consult',
        category: 'Implantology',
        pricing: { amount: 150, currency: 'GBP', billingPeriod: 'one_time' },
        bookingUrl: 'https://example.com/book-implant',
        attributes: { practitioner: 'Dr. Smith', clinicCity: 'London' },
        complianceFacts: ['GDC registered clinic'],
      },
    });
    expect(createConsult.statusCode).toBe(201);
    const consultId = createConsult.json().subject.id as string;

    const createEvent = await app.inject({
      method: 'POST',
      url: '/api/v1/subjects',
      headers: { authorization: `Bearer ${managerAToken}`, 'x-workspace-id': wsAId },
      payload: {
        subjectType: 'course_event',
        title: 'Oral Hygiene Workshop',
        pricing: { amount: 0, currency: 'GBP', billingPeriod: 'one_time' },
        attributes: { capacity: 30, format: 'webinar' },
        status: 'draft',
      },
    });
    expect(createEvent.statusCode).toBe(201);

    // CREATOR can list and filter subjects -> 200
    const listFiltered = await app.inject({
      method: 'GET',
      url: '/api/v1/subjects?subjectType=profession_consultation&search=implant',
      headers: { authorization: `Bearer ${creatorAToken}`, 'x-workspace-id': wsAId },
    });
    expect(listFiltered.statusCode).toBe(200);
    expect(listFiltered.json().subjects).toHaveLength(1);
    expect(listFiltered.json().subjects[0].id).toBe(consultId);

    // CREATOR can GET single subject -> 200, but cannot PATCH or DELETE -> 403
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/subjects/${consultId}`,
          headers: { authorization: `Bearer ${creatorAToken}`, 'x-workspace-id': wsAId },
        })
      ).statusCode
    ).toBe(200);

    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/subjects/${consultId}`,
          headers: { authorization: `Bearer ${creatorAToken}`, 'x-workspace-id': wsAId },
          payload: { title: 'Blocked Patch' },
        })
      ).statusCode
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: 'DELETE',
          url: `/api/v1/subjects/${consultId}`,
          headers: { authorization: `Bearer ${creatorAToken}`, 'x-workspace-id': wsAId },
        })
      ).statusCode
    ).toBe(403);

    // MARKETING_MANAGER patches subject -> 200, and invalid prototype key in patch -> 400
    const protoPatch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/subjects/${consultId}`,
      headers: {
        authorization: `Bearer ${managerAToken}`,
        'x-workspace-id': wsAId,
        'content-type': 'application/json',
      },
      payload: '{"attributes":{"__proto__":{"x":1}}}',
    });
    expect(protoPatch.statusCode).toBe(400);

    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/subjects/${consultId}`,
      headers: { authorization: `Bearer ${managerAToken}`, 'x-workspace-id': wsAId },
      payload: {
        pricing: { amount: 175, currency: 'GBP', billingPeriod: 'one_time' },
        complianceFacts: ['GDC registered clinic', 'CQC inspected'],
      },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().subject.pricing.amount).toBe(175);
    expect(patchRes.json().subject.complianceFacts).toHaveLength(2);

    // Workspace B cannot view, update, or delete Workspace A's subject -> 404
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/subjects/${consultId}`,
          headers: { authorization: `Bearer ${ownerBToken}`, 'x-workspace-id': wsBId },
        })
      ).statusCode
    ).toBe(404);

    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/subjects/${consultId}`,
          headers: { authorization: `Bearer ${ownerBToken}`, 'x-workspace-id': wsBId },
          payload: { title: 'Cross Tenant Tamper' },
        })
      ).statusCode
    ).toBe(404);

    expect(
      (
        await app.inject({
          method: 'DELETE',
          url: `/api/v1/subjects/${consultId}`,
          headers: { authorization: `Bearer ${ownerBToken}`, 'x-workspace-id': wsBId },
        })
      ).statusCode
    ).toBe(404);

    // MARKETING_MANAGER deletes subject in Workspace A -> 200, subsequent GET -> 404
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/subjects/${consultId}`,
      headers: { authorization: `Bearer ${managerAToken}`, 'x-workspace-id': wsAId },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json()).toEqual({ ok: true, id: consultId });

    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/subjects/${consultId}`,
          headers: { authorization: `Bearer ${creatorAToken}`, 'x-workspace-id': wsAId },
        })
      ).statusCode
    ).toBe(404);
  });

  it('createMongoBrandKitStore omits undefined from $set, uses $unset on null, and matches in-memory store behavior', async () => {
    const wsId = new mongoose.Types.ObjectId().toHexString();
    const actorId = new mongoose.Types.ObjectId().toHexString();
    const wsDefaults = async () => ({
      name: 'Alpha Healthcare',
      country: 'GB' as const,
      currency: 'GBP' as const,
      locale: 'en-GB',
    });

    const recordedUpdates: Array<Record<string, unknown>> = [];
    const mongoDocs = new Map<string, Record<string, unknown>>();

    vi.spyOn(BrandKitModel, 'findOne').mockImplementation((filter: Record<string, unknown>) => {
      const key = String(filter.workspaceId);
      const doc = mongoDocs.get(key) ?? null;
      return {
        lean: async () => (doc ? { ...doc } : null),
      } as unknown as ReturnType<typeof BrandKitModel.findOne>;
    });

    vi.spyOn(BrandKitModel, 'findOneAndUpdate').mockImplementation(
      (filter: Record<string, unknown>, update: Record<string, unknown>) => {
        recordedUpdates.push(update);
        const key = String(filter.workspaceId);
        const existing = mongoDocs.get(key);
        const now = new Date();
        const next: Record<string, unknown> = existing
          ? { ...existing }
          : {
              _id: new mongoose.Types.ObjectId(),
              workspaceId: new mongoose.Types.ObjectId(key),
              watermarkEnabled: false,
              defaultAspectRatios: ['1:1', '4:5'],
              tone: 'authoritative',
              targetAudiences: [],
              valuePropositions: [],
              proofPoints: [],
              ctaStyles: [],
              prohibitedClaims: [],
              mandatoryDisclaimers: [],
              aiDisclosureEnabled: false,
              primaryLanguage: 'en-GB',
              spellingVariant: 'en-GB',
              currency: 'GBP',
              contentPillars: [],
              suggestedSequences: [],
              posterArchetypes: [],
              funnelTemplates: [],
              createdAt: now,
            };

        const setOnInsert = update.$setOnInsert as Record<string, unknown> | undefined;
        if (!existing && setOnInsert) {
          for (const [k, v] of Object.entries(setOnInsert)) {
            if (k === 'workspaceId' && typeof v === 'string') {
              next[k] = new mongoose.Types.ObjectId(v);
            } else {
              next[k] = v;
            }
          }
        }
        const setObj = update.$set as Record<string, unknown> | undefined;
        if (setObj) {
          for (const [k, v] of Object.entries(setObj)) {
            if (k === 'updatedByUserId' && typeof v === 'string') {
              next[k] = new mongoose.Types.ObjectId(v);
            } else {
              next[k] = Array.isArray(v) ? [...v] : v;
            }
          }
        }
        const unsetObj = update.$unset as Record<string, unknown> | undefined;
        if (unsetObj) {
          for (const k of Object.keys(unsetObj)) {
            delete next[k];
          }
        }
        next.updatedAt = now;
        mongoDocs.set(key, next);
        return {
          lean: async () => ({ ...next }),
        } as unknown as ReturnType<typeof BrandKitModel.findOneAndUpdate>;
      }
    );

    const mongoService = new BrandKitService({
      store: createMongoBrandKitStore(),
      getWorkspaceDefaults: wsDefaults,
    });
    const memoryService = new BrandKitService({
      store: createInMemoryBrandKitStore(),
      getWorkspaceDefaults: wsDefaults,
    });

    const mongoPack = await mongoService.applyIndustryPack(wsId, { packId: 'healthcare_clinic' }, actorId);
    const memoryPack = await memoryService.applyIndustryPack(wsId, { packId: 'healthcare_clinic' }, actorId);

    // Partial update setting primaryColor + lightLogoUrl while omitting compliance guardrails
    const mongoUpdated = await mongoService.upsertBrandKit(
      wsId,
      {
        primaryColor: '#123456',
        lightLogoUrl: 'https://cdn.example.com/logo.png',
      } as unknown as Parameters<BrandKitService['upsertBrandKit']>[1],
      actorId
    );
    const memoryUpdated = await memoryService.upsertBrandKit(
      wsId,
      {
        primaryColor: '#123456',
        lightLogoUrl: 'https://cdn.example.com/logo.png',
      } as unknown as Parameters<BrandKitService['upsertBrandKit']>[1],
      actorId
    );

    // Clear lightLogoUrl explicitly via null
    const mongoCleared = await mongoService.upsertBrandKit(
      wsId,
      { lightLogoUrl: null } as unknown as Parameters<BrandKitService['upsertBrandKit']>[1],
      actorId
    );
    const memoryCleared = await memoryService.upsertBrandKit(
      wsId,
      { lightLogoUrl: null } as unknown as Parameters<BrandKitService['upsertBrandKit']>[1],
      actorId
    );

    // Assert zero undefined values ever entered $set across all operations
    expect(recordedUpdates).toHaveLength(3);
    for (const updateOp of recordedUpdates) {
      const setPayload = updateOp.$set as Record<string, unknown> | undefined;
      if (setPayload) {
        for (const [key, val] of Object.entries(setPayload)) {
          expect(val, `$set.${key} must not be undefined`).not.toBeUndefined();
        }
      }
    }

    // Assert the clear call used $unset: { lightLogoUrl: 1 } and omitted lightLogoUrl from $set
    expect(recordedUpdates[2].$unset).toEqual({ lightLogoUrl: 1 });
    expect((recordedUpdates[2].$set as Record<string, unknown> | undefined)?.lightLogoUrl).toBeUndefined();

    // Assert Mongo and in-memory stores produce identical public BrandKit states (ignoring generated id/timestamps)
    const normalize = ({ id: _i, createdAt: _c, updatedAt: _u, ...rest }: typeof mongoPack.brandKit) => rest;
    expect(normalize(mongoPack.brandKit)).toEqual(normalize(memoryPack.brandKit));
    expect(normalize(mongoUpdated)).toEqual(normalize(memoryUpdated));
    expect(normalize(mongoCleared)).toEqual(normalize(memoryCleared));
    expect(mongoCleared.lightLogoUrl).toBeUndefined();
    expect(mongoCleared.prohibitedClaims).toContain('guaranteed cure');
    expect(mongoCleared.aiDisclosureEnabled).toBe(true);
  });
});
