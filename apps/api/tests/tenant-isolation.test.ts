import { describe, it, expect, afterEach } from 'vitest';
import mongoose from 'mongoose';
import { SignJWT } from 'jose';
import Fastify from 'fastify';
import {
  tenantPlugin,
  MissingTenantScopeError,
  runWithSystemTenantBypass,
  isSystemTenantBypassActive,
  assertTenantFilter,
  assertTenantAggregatePipeline,
  assertTenantBulkWriteOps,
} from '../src/plugins/tenant-plugin.js';
import { OrganizationModel } from '../src/models/organization.model.js';
import { WorkspaceModel } from '../src/models/workspace.model.js';
import { WorkspaceMemberModel } from '../src/models/workspace-member.model.js';
import { UserModel } from '../src/models/user.model.js';
import { RefreshTokenModel } from '../src/models/refresh-token.model.js';
import { ConsentRecordModel } from '../src/models/consent-record.model.js';
import { PrivacyRequestModel } from '../src/models/privacy-request.model.js';
import {
  AuthService,
  classifyDuplicateKeyError,
  hashPassword,
  verifyPassword,
} from '../src/modules/auth/auth.service.js';
import { buildTestAppWithAuthMocks, createInMemoryAuthStore, TEST_JWT_SECRET } from './helpers/auth-test-app.js';
import { configureAuthGuard, requireAuth, requireWorkspaceAuth, signAccessToken } from '../src/plugins/auth-guard.js';

function getTenantProbeModel() {
  if (mongoose.models.TenantProbe) {
    return mongoose.models.TenantProbe;
  }
  const schema = new mongoose.Schema({ title: String });
  schema.plugin(tenantPlugin);
  return mongoose.model('TenantProbe', schema);
}

