import { MongoInboxStore } from './modules/inbox/inbox.store.js';
import {
  MailboxSyncService,
  MongoMailboxSyncStore,
} from './modules/mailbox-sync/mailbox-sync.service.js';
import { MobilePushService } from './modules/mobile-push/mobile-push.service.js';
import { ExpoPushClient } from './modules/mobile-push/mobile-push.client.js';
import { MongoHomeCommandReader, MongoMobilePushStore } from './modules/mobile-push/mobile-push.store.js';

export interface WorkerMailboxRepo {
  syncConnection: (
    workspaceId: string,
    connectionId: string,
    options?: { maxMessages?: number; fullResync?: boolean; sinceCursor?: string }
  ) => Promise<{
    connectionId: string;
    ingestedCount: number;
    deduplicatedCount: number;
    nextCursor?: string;
  }>;
}

export function createPhase4WorkerRuntimeDeps(options: {
  vaultMasterKey: string;
  rawEnv?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}): { mailboxRepo: WorkerMailboxRepo } {
  const rawEnv = options.rawEnv ?? {};
  const mobilePush = new MobilePushService({
    store: new MongoMobilePushStore(),
    client: new ExpoPushClient({
      expoAccessToken: rawEnv.EXPO_ACCESS_TOKEN?.trim(),
      fetchImpl: options.fetchImpl,
    }),
    homeCommandReader: new MongoHomeCommandReader(),
  });

  const mailboxService = new MailboxSyncService({
    store: new MongoMailboxSyncStore(options.vaultMasterKey),
    inboxStore: new MongoInboxStore(),
    fetchImpl: options.fetchImpl,
    oauthConfig: {
      googleClientId: rawEnv.GOOGLE_OAUTH_CLIENT_ID?.trim(),
      googleClientSecret: rawEnv.GOOGLE_OAUTH_CLIENT_SECRET?.trim(),
      m365ClientId: rawEnv.M365_OAUTH_CLIENT_ID?.trim(),
      m365ClientSecret: rawEnv.M365_OAUTH_CLIENT_SECRET?.trim(),
      m365Tenant: rawEnv.M365_OAUTH_TENANT?.trim(),
    },
    notifyTeamPush: (alert) => mobilePush.notifyInboxTeamAlert(alert),
  });

  return {
    mailboxRepo: {
      syncConnection: (workspaceId, connectionId, syncOpts) =>
        mailboxService.syncConnectionNow(workspaceId, connectionId, syncOpts),
    },
  };
}
