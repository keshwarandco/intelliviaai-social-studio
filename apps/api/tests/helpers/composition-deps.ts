import mongoose from 'mongoose';
import { getRegulationProfile } from '@intellivia/shared';
import type { ApiAppDeps } from '../../src/app.js';
import { AuthService } from '../../src/modules/auth/auth.service.js';
import { createInMemoryAuthStore } from './auth-test-app.js';
import {
  IntegrationsService,
  type IntegrationStore,
} from '../../src/modules/integrations/integrations.service.js';
import { CreditLedgerService } from '../../src/modules/billing/credit-ledger.service.js';
import { InMemoryAtomicCreditStore } from '../../src/modules/billing/credit-ledger.store.js';
import { BillingRouterService } from '../../src/modules/billing/billing-router.service.js';
import { InMemoryBillingStore } from '../../src/modules/billing/billing.store.js';
import { BrandKitService, type BrandKitStore } from '../../src/modules/catalog/brand-kit.service.js';
import { SubjectService, type SubjectStore } from '../../src/modules/catalog/subject.service.js';
import { DsarService } from '../../src/modules/compliance/dsar.service.js';
import type { DsarStore } from '../../src/modules/compliance/dsar.store.js';
import { UnifiedAIService } from '../../src/modules/ai-studio/unified-ai.service.js';
import { CreativeStudioService } from '../../src/modules/ai-studio/creative-studio.service.js';
import { VideoStudioService } from '../../src/modules/ai-studio/video-studio.service.js';
import { InMemoryAiMediaJobStore } from '../../src/modules/ai-studio/ai-media-job.store.js';
import { SocialPostService } from '../../src/modules/social/social-post.service.js';
import { InMemorySocialPostStore } from '../../src/modules/social/social-post.store.js';
import { AdsService } from '../../src/modules/ads/ads.service.js';
import { InMemoryAdsStore } from '../../src/modules/ads/ads.store.js';
import {
  ConversionsService,
  InMemoryConversionEventStore,
} from '../../src/modules/conversions/conversions.service.js';
import { MessagingService } from '../../src/modules/messaging/messaging.service.js';
import { InMemoryMessagingStore } from '../../src/modules/messaging/messaging.store.js';
import { InMemoryInboxStore, InboxService } from '../../src/modules/inbox/inbox.service.js';
import { InMemoryJourneysStore, JourneysService } from '../../src/modules/journeys/journeys.service.js';
import { FunnelsService, InMemoryFunnelsStore } from '../../src/modules/funnels/funnels.service.js';
import { InMemorySeoStore, SeoService } from '../../src/modules/seo/seo.service.js';
import {
  AttributionService,
  InMemoryAttributionStore,
} from '../../src/modules/attribution/attribution.service.js';
import { ExpoPushClient } from '../../src/modules/mobile-push/mobile-push.client.js';
import { InMemoryMobilePushStore } from '../../src/modules/mobile-push/mobile-push.memory-store.js';
import {
  MobilePushService,
  createStoreBackedHomeCommandReader,
} from '../../src/modules/mobile-push/mobile-push.service.js';
import {
  InMemoryMailboxSyncStore,
  MailboxSyncService,
} from '../../src/modules/mailbox-sync/mailbox-sync.service.js';
import { RegionConnectionRouter } from '../../src/modules/residency/region-router.js';
import {
  AgencySplitService,
  InMemoryAgencySplitStore,
} from '../../src/modules/billing/agency-split.service.js';
import { LegacyService } from '../../src/modules/legacy-bridge/legacy.service.js';
import { createInMemoryLegacyStore } from '../../src/modules/legacy-bridge/legacy.memory-store.js';

export const TEST_JWT_SECRET = 'app-composition-test-jwt-secret-32chars!';
export const TEST_VAULT_KEY = 'a'.repeat(64);

