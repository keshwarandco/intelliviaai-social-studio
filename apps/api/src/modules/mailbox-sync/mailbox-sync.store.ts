import type { MailboxProvider } from '@intellivia/shared';
import {
  MailboxConnectionModel,
  type MailboxConnectionDoc,
} from '../../models/mailbox-connection.model.js';
import { isValidObjectIdValue } from '../../plugins/tenant-plugin.js';
import { decryptSecrets, encryptSecrets } from '../integrations/vault-crypto.js';
import {
  MailboxSyncError,
  type CreateMailboxConnectionInput,
  type MailboxConnectionStore,
  type MailboxSyncStateUpdate,
  type PlaintextMailboxTokens,
  type StoredMailboxConnection,
} from './mailbox-sync.types.js';

type LeanMailboxConnection = MailboxConnectionDoc & { _id: { toHexString(): string } };

function buildAad(workspaceId: string, provider: MailboxProvider): string {
  return `${workspaceId}:mailbox:${provider}`;
}

function mapDoc(doc: LeanMailboxConnection): StoredMailboxConnection {
  return {
    id: doc._id.toHexString(),
    workspaceId: doc.workspaceId.toHexString(),
    organizationId: doc.organizationId.toHexString(),
    ...(doc.userId ? { userId: doc.userId.toHexString() } : {}),
    provider: doc.provider,
    emailAddress: doc.emailAddress,
    encryptedTokens: doc.encryptedTokens,
    tokenExpiresAt: doc.tokenExpiresAt,
    syncInbound: doc.syncInbound,
    syncOutbound: doc.syncOutbound,
    labelFilter: doc.labelFilter,
    syncCursor: doc.syncCursor,
    status: doc.status,
    lastSyncedAt: doc.lastSyncedAt,
    lastError: doc.lastError,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export class MongoMailboxSyncStore implements MailboxConnectionStore {
  constructor(private readonly vaultMasterKey: string) {}

  async upsertConnection(input: CreateMailboxConnectionInput): Promise<StoredMailboxConnection> {
    if (!isValidObjectIdValue(input.workspaceId) || !isValidObjectIdValue(input.organizationId)) {
      throw new MailboxSyncError(400, 'Invalid workspace or organization ID', 'VALIDATION_ERROR');
    }
    const encryptedTokens = encryptSecrets(
      {
        accessToken: input.tokens.accessToken,
        refreshToken: input.tokens.refreshToken,
      },
      this.vaultMasterKey,
      buildAad(input.workspaceId, input.provider)
    );

    const $set: Record<string, unknown> = {
      encryptedTokens,
      syncInbound: input.syncInbound,
      syncOutbound: input.syncOutbound,
      status: 'ACTIVE',
    };
    if (input.userId && isValidObjectIdValue(input.userId)) $set.userId = input.userId;
    if (input.tokenExpiresAt) $set.tokenExpiresAt = input.tokenExpiresAt;
    if (input.labelFilter !== undefined) $set.labelFilter = input.labelFilter;
    if (input.syncCursor !== undefined) $set.syncCursor = input.syncCursor;

    const doc = await MailboxConnectionModel.findOneAndUpdate(
      {
        workspaceId: input.workspaceId,
        provider: input.provider,
        emailAddress: input.emailAddress.toLowerCase(),
      },
      {
        $set,
        $unset: { lastError: 1 },
        $setOnInsert: {
          workspaceId: input.workspaceId,
          organizationId: input.organizationId,
          provider: input.provider,
          emailAddress: input.emailAddress.toLowerCase(),
        },
      },
      { upsert: true, new: true }
    ).lean();

    if (!doc) {
      throw new MailboxSyncError(500, 'Failed to persist mailbox connection', 'PERSISTENCE_ERROR');
    }
    return mapDoc(doc as LeanMailboxConnection);
  }

  async findById(workspaceId: string, connectionId: string): Promise<StoredMailboxConnection | null> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(connectionId)) return null;
    const doc = await MailboxConnectionModel.findOne({ workspaceId, _id: connectionId }).lean();
    return doc ? mapDoc(doc as LeanMailboxConnection) : null;
  }

  async listByWorkspace(workspaceId: string): Promise<StoredMailboxConnection[]> {
    if (!isValidObjectIdValue(workspaceId)) return [];
    const docs = await MailboxConnectionModel.find({ workspaceId }).sort({ createdAt: -1 }).lean();
    return docs.map((doc) => mapDoc(doc as LeanMailboxConnection));
  }

  decryptConnectionTokens(connection: StoredMailboxConnection): PlaintextMailboxTokens {
    const raw = decryptSecrets(
      connection.encryptedTokens,
      this.vaultMasterKey,
      buildAad(connection.workspaceId, connection.provider)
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
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(connectionId)) return null;
    const existing = await this.findById(workspaceId, connectionId);
    if (!existing) return null;

    const $set: Record<string, unknown> = {};
    const $unset: Record<string, 1> = {};
    if (update.tokens) {
      $set.encryptedTokens = encryptSecrets(
        { accessToken: update.tokens.accessToken, refreshToken: update.tokens.refreshToken },
        this.vaultMasterKey,
        buildAad(workspaceId, existing.provider)
      );
    }
    if (update.tokenExpiresAt) $set.tokenExpiresAt = update.tokenExpiresAt;
    if (update.syncCursor !== undefined) $set.syncCursor = update.syncCursor;
    if (update.status) $set.status = update.status;
    if (update.lastSyncedAt) $set.lastSyncedAt = update.lastSyncedAt;
    if (update.lastError === null) $unset.lastError = 1;
    else if (update.lastError !== undefined) $set.lastError = update.lastError;

    const mongoUpdate: Record<string, unknown> = {};
    if (Object.keys($set).length > 0) mongoUpdate.$set = $set;
    if (Object.keys($unset).length > 0) mongoUpdate.$unset = $unset;
    if (Object.keys(mongoUpdate).length === 0) return existing;

    const doc = await MailboxConnectionModel.findOneAndUpdate(
      { workspaceId, _id: connectionId },
      mongoUpdate,
      { new: true }
    ).lean();
    return doc ? mapDoc(doc as LeanMailboxConnection) : null;
  }
}
