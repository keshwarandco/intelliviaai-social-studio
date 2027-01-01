import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import mongoose from 'mongoose';
import {
  getRegulationProfile,
  type DataRegion,
  type WorkspaceRole,
} from '@intellivia/shared';
import {
  configureAuthGuard,
  requireWorkspaceAuth,
  signAccessToken,
  type WorkspaceMembershipRecord,
} from '../../src/plugins/auth-guard.js';
import {
  AuthService,
  type AuthStore,
  type StoredOrganization,
  type StoredRefreshToken,
  type StoredUser,
  type StoredWorkspace,
  type StoredWorkspaceMember,
} from '../../src/modules/auth/auth.service.js';
import { registerAuthRoutes } from '../../src/modules/auth/auth.routes.js';

export const TEST_JWT_SECRET = 'test-jwt-secret-must-be-at-least-32-characters-long';

export function createInMemoryAuthStore(): AuthStore & {
  organizations: Map<string, StoredOrganization>;
  workspaces: Map<string, StoredWorkspace>;
  users: Map<string, StoredUser>;
  memberships: Map<string, StoredWorkspaceMember>;
  refreshTokens: Map<string, StoredRefreshToken>;
  seedMembership(record: StoredWorkspaceMember): void;
  seedOrganization(record: StoredOrganization): void;
  seedWorkspace(record: StoredWorkspace): void;
  seedUser(record: StoredUser): void;
} {
  const organizations = new Map<string, StoredOrganization>();
  const workspaces = new Map<string, StoredWorkspace>();
  const users = new Map<string, StoredUser>();
  const memberships = new Map<string, StoredWorkspaceMember>();
  const refreshTokens = new Map<string, StoredRefreshToken>();

  const membershipKey = (workspaceId: string, userId: string) => `${workspaceId}:${userId}`;

  return {
    organizations,
    workspaces,
    users,
    memberships,
    refreshTokens,

    seedOrganization(record) {
      organizations.set(record.id, record);
    },
    seedWorkspace(record) {
      workspaces.set(record.id, record);
    },
    seedUser(record) {
      users.set(record.id, record);
    },
    seedMembership(record) {
      memberships.set(membershipKey(record.workspaceId, record.userId), record);
    },

    async findUserByEmail(email) {
      const normalized = email.toLowerCase();
      for (const user of users.values()) {
        if (user.email === normalized) return user;
      }
      return null;
    },

    async findUserById(userId) {
      return users.get(userId) ?? null;
    },

    async createRegistration(data) {
      for (const existing of users.values()) {
        if (existing.email === data.user.email.toLowerCase()) {
          const err = new Error('Duplicate email') as Error & { code?: number };
          err.code = 11000;
          throw err;
        }
      }

      const orgId = new mongoose.Types.ObjectId().toHexString();
      const wsId = new mongoose.Types.ObjectId().toHexString();
      const userId = new mongoose.Types.ObjectId().toHexString();

      const organization: StoredOrganization = {
        id: orgId,
        name: data.organization.name,
        slug: data.organization.slug,
        dataRegion: data.organization.dataRegion,
        billingCountry: data.organization.billingCountry,
        primaryCurrency: data.organization.primaryCurrency,
        creditBalance: 0,
        status: 'active',
        ownerUserId: userId,
      };

      const workspace: StoredWorkspace = {
        id: wsId,
        organizationId: orgId,
        name: data.workspace.name,
        slug: data.workspace.slug,
        country: data.workspace.country,
        currency: data.workspace.currency,
        timezone: data.workspace.timezone,
        locale: data.workspace.locale,
        dataRegion: data.workspace.dataRegion,
        status: 'active',
      };

      const user: StoredUser = {
        id: userId,
        email: data.user.email.toLowerCase(),
        passwordHash: data.user.passwordHash,
        name: data.user.name,
        defaultOrganizationId: orgId,
        defaultWorkspaceId: wsId,
        status: 'active',
      };

      const membership: StoredWorkspaceMember = {
        organizationId: orgId,
        workspaceId: wsId,
        userId,
        role: 'ORG_OWNER',
        status: 'active',
      };

      organizations.set(orgId, organization);
      workspaces.set(wsId, workspace);
      users.set(userId, user);
      memberships.set(membershipKey(wsId, userId), membership);

      return { organization, workspace, user, membership };
    },

    async updateUserLastLogin(userId, at) {
      const user = users.get(userId);
      if (user) {
        user.lastLoginAt = at;
      }
    },

    async createRefreshToken(record) {
      refreshTokens.set(record.tokenHash, { ...record });
      return { ...record };
    },

    async findRefreshTokenByHash(tokenHash) {
      const found = refreshTokens.get(tokenHash);
      return found ? { ...found } : null;
    },

    async rotateRefreshToken({ oldTokenHash, newRecord, now }) {
      const existing = refreshTokens.get(oldTokenHash);
      if (!existing || existing.revokedAt || existing.expiresAt.getTime() <= now.getTime()) {
        return null;
      }
      existing.revokedAt = now;
      existing.replacedByTokenHash = newRecord.tokenHash;
      refreshTokens.set(newRecord.tokenHash, { ...newRecord });
      return { ...newRecord };
    },

    async revokeRefreshTokenByHash(tokenHash, now) {
      const existing = refreshTokens.get(tokenHash);
      if (existing && !existing.revokedAt) {
        existing.revokedAt = now;
      }
    },

    async revokeRefreshTokenFamily(familyId, now) {
      for (const token of refreshTokens.values()) {
        if (token.familyId === familyId && !token.revokedAt) {
          token.revokedAt = now;
        }
      }
    },

    async listUserWorkspaces(userId) {
      const results: Array<{
        organizationId: string;
        workspaceId: string;
        name: string;
        slug: string;
        country: StoredWorkspace['country'];
        currency: StoredWorkspace['currency'];
        timezone: string;
        locale: string;
        dataRegion: DataRegion;
        role: WorkspaceRole;
      }> = [];

      for (const member of memberships.values()) {
        if (member.userId !== userId || member.status !== 'active') continue;
        const ws = workspaces.get(member.workspaceId);
        const org = ws ? organizations.get(ws.organizationId) : undefined;
        if (!ws || ws.status !== 'active' || !org || org.status !== 'active') continue;
        results.push({
          organizationId: org.id,
          workspaceId: ws.id,
          name: ws.name,
          slug: ws.slug,
          country: ws.country,
          currency: ws.currency,
          timezone: ws.timezone,
          locale: ws.locale,
          dataRegion: ws.dataRegion,
          role: member.role,
        });
      }

      return results;
    },

    async resolveMembership({ userId, workspaceId }): Promise<WorkspaceMembershipRecord | null> {
      const member = memberships.get(membershipKey(workspaceId, userId));
      if (!member) return null;
      const ws = workspaces.get(workspaceId);
      const org = ws ? organizations.get(ws.organizationId) : undefined;
      if (!ws || !org) return null;
      return {
        organizationId: org.id,
        workspaceId: ws.id,
        userId,
        role: member.role,
        dataRegion: org.dataRegion,
        status: member.status,
        organizationStatus: org.status,
        workspaceStatus: ws.status,
      };
    },
  };
}

