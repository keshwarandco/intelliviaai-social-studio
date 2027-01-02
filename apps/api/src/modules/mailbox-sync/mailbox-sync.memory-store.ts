import mongoose from 'mongoose';
import { decryptSecrets, encryptSecrets } from '../integrations/vault-crypto.js';
import type {
  CreateMailboxConnectionInput,
  MailboxConnectionStore,
  MailboxSyncStateUpdate,
  PlaintextMailboxTokens,
  StoredMailboxConnection,
} from './mailbox-sync.types.js';

function cloneConnection(doc: StoredMailboxConnection): StoredMailboxConnection {
  return {
    ...doc,
    encryptedTokens: { ...doc.encryptedTokens },
  };
}

export class InMemoryMailboxSyncStore implements MailboxConnectionStore {
  private readonly items = new Map<string, StoredMailboxConnection>();
  private readonly vaultMasterKey: string;

  constructor(options: { vaultMasterKey: string }) {
    this.vaultMasterKey = options.vaultMasterKey;
  }

  async upsertConnection(input: CreateMailboxConnectionInput): Promise<StoredMailboxConnection> {
    const email = input.emailAddress.toLowerCase();
    const encryptedTokens = encryptSecrets(
      { accessToken: input.tokens.accessToken, refreshToken: input.tokens.refreshToken },
      this.vaultMasterKey,
      `${input.workspaceId}:mailbox:${input.provider}`
    );
    const existing = [...this.items.values()].find(
      (c) =>
        c.workspaceId === input.workspaceId &&
        c.provider === input.provider &&
        c.emailAddress === email
    );

    const now = new Date();
    const record: StoredMailboxConnection = existing
      ? {
          ...existing,
          userId: input.userId ?? existing.userId,
          encryptedTokens,
          tokenExpiresAt: input.tokenExpiresAt ?? existing.tokenExpiresAt,
          syncInbound: input.syncInbound,
          syncOutbound: input.syncOutbound,
          labelFilter: input.labelFilter,
          syncCursor: input.syncCursor ?? existing.syncCursor,
          status: 'ACTIVE',
          lastError: undefined,
          updatedAt: now,
        }
      : {
          id: new mongoose.Types.ObjectId().toHexString(),
          workspaceId: input.workspaceId,
          organizationId: input.organizationId,
          userId: input.userId,
          provider: input.provider,
          emailAddress: email,
          encryptedTokens,
          tokenExpiresAt: input.tokenExpiresAt,
          syncInbound: input.syncInbound,
          syncOutbound: input.syncOutbound,
          labelFilter: input.labelFilter,
          syncCursor: input.syncCursor,
          status: 'ACTIVE',
          createdAt: now,
          updatedAt: now,
        };

    this.items.set(record.id, record);
    return cloneConnection(record);
  }

  async findById(workspaceId: string, connectionId: string): Promise<StoredMailboxConnection | null> {
    const found = this.items.get(connectionId);
    if (!found || found.workspaceId !== workspaceId) return null;
    return cloneConnection(found);
  }

  async listByWorkspace(workspaceId: string): Promise<StoredMailboxConnection[]> {
    return [...this.items.values()]
      .filter((c) => c.workspaceId === workspaceId)
      .map(cloneConnection);
  }

  decryptConnectionTokens(connection: StoredMailboxConnection): PlaintextMailboxTokens {
    const raw = decryptSecrets(
      connection.encryptedTokens,
      this.vaultMasterKey,
      `${connection.workspaceId}:mailbox:${connection.provider}`
    );
    return {
      accessToken: raw.accessToken ?? '',
      refreshToken: raw.refreshToken ?? '',
    };
  }

  async updateSyncState(
    workspaceId: string,
    connectionId: string,
    update: MailboxSyncStateUpdate
  ): Promise<StoredMailboxConnection | null> {
    const existing = this.items.get(connectionId);
    if (!existing || existing.workspaceId !== workspaceId) return null;

    const updated: StoredMailboxConnection = {
      ...existing,
      ...(update.tokens
        ? {
            encryptedTokens: encryptSecrets(
              { accessToken: update.tokens.accessToken, refreshToken: update.tokens.refreshToken },
              this.vaultMasterKey,
              `${workspaceId}:mailbox:${existing.provider}`
            ),
          }
        : {}),
      ...(update.tokenExpiresAt ? { tokenExpiresAt: update.tokenExpiresAt } : {}),
      ...(update.syncCursor !== undefined ? { syncCursor: update.syncCursor } : {}),
      ...(update.status ? { status: update.status } : {}),
      ...(update.lastSyncedAt ? { lastSyncedAt: update.lastSyncedAt } : {}),
      ...(update.lastError === null
        ? { lastError: undefined }
        : update.lastError !== undefined
          ? { lastError: update.lastError }
          : {}),
      updatedAt: new Date(),
    };
    this.items.set(connectionId, updated);
    return cloneConnection(updated);
  }

  async findRawForTest(workspaceId: string, connectionId: string): Promise<StoredMailboxConnection | null> {
    return this.findById(workspaceId, connectionId);
  }

  async forceExpiryForTest(workspaceId: string, connectionId: string, expiredAt: Date): Promise<void> {
    const existing = this.items.get(connectionId);
    if (!existing || existing.workspaceId !== workspaceId) return;
    this.items.set(connectionId, { ...existing, tokenExpiresAt: expiredAt });
  }
}
