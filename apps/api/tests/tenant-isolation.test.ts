import { describe, it, expect, afterEach } from 'vitest';
import mongoose from 'mongoose';
import {
  tenantPlugin,
  MissingTenantScopeError,
  runWithSystemTenantBypass,
  isSystemTenantBypassActive,
  assertTenantFilter,
  assertTenantAggregatePipeline,
} from '../src/plugins/tenant-plugin.js';
import { OrganizationModel } from '../src/models/organization.model.js';
import { WorkspaceModel } from '../src/models/workspace.model.js';
import { WorkspaceMemberModel } from '../src/models/workspace-member.model.js';
import { UserModel } from '../src/models/user.model.js';
import { RefreshTokenModel } from '../src/models/refresh-token.model.js';
import { ConsentRecordModel } from '../src/models/consent-record.model.js';
import { PrivacyRequestModel } from '../src/models/privacy-request.model.js';
import { hashPassword, verifyPassword } from '../src/modules/auth/auth.service.js';
import { buildTestAppWithAuthMocks, TEST_JWT_SECRET } from './helpers/auth-test-app.js';
import { signAccessToken } from '../src/plugins/auth-guard.js';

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
    await expect(Model.find({}).setOptions({ skipTenantCheck: true })).rejects.toBeInstanceOf(MissingTenantScopeError);

    // Non-first stage $match must fail closed
    await expect(
      Model.aggregate([{ $match: { title: 'x' } }, { $match: { workspaceId: wsId } }])
    ).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(Model.aggregate([{ $match: { workspaceId: { $ne: wsId } } }])).rejects.toBeInstanceOf(
      MissingTenantScopeError
    );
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

    await runWithSystemTenantBypass('nightly-reconciliation', async () => {
      expect(isSystemTenantBypassActive()).toBe(true);
      expect(() => assertTenantFilter({}, 'TenantProbe', 'find')).not.toThrow();
      expect(() => assertTenantAggregatePipeline([{ $group: { _id: null } }], 'TenantProbe')).not.toThrow();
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

    // ORG_OWNER succeeds with populated WorkspaceContext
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

    // Fresh login + logout revokes the new token and clears cookie
    const login2 = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'founder@india.example', password: 'SecurePassword!99' },
    });
    const activeRefresh = login2.json().refreshToken as string;
    const logoutRes = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      payload: { refreshToken: activeRefresh },
    });
    expect(logoutRes.statusCode).toBe(200);
    expect(String(logoutRes.headers['set-cookie'])).toMatch(/intellivia_refresh=;/);

    const postLogoutRefresh = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: activeRefresh },
    });
    expect(postLogoutRefresh.statusCode).toBe(401);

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
});
