import mongoose from 'mongoose';
import {
  MobilePushError,
  type DispatchTargetFilter,
  type MobileDeviceTokenStore,
  type StoredMobileDeviceToken,
  type TokenOutcomeUpdate,
  type UpsertMobileDeviceInput,
} from './mobile-push.types.js';

function cloneToken(doc: StoredMobileDeviceToken): StoredMobileDeviceToken {
  return {
    ...doc,
    alertCategories: [...doc.alertCategories],
  };
}

/**
 * In-memory implementation of MobileDeviceTokenStore enforcing global expoPushToken
 * uniqueness and tenant isolation for fast unit and composition tests.
 */
export class InMemoryMobilePushStore implements MobileDeviceTokenStore {
  private readonly tokensById = new Map<string, StoredMobileDeviceToken>();
  private readonly idByExpoToken = new Map<string, string>();

  async registerOrReactivate(
    input: UpsertMobileDeviceInput
  ): Promise<{ token: StoredMobileDeviceToken; created: boolean }> {
    const existingId = this.idByExpoToken.get(input.expoPushToken);
    if (existingId) {
      const existing = this.tokensById.get(existingId);
      if (existing) {
        if (existing.workspaceId !== input.workspaceId || existing.userId !== input.userId) {
          throw new MobilePushError(
            409,
            'Expo push token is already bound to another user or workspace',
            'MOBILE_TOKEN_CONFLICT'
          );
        }
        const updated: StoredMobileDeviceToken = {
          ...existing,
          role: input.role,
          platform: input.platform,
          deviceId: input.deviceId ?? existing.deviceId,
          deviceName: input.deviceName ?? existing.deviceName,
          appVersion: input.appVersion ?? existing.appVersion,
          alertCategories: [...input.alertCategories],
          status: 'ACTIVE',
          lastError: undefined,
          updatedAt: new Date(),
        };
        this.tokensById.set(existing.id, updated);
        return { token: cloneToken(updated), created: false };
      }
    }

    const id = new mongoose.Types.ObjectId().toHexString();
    const now = new Date();
    const created: StoredMobileDeviceToken = {
      id,
      workspaceId: input.workspaceId,
      organizationId: input.organizationId,
      userId: input.userId,
      role: input.role,
      expoPushToken: input.expoPushToken,
      platform: input.platform,
      deviceId: input.deviceId,
      deviceName: input.deviceName,
      appVersion: input.appVersion,
      alertCategories: [...input.alertCategories],
      status: 'ACTIVE',
      createdAt: now,
      updatedAt: now,
    };
    this.tokensById.set(id, created);
    this.idByExpoToken.set(input.expoPushToken, id);
    return { token: cloneToken(created), created: true };
  }

  async findById(workspaceId: string, tokenId: string): Promise<StoredMobileDeviceToken | null> {
    const found = this.tokensById.get(tokenId);
    if (!found || found.workspaceId !== workspaceId) return null;
    return cloneToken(found);
  }

  async listActiveForDispatch(
    workspaceId: string,
    filter: DispatchTargetFilter
  ): Promise<StoredMobileDeviceToken[]> {
    return [...this.tokensById.values()]
      .filter((t) => {
        if (t.workspaceId !== workspaceId || t.status !== 'ACTIVE') return false;
        if (!t.alertCategories.includes(filter.category)) return false;
        if (filter.targetUserIds && filter.targetUserIds.length > 0 && !filter.targetUserIds.includes(t.userId)) {
          return false;
        }
        if (filter.targetRoles && filter.targetRoles.length > 0 && !filter.targetRoles.includes(t.role)) {
          return false;
        }
        return true;
      })
      .map(cloneToken);
  }

  async revokeById(workspaceId: string, tokenId: string): Promise<StoredMobileDeviceToken | null> {
    const existing = this.tokensById.get(tokenId);
    if (!existing || existing.workspaceId !== workspaceId) return null;
    const updated: StoredMobileDeviceToken = {
      ...existing,
      status: 'REVOKED',
      updatedAt: new Date(),
    };
    this.tokensById.set(tokenId, updated);
    return cloneToken(updated);
  }

  async markPushOutcomes(workspaceId: string, updates: TokenOutcomeUpdate[]): Promise<void> {
    const now = new Date();
    for (const item of updates) {
      const existing = this.tokensById.get(item.tokenId);
      if (!existing || existing.workspaceId !== workspaceId) continue;
      const updated: StoredMobileDeviceToken = {
        ...existing,
        ...(item.status ? { status: item.status } : {}),
        ...(item.lastPushedAt ? { lastPushedAt: item.lastPushedAt } : {}),
        ...(item.lastError === null
          ? { lastError: undefined }
          : item.lastError !== undefined
            ? { lastError: item.lastError }
            : {}),
        updatedAt: now,
      };
      this.tokensById.set(item.tokenId, updated);
    }
  }
}