describe('fail-closed tenant isolation & WorkspaceContext guard', () => {
  const appsToClose: Array<{ close: () => Promise<void> }> = [];

  afterEach(async () => {
    while (appsToClose.length > 0) {
      await appsToClose.pop()?.close();
    }
  });

  it('throws MissingTenantScopeError on find/updateOne/aggregate without workspaceId', async () => {
    const Model = getTenantProbeModel();

    await expect(Model.find({})).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(Model.findOne({ title: 'x' })).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(Model.countDocuments({ title: 'x' })).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(Model.updateOne({ title: 'x' }, { title: 'y' })).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(Model.updateMany({ title: 'x' }, { title: 'y' })).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(Model.deleteOne({ title: 'x' })).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(Model.deleteMany({ title: 'x' })).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(Model.findOneAndUpdate({ title: 'x' }, { title: 'y' })).rejects.toBeInstanceOf(
      MissingTenantScopeError
    );
    await expect(Model.findOneAndDelete({ title: 'x' })).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(Model.findOneAndReplace({ title: 'x' }, { title: 'y' })).rejects.toBeInstanceOf(
      MissingTenantScopeError
    );
    await expect(Model.replaceOne({ title: 'x' }, { title: 'y' })).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(Model.distinct('title', {})).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(Model.estimatedDocumentCount()).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(Model.bulkWrite([{ updateOne: { filter: { title: 'x' }, update: { $set: { title: 'y' } } } }])).rejects.toBeInstanceOf(
      MissingTenantScopeError
    );
    await expect(Model.bulkWrite([{ insertOne: { document: { title: 'unscoped' } } }])).rejects.toBeInstanceOf(
      MissingTenantScopeError
    );
    await expect(Model.findById(new mongoose.Types.ObjectId())).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(Model.aggregate([{ $group: { _id: '$title' } }])).rejects.toBeInstanceOf(MissingTenantScopeError);
  });

  it('rejects bypass attempts via invalid operators, $or, late $match, empty reason, or query options', async () => {
    const Model = getTenantProbeModel();
    const wsId = new mongoose.Types.ObjectId();

    await expect(Model.find({ workspaceId: null })).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(Model.find({ workspaceId: '' })).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(Model.find({ workspaceId: { $ne: wsId } })).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(Model.find({ workspaceId: { $exists: true } })).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(Model.find({ workspaceId: { $in: [] } })).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(Model.find({ workspaceId: { $in: [wsId, null] } })).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(Model.find({ workspaceId: { $eq: wsId, $ne: wsId } })).rejects.toBeInstanceOf(
      MissingTenantScopeError
    );
    await expect(Model.find({ $or: [{ workspaceId: wsId }, { title: 'leak' }] })).rejects.toBeInstanceOf(
      MissingTenantScopeError
    );
    await expect(
      Model.find({ workspaceId: null, $and: [{ workspaceId: wsId }] })
    ).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(Model.find({}).setOptions({ skipTenantCheck: true })).rejects.toBeInstanceOf(MissingTenantScopeError);

    // Non-first stage $match and cross-collection stages must fail closed via real pre('aggregate') hook
    await expect(
      Model.aggregate([{ $match: { title: 'x' } }, { $match: { workspaceId: wsId } }])
    ).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(Model.aggregate([{ $match: { workspaceId: { $ne: wsId } } }])).rejects.toBeInstanceOf(
      MissingTenantScopeError
    );
    await expect(
      Model.aggregate([
        { $match: { workspaceId: wsId } },
        { $lookup: { from: 'other', localField: 'a', foreignField: 'b', as: 'leaked' } },
      ])
    ).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(
      Model.aggregate([
        { $match: { workspaceId: wsId } },
        { $unionWith: { coll: 'other' } },
      ])
    ).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(
      Model.aggregate([
        { $match: { workspaceId: wsId } },
        { $graphLookup: { from: 'other', startWith: '$a', connectFromField: 'a', connectToField: 'b', as: 'leaked' } },
      ])
    ).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(
      Model.aggregate([
        { $match: { workspaceId: wsId } },
        { $facet: { leak: [{ $lookup: { from: 'other', localField: 'a', foreignField: 'b', as: 'x' } }] } },
      ])
    ).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(Model.aggregate([])).rejects.toBeInstanceOf(MissingTenantScopeError);

    // Empty system bypass reason must fail closed
    await expect(runWithSystemTenantBypass('   ', async () => true)).rejects.toThrow(/reason/i);
    expect(isSystemTenantBypassActive()).toBe(false);
  });

  it('requires explicit workspaceId $match in aggregate unless wrapped in system bypass', async () => {
    const Model = getTenantProbeModel();
    const wsId = new mongoose.Types.ObjectId();

    const agg = Model.aggregate([{ $match: { workspaceId: wsId } }]);
    await expect(runWithSystemTenantBypass('test-bypass', async () => agg.pipeline())).resolves.toBeDefined();

    // Direct validator checks confirm valid scopes pass and bypass is scoped to callback
    expect(() => assertTenantFilter({ workspaceId: wsId }, 'TenantProbe', 'find')).not.toThrow();
    expect(() => assertTenantFilter({ workspaceId: wsId.toHexString() }, 'TenantProbe', 'find')).not.toThrow();
    expect(() => assertTenantFilter({ workspaceId: { $eq: wsId } }, 'TenantProbe', 'find')).not.toThrow();
    expect(() => assertTenantFilter({ workspaceId: { $in: [wsId] } }, 'TenantProbe', 'find')).not.toThrow();
    expect(() =>
      assertTenantFilter({ $and: [{ workspaceId: wsId }, { title: 'ok' }] }, 'TenantProbe', 'find')
    ).not.toThrow();
    expect(() => assertTenantAggregatePipeline([{ $match: { workspaceId: wsId } }], 'TenantProbe')).not.toThrow();
    expect(() =>
      assertTenantBulkWriteOps(
        [
          { insertOne: { document: { workspaceId: wsId, title: 'ok' } } },
          { updateOne: { filter: { workspaceId: wsId }, update: { $set: { title: 'ok2' } } } },
          { deleteMany: { filter: { workspaceId: wsId } } },
          { replaceOne: { filter: { workspaceId: wsId }, replacement: { workspaceId: wsId, title: 'ok3' } } },
        ],
        'TenantProbe'
      )
    ).not.toThrow();
    expect(() =>
      assertTenantBulkWriteOps(
        [{ replaceOne: { filter: { workspaceId: wsId }, replacement: { title: 'missing-ws' } } }],
        'TenantProbe'
      )
    ).toThrow(MissingTenantScopeError);

    await runWithSystemTenantBypass('nightly-reconciliation', async () => {
      expect(isSystemTenantBypassActive()).toBe(true);
      expect(() => assertTenantFilter({}, 'TenantProbe', 'find')).not.toThrow();
      expect(() =>
        assertTenantAggregatePipeline(
          [{ $group: { _id: null } }, { $lookup: { from: 'other', localField: 'a', foreignField: 'b', as: 'x' } }],
          'TenantProbe'
        )
      ).not.toThrow();
    });
    expect(isSystemTenantBypassActive()).toBe(false);
  });

  it('configures core tenant and auth Mongoose schemas with required residency, creditBalance, and fail-closed scoping', async () => {
    // Organization (top-level billing/residency pool per Pre-Flight Ruling 1)
    const missingRegionOrg = new OrganizationModel({
      name: 'Missing Region Org',
      slug: 'missing-region',
      billingCountry: 'GB',
      primaryCurrency: 'GBP',
      ownerUserId: new mongoose.Types.ObjectId(),
    });
    await expect(missingRegionOrg.validate()).rejects.toMatchObject({
      errors: { dataRegion: expect.anything() },
    });

    const validOrg = new OrganizationModel({
      name: 'Valid Org',
      slug: 'valid-org',
      dataRegion: 'uk-eu',
      billingCountry: 'GB',
      primaryCurrency: 'GBP',
      ownerUserId: new mongoose.Types.ObjectId(),
    });
    await expect(validOrg.validate()).resolves.toBeUndefined();
    expect(validOrg.creditBalance).toBe(0);
    expect(OrganizationModel.schema.path('creditBalance').options.min).toBe(0);

    // Negative creditBalance rejected
    validOrg.creditBalance = -5;
    await expect(validOrg.validate()).rejects.toMatchObject({
      errors: { creditBalance: expect.anything() },
    });

    // Workspace (top-level entity under Organization)
    expect(WorkspaceModel.schema.path('organizationId')).toBeDefined();
    expect(WorkspaceModel.schema.path('dataRegion')).toBeDefined();

    // User passwordHash is never selected by default
    expect(UserModel.schema.path('passwordHash').options.select).toBe(false);

    // RefreshToken stores tokenHash + familyId + expiresAt TTL
    expect(RefreshTokenModel.schema.path('tokenHash')).toBeDefined();
    expect(RefreshTokenModel.schema.path('familyId')).toBeDefined();
    const ttlIndex = RefreshTokenModel.schema
      .indexes()
      .find(([spec, opts]) => spec.expiresAt === 1 && opts?.expireAfterSeconds === 0);
    expect(ttlIndex).toBeDefined();

    // Workspace-scoped models enforce fail-closed tenantPlugin
    for (const ScopedModel of [WorkspaceMemberModel, ConsentRecordModel, PrivacyRequestModel]) {
      const wsPath = ScopedModel.schema.path('workspaceId');
      expect(wsPath).toBeDefined();
      expect(wsPath.options.required).toBe(true);
      expect(wsPath.options.index).toBe(true);
      expect(wsPath.options.immutable).toBe(true);
      await expect(ScopedModel.find({})).rejects.toBeInstanceOf(MissingTenantScopeError);
    }
  });

  it('returns 403 when JWT user for Org A sends X-Workspace-Id belonging to Org B', async () => {
    const harness = await buildTestAppWithAuthMocks();
    appsToClose.push(harness.app);

    const res = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/brand-kit',
      headers: { authorization: `Bearer ${harness.tokenForUserA}`, 'x-workspace-id': harness.workspaceBId },
    });
    expect(res.statusCode).toBe(403);
  });

  it('enforces Bearer JWT validity, X-Workspace-Id format, RBAC permissions, and populates workspaceContext', async () => {
    const harness = await buildTestAppWithAuthMocks();
    appsToClose.push(harness.app);

    // Missing token -> 401
    const noAuth = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/brand-kit',
      headers: { 'x-workspace-id': harness.workspaceAId },
    });
    expect(noAuth.statusCode).toBe(401);

    // Token signed with wrong secret -> 401
    const forgedToken = await signAccessToken(
      { userId: harness.userAId, organizationId: harness.orgAId, defaultWorkspaceId: harness.workspaceAId },
      'wrong-secret-must-also-be-at-least-32-chars-long'
    );
    const badSig = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/brand-kit',
      headers: { authorization: `Bearer ${forgedToken}`, 'x-workspace-id': harness.workspaceAId },
    });
    expect(badSig.statusCode).toBe(401);

    // Invalid workspaceId format -> 400
    const badWsHeader = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/brand-kit',
      headers: { authorization: `Bearer ${harness.tokenForUserA}`, 'x-workspace-id': 'not-an-object-id' },
    });
    expect(badWsHeader.statusCode).toBe(400);

    // CREATOR lacks billing:manage -> 403
    const forbiddenRbac = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/billing/test-action',
      headers: { authorization: `Bearer ${harness.tokenForCreatorA}`, 'x-workspace-id': harness.workspaceAId },
    });
    expect(forbiddenRbac.statusCode).toBe(403);

    // ORG_OWNER succeeds with populated WorkspaceContext (explicit header)
    const okRes = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/brand-kit',
      headers: { authorization: `Bearer ${harness.tokenForUserA}`, 'x-workspace-id': harness.workspaceAId },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json()).toEqual({
      workspaceContext: {
        organizationId: harness.orgAId,
        workspaceId: harness.workspaceAId,
        userId: harness.userAId,
        role: 'ORG_OWNER',
        dataRegion: 'uk-eu',
      },
    });

    // Omitted X-Workspace-Id falls back to JWT defaultWorkspaceId
    const fallbackRes = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/brand-kit',
      headers: { authorization: `Bearer ${harness.tokenForUserA}` },
    });
    expect(fallbackRes.statusCode).toBe(200);
    expect(fallbackRes.json().workspaceContext.workspaceId).toBe(harness.workspaceAId);

    // Expired JWT -> 401
    const key = new TextEncoder().encode(TEST_JWT_SECRET);
    const expiredJwt = await new SignJWT({ typ: 'access', orgId: harness.orgAId, wsId: harness.workspaceAId })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(harness.userAId)
      .setIssuedAt(Math.floor(Date.now() / 1000) - 3600)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(key);
    const expiredRes = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/brand-kit',
      headers: { authorization: `Bearer ${expiredJwt}`, 'x-workspace-id': harness.workspaceAId },
    });
    expect(expiredRes.statusCode).toBe(401);

    // Wrong typ claim JWT -> 401
    const wrongTypJwt = await new SignJWT({ typ: 'refresh', orgId: harness.orgAId, wsId: harness.workspaceAId })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(harness.userAId)
      .setIssuedAt()
      .setExpirationTime('15m')
      .sign(key);
    const wrongTypRes = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/brand-kit',
      headers: { authorization: `Bearer ${wrongTypJwt}`, 'x-workspace-id': harness.workspaceAId },
    });
    expect(wrongTypRes.statusCode).toBe(401);

    // Suspended Organization -> 403
    const orgA = harness.store.organizations.get(harness.orgAId);
    if (orgA) orgA.status = 'suspended';
    const suspendedRes = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/brand-kit',
      headers: { authorization: `Bearer ${harness.tokenForUserA}`, 'x-workspace-id': harness.workspaceAId },
    });
    expect(suspendedRes.statusCode).toBe(403);
    if (orgA) orgA.status = 'active';

    // Archived Workspace -> 403
    const wsA = harness.store.workspaces.get(harness.workspaceAId);
    if (wsA) wsA.status = 'archived';
    const archivedRes = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/brand-kit',
      headers: { authorization: `Bearer ${harness.tokenForUserA}`, 'x-workspace-id': harness.workspaceAId },
    });
    expect(archivedRes.statusCode).toBe(403);
    if (wsA) wsA.status = 'active';
  });

  it('fails closed with 500 on missing or invalid auth guard config instead of masking as 401', async () => {
    const unconfiguredApp = Fastify({ logger: false });
    appsToClose.push(unconfiguredApp);
    unconfiguredApp.get('/protected', { preHandler: [requireWorkspaceAuth()] }, async () => ({ ok: true }));
    await unconfiguredApp.ready();

    const unsetRes = await unconfiguredApp.inject({
      method: 'GET',
      url: '/protected',
      headers: { authorization: `Bearer ${await signAccessToken({ userId: 'u1', organizationId: 'o1' }, TEST_JWT_SECRET)}` },
    });
    expect(unsetRes.statusCode).toBe(500);

    // Eager validation throws on short JWT_SECRET
    const badConfigApp = Fastify({ logger: false });
    appsToClose.push(badConfigApp);
    expect(() => configureAuthGuard(badConfigApp, { jwtSecret: 'too-short' })).toThrow(/JWT_SECRET/);
    expect(() => requireAuth('too-short')).toThrow(/JWT_SECRET/);

    // Even if authGuardDeps is mutated to a short secret at runtime, returns 500 (never 401)
    badConfigApp.decorate('authGuardDeps', { jwtSecret: 'too-short' });
    badConfigApp.get('/protected-bad-secret', { preHandler: [requireWorkspaceAuth()] }, async () => ({ ok: true }));
    await badConfigApp.ready();
    const shortSecretRes = await badConfigApp.inject({
      method: 'GET',
      url: '/protected-bad-secret',
      headers: { authorization: 'Bearer arbitrary.token.value' },
    });
    expect(shortSecretRes.statusCode).toBe(500);
  });

  it('hashes passwords with scrypt and enforces register/login/refresh-reuse-detection/logout/workspaces routes', async () => {
    const hash = await hashPassword('StrongPass!2027');
    expect(hash.startsWith('scrypt$')).toBe(true);
    expect(hash).not.toContain('StrongPass!2027');
    await expect(verifyPassword('StrongPass!2027', hash)).resolves.toBe(true);
    await expect(verifyPassword('WrongPass!2027', hash)).resolves.toBe(false);
    await expect(verifyPassword('StrongPass!2027', 'malformed')).resolves.toBe(false);
    await expect(
      verifyPassword('StrongPass!2027', `scrypt$N=1048576,r=8,p=1$abcd$${'00'.repeat(64)}`)
    ).resolves.toBe(false);

    const harness = await buildTestAppWithAuthMocks();
    appsToClose.push(harness.app);

    // Register India account -> dataRegion 'in', currency 'INR', HttpOnly cookie
    const regRes = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        email: 'founder@india.example',
        password: 'SecurePassword!99',
        name: 'Aarav Founder',
        organizationName: 'Bharat Growth Studio',
        workspaceName: 'Main Brand',
        country: 'IN',
      },
    });
    expect(regRes.statusCode).toBe(201);
    const setCookie = regRes.headers['set-cookie'];
    expect(String(setCookie)).toMatch(/HttpOnly/i);
    expect(String(setCookie)).toMatch(/intellivia_refresh=/);

    const regBody = regRes.json();
    expect(regBody.organization.dataRegion).toBe('in');
    expect(regBody.organization.primaryCurrency).toBe('INR');
    expect(regBody.organization.creditBalance).toBe(0);
    expect(regBody.workspace.dataRegion).toBe('in');
    expect(regBody.user.passwordHash).toBeUndefined();

    // Duplicate email rejected with 409
    const dupRes = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        email: 'FOUNDER@india.example',
        password: 'SecurePassword!99',
        name: 'Duplicate',
        country: 'IN',
      },
    });
    expect(dupRes.statusCode).toBe(409);

    // Invalid login rejected with 401
    const badLogin = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'founder@india.example', password: 'wrong' },
    });
    expect(badLogin.statusCode).toBe(401);

    // Valid login succeeds
    const loginRes = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'founder@india.example', password: 'SecurePassword!99' },
    });
    expect(loginRes.statusCode).toBe(200);
    const firstRefreshToken = loginRes.json().refreshToken as string;
    const accessToken = loginRes.json().accessToken as string;

    // GET /api/v1/workspaces rejects unauthenticated and returns only own workspaces
    const unauthWs = await harness.app.inject({ method: 'GET', url: '/api/v1/workspaces' });
    expect(unauthWs.statusCode).toBe(401);

    const wsRes = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/workspaces',
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(wsRes.statusCode).toBe(200);
    expect(wsRes.json().workspaces).toHaveLength(1);
    expect(wsRes.json().workspaces[0].workspaceId).toBe(regBody.workspace.id);

    // Refresh rotates token (body flow)
    const refresh1 = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: firstRefreshToken },
    });
    expect(refresh1.statusCode).toBe(200);
    const secondRefreshToken = refresh1.json().refreshToken as string;
    expect(secondRefreshToken).not.toBe(firstRefreshToken);

    // Refresh also works via HttpOnly cookie without body
    const refreshFromCookie = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      headers: { cookie: `intellivia_refresh=${secondRefreshToken}` },
    });
    expect(refreshFromCookie.statusCode).toBe(200);
    const thirdRefreshToken = refreshFromCookie.json().refreshToken as string;
    expect(thirdRefreshToken).not.toBe(secondRefreshToken);

    // Reuse of old rotated token triggers family revocation -> 401
    const reuseAttempt = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: firstRefreshToken },
    });
    expect(reuseAttempt.statusCode).toBe(401);

    // Even the newest token in that compromised family is now revoked -> 401
    const revokedFamilyAttempt = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: thirdRefreshToken },
    });
    expect(revokedFamilyAttempt.statusCode).toBe(401);

    // Cookie-only logout (no JSON body) revokes token family and clears cookie
    const login2 = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'founder@india.example', password: 'SecurePassword!99' },
    });
    const activeRefresh = login2.json().refreshToken as string;
    const logoutRes = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { cookie: `intellivia_refresh=${activeRefresh}` },
    });
    expect(logoutRes.statusCode).toBe(200);
    expect(String(logoutRes.headers['set-cookie'])).toMatch(/intellivia_refresh=;/);

    const postLogoutRefresh = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: activeRefresh },
    });
    expect(postLogoutRefresh.statusCode).toBe(401);

    // Revoked membership during refresh returns 403 and clears refresh cookie
    const login3 = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'founder@india.example', password: 'SecurePassword!99' },
    });
    const revokedMemberRefresh = login3.json().refreshToken as string;
    const memberKey = `${regBody.workspace.id}:${regBody.user.id}`;
    const memberRecord = harness.store.memberships.get(memberKey);
    if (memberRecord) memberRecord.status = 'revoked';

    const revokedMemberRes = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: revokedMemberRefresh },
    });
    expect(revokedMemberRes.statusCode).toBe(403);
    expect(String(revokedMemberRes.headers['set-cookie'])).toMatch(/intellivia_refresh=;/);
    if (memberRecord) memberRecord.status = 'active';

    // Expired refresh token returns 401 WITHOUT revoking sibling token in same family
    const login4 = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'founder@india.example', password: 'SecurePassword!99' },
    });
    const validSiblingRefresh = login4.json().refreshToken as string;
    const { createHash } = await import('node:crypto');
    const validSiblingRecord = harness.store.refreshTokens.get(
      createHash('sha256').update(validSiblingRefresh).digest('hex')
    );
    expect(validSiblingRecord).toBeDefined();
    const expiredRaw = 'expired_refresh_token_value_1234567890';
    const expiredHash = createHash('sha256').update(expiredRaw).digest('hex');
    await harness.store.createRefreshToken({
      userId: regBody.user.id,
      organizationId: regBody.organization.id,
      workspaceId: regBody.workspace.id,
      tokenHash: expiredHash,
      familyId: validSiblingRecord!.familyId,
      expiresAt: new Date(Date.now() - 10_000),
    });
    const expiredRefreshRes = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: expiredRaw },
    });
    expect(expiredRefreshRes.statusCode).toBe(401);
    const siblingStillUsable = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: validSiblingRefresh },
    });
    expect(siblingStillUsable.statusCode).toBe(200);

    // Ensure token hash stored in DB never equals raw token
    for (const stored of harness.store.refreshTokens.values()) {
      expect(stored.tokenHash).not.toBe(firstRefreshToken);
      expect(stored.tokenHash).not.toBe(activeRefresh);
      expect(stored.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    }

    // Ensure JWT secret sanity works with signed token check
    const signed = await signAccessToken(
      { userId: regBody.user.id, organizationId: regBody.organization.id },
      TEST_JWT_SECRET
    );
    expect(signed.split('.')).toHaveLength(3);
  });

  it('distinguishes email vs slug duplicate-key 11000 errors and retries slug collisions', async () => {
    expect(classifyDuplicateKeyError({ code: 11000, keyPattern: { email: 1 } })).toBe('email');
    expect(classifyDuplicateKeyError({ code: 11000, keyPattern: { slug: 1 } })).toBe('slug');
    expect(classifyDuplicateKeyError({ code: 11000, keyValue: { slug: 'acme-abc' } })).toBe('slug');
    expect(classifyDuplicateKeyError({ code: 11000, message: 'E11000 dup key: { slug: "acme" }' })).toBe('slug');
    expect(classifyDuplicateKeyError({ code: 11000, keyPattern: { otherField: 1 } })).toBe('other');

    // Slug collision once -> retries with a new slug and succeeds
    const baseStore = createInMemoryAuthStore();
    let slugAttempts = 0;
    const seenSlugs: string[] = [];
    const retryStore = {
      ...baseStore,
      async createRegistration(data: Parameters<typeof baseStore.createRegistration>[0]) {
        slugAttempts += 1;
        seenSlugs.push(data.organization.slug);
        if (slugAttempts === 1) {
          const err = new Error('E11000 duplicate key error index: slug_1') as Error & {
            code?: number;
            keyPattern?: Record<string, number>;
          };
          err.code = 11000;
          err.keyPattern = { slug: 1 };
          throw err;
        }
        return baseStore.createRegistration(data);
      },
    };
    const retryService = new AuthService({ jwtSecret: TEST_JWT_SECRET, store: retryStore });
    const regOk = await retryService.register({
      email: 'retry@example.com',
      password: 'StrongPassword!123',
      name: 'Retry User',
      organizationName: 'Acme Retry',
      country: 'GB',
    });
    expect(slugAttempts).toBe(2);
    expect(seenSlugs[0]).not.toBe(seenSlugs[1]);
    expect(regOk.user.email).toBe('retry@example.com');

    // Persistent slug collision exhausts retries with distinct slug error (not duplicate email)
    const alwaysSlugErrStore = {
      ...createInMemoryAuthStore(),
      async createRegistration() {
        const err = new Error('E11000 dup key: { slug: "acme" }') as Error & {
          code?: number;
          keyPattern?: Record<string, number>;
        };
        err.code = 11000;
        err.keyPattern = { slug: 1 };
        throw err;
      },
    };
    const slugFailService = new AuthService({ jwtSecret: TEST_JWT_SECRET, store: alwaysSlugErrStore });
    await expect(
      slugFailService.register({
        email: 'slugfail@example.com',
        password: 'StrongPassword!123',
        name: 'Slug Fail',
        country: 'GB',
      })
    ).rejects.toMatchObject({ statusCode: 409, message: expect.stringMatching(/slug/i) });

    // Email race 11000 still maps to duplicate email message
    const emailErrStore = {
      ...createInMemoryAuthStore(),
      async createRegistration() {
        const err = new Error('E11000 dup key: { email: "race@example.com" }') as Error & {
          code?: number;
          keyPattern?: Record<string, number>;
        };
        err.code = 11000;
        err.keyPattern = { email: 1 };
        throw err;
      },
    };
    const emailFailService = new AuthService({ jwtSecret: TEST_JWT_SECRET, store: emailErrStore });
    await expect(
      emailFailService.register({
        email: 'race@example.com',
        password: 'StrongPassword!123',
        name: 'Email Race',
        country: 'GB',
      })
    ).rejects.toMatchObject({ statusCode: 409, message: 'Email is already registered' });
  });
});
