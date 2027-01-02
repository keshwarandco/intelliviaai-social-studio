import type { TeamInboxPushAlert } from '../modules/inbox/inbox.helpers.js';
import { MongoInboxStore } from '../modules/inbox/inbox.store.js';
import type { InboxSseHub } from '../modules/inbox/inbox.sse.js';
import {
  MailboxSyncService,
  MongoMailboxSyncStore,
} from '../modules/mailbox-sync/mailbox-sync.service.js';
import { ExpoPushClient } from '../modules/mobile-push/mobile-push.client.js';
import { MobilePushService } from '../modules/mobile-push/mobile-push.service.js';
import {
  MongoHomeCommandReader,
  MongoMobilePushStore,
} from '../modules/mobile-push/mobile-push.store.js';
import {
  AgencySplitService,
  MongoAgencySplitStore,
} from '../modules/billing/agency-split.service.js';
import { RegionConnectionRouter } from '../modules/residency/region-router.js';

/**
 * Instantiates MobilePushService backed by MongoMobilePushStore, MongoHomeCommandReader,
 * and the real Expo Push HTTP client (`https://exp.host/--/api/v2/push/send`).
 */
export function createMobilePushService(options: {
  rawEnv?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
} = {}): MobilePushService {
  const expoAccessToken = options.rawEnv?.EXPO_ACCESS_TOKEN?.trim();
  return new MobilePushService({
    store: new MongoMobilePushStore(),
    client: new ExpoPushClient({
      expoAccessToken,
      fetchImpl: options.fetchImpl,
    }),
    homeCommandReader: new MongoHomeCommandReader(),
  });
}

/**
 * Instantiates MailboxSyncService for 2-way Gmail and Microsoft 365 OAuth polling
 * with encrypted token storage and deduplicated Inbox ingestion.
 */
export function createMailboxSyncService(options: {
  vaultMasterKey: string;
  rawEnv?: Record<string, string | undefined>;
  sseHub?: InboxSseHub;
  notifyTeamPush?: (alert: TeamInboxPushAlert) => Promise<void>;
  fetchImpl?: typeof fetch;
}): MailboxSyncService {
  const rawEnv = options.rawEnv ?? {};
  return new MailboxSyncService({
    store: new MongoMailboxSyncStore(options.vaultMasterKey),
    inboxStore: new MongoInboxStore(),
    sseHub: options.sseHub,
    notifyTeamPush: options.notifyTeamPush,
    fetchImpl: options.fetchImpl,
    oauthConfig: {
      googleClientId: rawEnv.GOOGLE_OAUTH_CLIENT_ID?.trim(),
      googleClientSecret: rawEnv.GOOGLE_OAUTH_CLIENT_SECRET?.trim(),
      m365ClientId: rawEnv.M365_OAUTH_CLIENT_ID?.trim(),
      m365ClientSecret: rawEnv.M365_OAUTH_CLIENT_SECRET?.trim(),
      m365Tenant: rawEnv.M365_OAUTH_TENANT?.trim(),
    },
  });
}

/**
 * Instantiates multi-region Organization.dataRegion MongoDB connection router.
 */
export function createRegionConnectionRouter(
  rawEnv: Record<string, string | undefined>,
  fallbackUri: string
): RegionConnectionRouter {
  return RegionConnectionRouter.fromEnv(rawEnv, fallbackUri);
}

/**
 * Instantiates AgencySplitService for Stripe Connect & Razorpay Route pass-through billing.
 */
export function createAgencySplitService(options: {
  rawEnv?: Record<string, string | undefined>;
  webBaseUrl?: string;
  fetchImpl?: typeof fetch;
} = {}): AgencySplitService {
  const rawEnv = options.rawEnv ?? {};
  return new AgencySplitService({
    store: new MongoAgencySplitStore(),
    stripeSecretKey: rawEnv.STRIPE_SECRET_KEY?.trim(),
    razorpayKeyId: rawEnv.RAZORPAY_KEY_ID?.trim(),
    razorpayKeySecret: rawEnv.RAZORPAY_KEY_SECRET?.trim(),
    webBaseUrl: options.webBaseUrl,
    fetchImpl: options.fetchImpl,
  });
}