export function createCompositionTestDeps(overrides: Partial<ApiAppDeps> = {}) {
  const authStore = createInMemoryAuthStore();
  const orgId = new mongoose.Types.ObjectId().toHexString();
  const workspaceId = new mongoose.Types.ObjectId().toHexString();
  const userId = new mongoose.Types.ObjectId().toHexString();
  const uk = getRegulationProfile('GB');

  authStore.seedOrganization({
    id: orgId,
    name: 'Intellivia HQ',
    slug: 'intellivia-hq',
    dataRegion: uk.dataRegion,
    billingCountry: 'GB',
    primaryCurrency: uk.currency,
    creditBalance: 500,
    status: 'active',
    ownerUserId: userId,
  });
  authStore.seedWorkspace({
    id: workspaceId,
    organizationId: orgId,
    name: 'Intellivia HQ Workspace',
    slug: 'intellivia-hq',
    country: 'GB',
    currency: uk.currency,
    timezone: uk.defaultTimezone,
    locale: uk.defaultLocale,
    dataRegion: uk.dataRegion,
    status: 'active',
  });
  authStore.seedUser({
    id: userId,
    email: 'owner@intelliviaai.com',
    passwordHash: 'not-used',
    name: 'Owner',
    defaultOrganizationId: orgId,
    defaultWorkspaceId: workspaceId,
    status: 'active',
  });
  authStore.seedMembership({
    organizationId: orgId,
    workspaceId,
    userId,
    role: 'ORG_OWNER',
    status: 'active',
  });

  const authService = new AuthService({ jwtSecret: TEST_JWT_SECRET, store: authStore });
  const integrationStore: IntegrationStore = {
    async listByWorkspace() {
      return [];
    },
    async findById() {
      return null;
    },
    async findByProvider() {
      return [];
    },
    async create() {
      throw new Error('Not implemented in composition smoke stub');
    },
    async updateHealth() {
      return null;
    },
    async deleteById() {
      return false;
    },
  };
  const integrationsService = new IntegrationsService({
    vaultMasterKey: TEST_VAULT_KEY,
    store: integrationStore,
  });
  const creditLedger = new CreditLedgerService(new InMemoryAtomicCreditStore({ [orgId]: 500 }));
  const billingStore = new InMemoryBillingStore({
    [orgId]: { billingCountry: 'GB', primaryCurrency: 'GBP', status: 'active' },
  });
  const billingService = new BillingRouterService({
    billingStore,
    creditLedger,
    webBaseUrl: 'https://app.intelliviaai.com',
  });
  const brandKitStore: BrandKitStore = {
    async findByWorkspaceId() {
      return null;
    },
    async upsertByWorkspaceId() {
      throw new Error('Not implemented in composition smoke stub');
    },
  };
  const brandKitService = new BrandKitService({
    store: brandKitStore,
    getWorkspaceDefaults: async () => ({
      name: 'Intellivia HQ Workspace',
      country: 'GB',
      currency: 'GBP',
      locale: 'en-GB',
    }),
  });
  const subjectStore: SubjectStore = {
    async listByWorkspace() {
      return [];
    },
    async findById() {
      return null;
    },
    async create() {
      throw new Error('Not implemented in composition smoke stub');
    },
    async updateById() {
      return null;
    },
    async deleteById() {
      return false;
    },
  };
  const subjectService = new SubjectService({ store: subjectStore });
  const dsarStore: DsarStore = {
    async findContactById() {
      return null;
    },
    async findContactByEmail() {
      return null;
    },
    async findContactByPhone() {
      return null;
    },
    async createContact() {
      throw new Error('Not implemented in composition smoke stub');
    },
    async updateContact() {
      return null;
    },
    async createConsentRecord() {
      throw new Error('Not implemented in composition smoke stub');
    },
    async listConsentRecordsByContact() {
      return [];
    },
    async anonymizeConsentRecordsByContact() {
      return 0;
    },
    async createPrivacyRequest() {
      throw new Error('Not implemented in composition smoke stub');
    },
    async listPrivacyRequestsByContact() {
      return [];
    },
    async anonymizePrivacyRequestsByContact() {
      return 0;
    },
  };
  const dsarService = new DsarService({
    store: dsarStore,
    getWorkspaceCountry: async () => 'GB',
  });
  const unifiedAIService = new UnifiedAIService({
    integrationsService,
    creditLedgerService: creditLedger,
  });
  const creativeStudioService = new CreativeStudioService({
    integrationsService,
    creditLedgerService: creditLedger,
  });
  const videoStudioService = new VideoStudioService({
    integrationsService,
    creditLedgerService: creditLedger,
    jobStore: new InMemoryAiMediaJobStore(),
  });
  const socialPostStore = new InMemorySocialPostStore();
  const socialPostService = new SocialPostService({
    store: socialPostStore,
    enqueueOutbox: async () => ({}),
  });
  const adsStore = new InMemoryAdsStore();
  const adsService = new AdsService({
    store: adsStore,
    socialPostStore,
    integrationsService,
    enqueueOutbox: async () => ({}),
  });
  const conversionStore = new InMemoryConversionEventStore();
  const attributionService = new AttributionService({
    store: new InMemoryAttributionStore({
      workspaceCurrencies: { [workspaceId]: uk.currency },
      conversionStore,
    }),
  });
  const conversionsService = new ConversionsService({
    store: conversionStore,
    integrationsService,
    getWorkspaceCurrency: async () => uk.currency,
    enqueueOutbox: async () => ({}),
    recordAttributionTouchpoint: (tp) => attributionService.recordTouchpoint(tp),
  });
  const messagingService = new MessagingService({
    store: new InMemoryMessagingStore(),
    creditLedger,
    integrationsService,
    enqueueOutbox: async () => ({}),
  });
  const inboxStore = new InMemoryInboxStore();
  const mobilePushService = new MobilePushService({
    store: new InMemoryMobilePushStore(),
    client: new ExpoPushClient(),
    homeCommandReader: createStoreBackedHomeCommandReader({
      socialPostStore,
      inboxStore,
      adsStore,
    }),
  });
  const inboxService = new InboxService({
    store: inboxStore,
    messagingService,
    unifiedAIService,
    brandKitService,
    subjectService,
    notifyTeamPush: (alert) => mobilePushService.notifyInboxTeamAlert(alert),
  });
  const mailboxSyncService = new MailboxSyncService({
    store: new InMemoryMailboxSyncStore({ vaultMasterKey: TEST_VAULT_KEY }),
    inboxStore,
    notifyTeamPush: (alert) => mobilePushService.notifyInboxTeamAlert(alert),
  });
  const regionRouter = new RegionConnectionRouter({
    defaultUri: 'mongodb://127.0.0.1:27017/intellivia_test',
    strict: false,
  });
  const agencySplitService = new AgencySplitService({
    store: new InMemoryAgencySplitStore(),
  });
  const journeysService = new JourneysService({
    store: new InMemoryJourneysStore(),
    enqueueOutbox: async () => ({}),
  });
  const funnelsService = new FunnelsService({
    store: new InMemoryFunnelsStore({ defaultWorkspaceCountry: 'GB' }),
    recordAttributionTouchpoint: (tp) => attributionService.recordTouchpoint(tp),
    recordConversionEvent: async (input) => {
      const res = await conversionsService.recordAndQueueConversion(
        { workspaceId: input.workspaceId, organizationId: input.organizationId },
        input,
        { skipAttributionTouchpoint: true }
      );
      return { conversionId: res.conversion.id };
    },
  });
  const seoService = new SeoService({
    store: new InMemorySeoStore(),
    integrationsService,
    unifiedAIService,
    brandKitService,
    subjectService,
    contactLinkSecret: TEST_JWT_SECRET,
  });
  const legacyService = new LegacyService({
    jwtSecret: TEST_JWT_SECRET,
    store: createInMemoryLegacyStore(),
    resolveFlagshipWorkspace: async () => ({
      organizationId: orgId,
      workspaceId,
      ownerUserId: userId,
    }),
    findUserByEmail: (email) => authStore.findUserByEmail(email),
    findUserById: (id) => authStore.findUserById(id),
    resolveMembership: (input) => authStore.resolveMembership(input),
    enqueueOutbox: async () => ({}),
  });

  const deps: ApiAppDeps = {
    jwtSecret: TEST_JWT_SECRET,
    nodeEnv: 'production',
    isProduction: true,
    webBaseUrl: 'https://app.intelliviaai.com',
    resolveMembership: (input) => authStore.resolveMembership(input),
    checkReadiness: async () => ({ mongo: true, redis: true }),
    authService,
    integrationsService,
    billingService,
    brandKitService,
    subjectService,
    dsarService,
    unifiedAIService,
    creativeStudioService,
    videoStudioService,
    socialPostService,
    adsService,
    conversionsService,
    messagingService,
    inboxService,
    journeysService,
    funnelsService,
    seoService,
    attributionService,
    mobilePushService,
    mailboxSyncService,
    regionRouter,
    agencySplitService,
    legacyService,
    ...overrides,
  };

  return { deps, orgId, workspaceId, userId };
}
