import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import mongoose from 'mongoose';
import { getRegulationProfile } from '@intellivia/shared';
import { configureAuthGuard, signAccessToken } from '../../src/plugins/auth-guard.js';
import { registerCorsPlugin } from '../../src/plugins/cors.js';
import { hashPassword } from '../../src/modules/auth/auth.crypto.js';
import { createInMemoryAuthStore } from './auth-test-app.js';
import {
  createInMemoryLegacyStore,
  type InMemoryLegacyStore,
} from '../../src/modules/legacy-bridge/legacy.memory-store.js';
import {
  LegacyService,
  type LegacyChatResponder,
} from '../../src/modules/legacy-bridge/legacy.service.js';
import { registerLegacyRoutes } from '../../src/modules/legacy-bridge/legacy.routes.js';
import type { EnqueueOutboxEventInput } from '../../src/models/outbox-event.model.js';

export const LEGACY_TEST_JWT_SECRET = 'legacy-bridge-test-secret-must-be-32-chars-min';
export const FLAGSHIP_OWNER_EMAIL = 'founder@intelliviaai.com';
export const FLAGSHIP_OWNER_PASSWORD = 'FlagshipOwner!StrongPass2027';

export interface LegacyTestHarness {
  app: FastifyInstance;
  authStore: ReturnType<typeof createInMemoryAuthStore>;
  legacyStore: InMemoryLegacyStore;
  outboxEvents: EnqueueOutboxEventInput[];
  orgId: string;
  wsId: string;
  otherOrgId: string;
  otherWsId: string;
  ownerUserId: string;
  creatorUserId: string;
  otherUserId: string;
  ownerToken: string;
  creatorToken: string;
  otherOrgToken: string;
}

export interface LegacyTestAppOptions {
  nodeEnv?: 'development' | 'test' | 'production';
  chatResponder?: LegacyChatResponder | null;
  rateLimitMax?: number;
}

export async function createEmptyMigrationFixture(): Promise<{
  store: InMemoryLegacyStore;
  orgId: string;
  wsId: string;
}> {
  return {
    store: createInMemoryLegacyStore(),
    orgId: new mongoose.Types.ObjectId().toHexString(),
    wsId: new mongoose.Types.ObjectId().toHexString(),
  };
}