export interface TestAppHarness {
  app: FastifyInstance;
  store: ReturnType<typeof createInMemoryAuthStore>;
  authService: AuthService;
  orgAId: string;
  orgBId: string;
  workspaceAId: string;
  workspaceBId: string;
  userAId: string;
  creatorAId: string;
  tokenForUserA: string;
  tokenForCreatorA: string;
}

export async function buildTestAppWithAuthMocks(): Promise<TestAppHarness> {
  const store = createInMemoryAuthStore();
  const orgAId = new mongoose.Types.ObjectId().toHexString();
  const orgBId = new mongoose.Types.ObjectId().toHexString();
  const workspaceAId = new mongoose.Types.ObjectId().toHexString();
  const workspaceBId = new mongoose.Types.ObjectId().toHexString();
  const userAId = new mongoose.Types.ObjectId().toHexString();
  const creatorAId = new mongoose.Types.ObjectId().toHexString();
  const userBId = new mongoose.Types.ObjectId().toHexString();

  const uk = getRegulationProfile('GB');
  const us = getRegulationProfile('US');

  store.seedOrganization({
    id: orgAId,
    name: 'Org Alpha',
    slug: 'org-alpha',
    dataRegion: uk.dataRegion,
    billingCountry: 'GB',
    primaryCurrency: uk.currency,
    creditBalance: 0,
    status: 'active',
    ownerUserId: userAId,
  });
  store.seedWorkspace({
    id: workspaceAId,
    organizationId: orgAId,
    name: 'Alpha Studio',
    slug: 'alpha-studio',
    country: 'GB',
    currency: uk.currency,
    timezone: uk.defaultTimezone,
    locale: uk.defaultLocale,
    dataRegion: uk.dataRegion,
    status: 'active',
  });
  store.seedUser({
    id: userAId,
    email: 'owner@alpha.example',
    passwordHash: 'unused-in-jwt-mock',
    name: 'Alpha Owner',
    defaultOrganizationId: orgAId,
    defaultWorkspaceId: workspaceAId,
    status: 'active',
  });
  store.seedMembership({
    organizationId: orgAId,
    workspaceId: workspaceAId,
    userId: userAId,
    role: 'ORG_OWNER',
    status: 'active',
  });

  store.seedUser({
    id: creatorAId,
    email: 'creator@alpha.example',
    passwordHash: 'unused-in-jwt-mock',
    name: 'Alpha Creator',
    defaultOrganizationId: orgAId,
    defaultWorkspaceId: workspaceAId,
    status: 'active',
  });
  store.seedMembership({
    organizationId: orgAId,
    workspaceId: workspaceAId,
    userId: creatorAId,
    role: 'CREATOR',
    status: 'active',
  });

  store.seedOrganization({
    id: orgBId,
    name: 'Org Beta',
    slug: 'org-beta',
    dataRegion: us.dataRegion,
    billingCountry: 'US',
    primaryCurrency: us.currency,
    creditBalance: 0,
    status: 'active',
    ownerUserId: userBId,
  });
  store.seedWorkspace({
    id: workspaceBId,
    organizationId: orgBId,
    name: 'Beta Studio',
    slug: 'beta-studio',
    country: 'US',
    currency: us.currency,
    timezone: us.defaultTimezone,
    locale: us.defaultLocale,
    dataRegion: us.dataRegion,
    status: 'active',
  });
  store.seedUser({
    id: userBId,
    email: 'owner@beta.example',
    passwordHash: 'unused-in-jwt-mock',
    name: 'Beta Owner',
    defaultOrganizationId: orgBId,
    defaultWorkspaceId: workspaceBId,
    status: 'active',
  });
  store.seedMembership({
    organizationId: orgBId,
    workspaceId: workspaceBId,
    userId: userBId,
    role: 'ORG_OWNER',
    status: 'active',
  });

  const app = Fastify({ logger: false });
  await app.register(cookie);

  configureAuthGuard(app, {
    jwtSecret: TEST_JWT_SECRET,
    resolveMembership: (input) => store.resolveMembership(input),
  });

  const authService = new AuthService({
    jwtSecret: TEST_JWT_SECRET,
    store,
  });

  registerAuthRoutes(app, {
    authService,
    jwtSecret: TEST_JWT_SECRET,
    isProduction: false,
  });

  // Test-only protected probe routes (never registered in production app)
  app.get(
    '/api/v1/brand-kit',
    { preHandler: [requireWorkspaceAuth(['brand:read'])] },
    async (request) => ({ workspaceContext: request.workspaceContext })
  );

  app.post(
    '/api/v1/billing/test-action',
    { preHandler: [requireWorkspaceAuth(['billing:manage'])] },
    async (request) => ({ workspaceContext: request.workspaceContext })
  );

  await app.ready();

  const tokenForUserA = await signAccessToken(
    { userId: userAId, organizationId: orgAId, defaultWorkspaceId: workspaceAId, email: 'owner@alpha.example' },
    TEST_JWT_SECRET
  );
  const tokenForCreatorA = await signAccessToken(
    { userId: creatorAId, organizationId: orgAId, defaultWorkspaceId: workspaceAId, email: 'creator@alpha.example' },
    TEST_JWT_SECRET
  );

  return {
    app,
    store,
    authService,
    orgAId,
    orgBId,
    workspaceAId,
    workspaceBId,
    userAId,
    creatorAId,
    tokenForUserA,
    tokenForCreatorA,
  };
}
