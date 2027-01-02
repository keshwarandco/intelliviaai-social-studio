import { ExpoPushClient } from '../modules/mobile-push/mobile-push.client.js';
import { MobilePushService } from '../modules/mobile-push/mobile-push.service.js';
import {
  MongoHomeCommandReader,
  MongoMobilePushStore,
} from '../modules/mobile-push/mobile-push.store.js';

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