export async function buildLegacyTestHarness(
  options: LegacyTestAppOptions = {}
): Promise<LegacyTestHarness> {
  const authStore = createInMemoryAuthStore();
  const legacyStore = createInMemoryLegacyStore();
  const outboxEvents: EnqueueOutboxEventInput[] = [];

  const orgId = new mongoose.Types.ObjectId().toHexString();
  const wsId = new mongoose.Types.ObjectId().toHexString();
  const otherOrgId = new mongoose.Types.ObjectId().toHexString();
  const otherWsId = new mongoose.Types.ObjectId().toHexString();
  const ownerUserId = new mongoose.Types.ObjectId().toHexString();
  const creatorUserId = new mongoose.Types.ObjectId().toHexString();
  const otherUserId = new mongoose.Types.ObjectId().toHexString();

  const uk = getRegulationProfile('GB');
  const us = getRegulationProfile('US');

  const ownerPasswordHash = await hashPassword(FLAGSHIP_OWNER_PASSWORD);
  const otherPasswordHash = await hashPassword('OtherPass!2027');

  authStore.seedOrganization({
    id: orgId,
    name: 'IntelliviaAI HQ Org',
    slug: 'intellivia-hq-org',
    dataRegion: uk.dataRegion,
    billingCountry: 'GB',
    primaryCurrency: uk.currency,
    creditBalance: 1000,
    status: 'active',
    ownerUserId,
  });
  authStore.seedWorkspace({
    id: wsId,
    organizationId: orgId,
    name: 'IntelliviaAI Flagship Workspace',
    slug: 'intellivia-hq',
    country: 'GB',
    currency: uk.currency,
    timezone: uk.defaultTimezone,
    locale: uk.defaultLocale,
    dataRegion: uk.dataRegion,
    status: 'active',
  });
  authStore.seedUser({
    id: ownerUserId,
    email: FLAGSHIP_OWNER_EMAIL,
    passwordHash: ownerPasswordHash,
    name: 'Flagship Owner',
    defaultOrganizationId: orgId,
    defaultWorkspaceId: wsId,
    status: 'active',
  });
  authStore.seedMembership({
    organizationId: orgId,
    workspaceId: wsId,
    userId: ownerUserId,
    role: 'ORG_OWNER',
    status: 'active',
  });

  authStore.seedUser({
    id: creatorUserId,
    email: 'creator@intelliviaai.com',
    passwordHash: otherPasswordHash,
    name: 'Flagship Creator',
    defaultOrganizationId: orgId,
    defaultWorkspaceId: wsId,
    status: 'active',
  });
  authStore.seedMembership({
    organizationId: orgId,
    workspaceId: wsId,
    userId: creatorUserId,
    role: 'CREATOR',
    status: 'active',
  });

  authStore.seedOrganization({
    id: otherOrgId,
    name: 'External Tenant',
    slug: 'external-tenant',
    dataRegion: us.dataRegion,
    billingCountry: 'US',
    primaryCurrency: us.currency,
    creditBalance: 100,
    status: 'active',
    ownerUserId: otherUserId,
  });
  authStore.seedWorkspace({
    id: otherWsId,
    organizationId: otherOrgId,
    name: 'External Workspace',
    slug: 'external-ws',
    country: 'US',
    currency: us.currency,
    timezone: us.defaultTimezone,
    locale: us.defaultLocale,
    dataRegion: us.dataRegion,
    status: 'active',
  });
  authStore.seedUser({
    id: otherUserId,
    email: 'owner@external.example',
    passwordHash: otherPasswordHash,
    name: 'External Owner',
    defaultOrganizationId: otherOrgId,
    defaultWorkspaceId: otherWsId,
    status: 'active',
  });
  authStore.seedMembership({
    organizationId: otherOrgId,
    workspaceId: otherWsId,
    userId: otherUserId,
    role: 'ORG_OWNER',
    status: 'active',
  });

  const app = Fastify({ logger: false });
  await app.register(cookie);

  await registerCorsPlugin(app, {
    nodeEnv: options.nodeEnv ?? 'test',
    strictOriginPaths: ['/api/chat'],
  });

  configureAuthGuard(app, {
    jwtSecret: LEGACY_TEST_JWT_SECRET,
    resolveMembership: (input) => authStore.resolveMembership(input),
  });

  const legacyService = new LegacyService({
    store: legacyStore,
    jwtSecret: LEGACY_TEST_JWT_SECRET,
    resolveFlagshipWorkspace: async () => ({
      organizationId: orgId,
      workspaceId: wsId,
      ownerUserId,
    }),
    findUserByEmail: async (email) => authStore.findUserByEmail(email),
    findUserById: async (userId) => authStore.findUserById(userId),
    resolveMembership: async (input) => authStore.resolveMembership(input),
    enqueueOutbox: async (event) => {
      outboxEvents.push(event);
    },
    chatResponder:
      options.chatResponder === null
        ? undefined
        : (options.chatResponder ??
          (async ({ messages }) => ({
            reply: `IntelliviaAI reply to: ${messages[messages.length - 1]?.content ?? ''}`,
            model: 'test-model',
          }))),
  });

  registerLegacyRoutes(app, {
    service: legacyService,
    jwtSecret: LEGACY_TEST_JWT_SECRET,
    rateLimitMax: options.rateLimitMax,
  });

  await app.ready();

  const [ownerToken, creatorToken, otherOrgToken] = await Promise.all([
    signAccessToken(
      {
        userId: ownerUserId,
        organizationId: orgId,
        defaultWorkspaceId: wsId,
        email: FLAGSHIP_OWNER_EMAIL,
      },
      LEGACY_TEST_JWT_SECRET
    ),
    signAccessToken(
      {
        userId: creatorUserId,
        organizationId: orgId,
        defaultWorkspaceId: wsId,
        email: 'creator@intelliviaai.com',
      },
      LEGACY_TEST_JWT_SECRET
    ),
    signAccessToken(
      {
        userId: otherUserId,
        organizationId: otherOrgId,
        defaultWorkspaceId: otherWsId,
        email: 'owner@external.example',
      },
      LEGACY_TEST_JWT_SECRET
    ),
  ]);

  return {
    app,
    authStore,
    legacyStore,
    outboxEvents,
    orgId,
    wsId,
    otherOrgId,
    otherWsId,
    ownerUserId,
    creatorUserId,
    otherUserId,
    ownerToken,
    creatorToken,
    otherOrgToken,
  };
}

export async function buildLegacyTestApp(
  options: LegacyTestAppOptions = {}
): Promise<FastifyInstance> {
  const harness = await buildLegacyTestHarness(options);
  return harness.app;
}
