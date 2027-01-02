import { z } from 'zod';
import type { MailboxProvider } from '@intellivia/shared';
import type { MailboxConnectionStatus } from '../../models/mailbox-connection.model.js';
import type { EncryptedBlob } from '../integrations/vault-crypto.js';

export const MailboxSendInputSchema = z.object({
  toEmail: z.string().trim().email().max(320),
  subject: z.string().trim().min(1).max(300),
  bodyText: z.string().trim().min(1).max(100_000),
  threadId: z.string().trim().min(1).max(120).optional(),
});
export type MailboxSendInput = z.infer<typeof MailboxSendInputSchema>;

export class MailboxSyncError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, message: string, code = 'MAILBOX_SYNC_ERROR') {
    super(message);
    this.name = 'MailboxSyncError';
    this.statusCode = statusCode;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface PlaintextMailboxTokens {
  accessToken: string;
  refreshToken: string;
}

export interface StoredMailboxConnection {
  id: string;
  workspaceId: string;
  organizationId: string;
  userId?: string;
  provider: MailboxProvider;
  emailAddress: string;
  encryptedTokens: EncryptedBlob;
  tokenExpiresAt?: Date;
  syncInbound: boolean;
  syncOutbound: boolean;
  labelFilter?: string;
  syncCursor?: string;
  status: MailboxConnectionStatus;
  lastSyncedAt?: Date;
  lastError?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface PublicMailboxConnection {
  id: string;
  workspaceId: string;
  organizationId: string;
  provider: MailboxProvider;
  emailAddress: string;
  syncInbound: boolean;
  syncOutbound: boolean;
  labelFilter?: string;
  syncCursor?: string;
  status: MailboxConnectionStatus;
  tokenExpiresAt?: string;
  lastSyncedAt?: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export function toPublicMailboxConnection(doc: StoredMailboxConnection): PublicMailboxConnection {
  return {
    id: doc.id,
    workspaceId: doc.workspaceId,
    organizationId: doc.organizationId,
    provider: doc.provider,
    emailAddress: doc.emailAddress,
    syncInbound: doc.syncInbound,
    syncOutbound: doc.syncOutbound,
    ...(doc.labelFilter ? { labelFilter: doc.labelFilter } : {}),
    ...(doc.syncCursor ? { syncCursor: doc.syncCursor } : {}),
    status: doc.status,
    ...(doc.tokenExpiresAt ? { tokenExpiresAt: doc.tokenExpiresAt.toISOString() } : {}),
    ...(doc.lastSyncedAt ? { lastSyncedAt: doc.lastSyncedAt.toISOString() } : {}),
    ...(doc.lastError ? { lastError: doc.lastError } : {}),
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

export interface CreateMailboxConnectionInput {
  workspaceId: string;
  organizationId: string;
  userId?: string;
  provider: MailboxProvider;
  emailAddress: string;
  tokens: PlaintextMailboxTokens;
  tokenExpiresAt?: Date;
  syncInbound: boolean;
  syncOutbound: boolean;
  labelFilter?: string;
  syncCursor?: string;
}

export interface MailboxSyncStateUpdate {
  tokens?: PlaintextMailboxTokens;
  tokenExpiresAt?: Date;
  syncCursor?: string;
  status?: MailboxConnectionStatus;
  lastSyncedAt?: Date;
  lastError?: string | null;
}

export interface MailboxConnectionStore {
  upsertConnection(input: CreateMailboxConnectionInput): Promise<StoredMailboxConnection>;
  findById(workspaceId: string, connectionId: string): Promise<StoredMailboxConnection | null>;
  listByWorkspace(workspaceId: string): Promise<StoredMailboxConnection[]>;
  decryptConnectionTokens(connection: StoredMailboxConnection): PlaintextMailboxTokens;
  updateSyncState(
    workspaceId: string,
    connectionId: string,
    update: MailboxSyncStateUpdate
  ): Promise<StoredMailboxConnection | null>;
}

export interface OAuthExchangeResult {
  emailAddress: string;
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
  initialCursor?: string;
}

export interface PolledMailboxMessage {
  externalMessageId: string;
  externalThreadKey: string;
  fromEmail: string;
  fromName?: string;
  subject?: string;
  bodyText: string;
  receivedAt: Date;
}

export interface MailboxPollResult {
  messages: PolledMailboxMessage[];
  nextCursor?: string;
}

export interface MailboxProviderAdapter {
  exchangeAuthCode(input: {
    authorizationCode: string;
    redirectUri: string;
    codeVerifier?: string;
    fallbackEmailAddress?: string;
  }): Promise<OAuthExchangeResult>;
  refreshAccessToken(refreshToken: string): Promise<{
    accessToken: string;
    refreshToken?: string;
    expiresInSeconds: number;
  }>;
  pollMessages(input: {
    accessToken: string;
    sinceCursor?: string;
    maxMessages: number;
    labelFilter?: string;
  }): Promise<MailboxPollResult>;
  sendMessage(input: {
    accessToken: string;
    toEmail: string;
    subject: string;
    bodyText: string;
    threadKey?: string;
  }): Promise<{ externalMessageId: string }>;
}

export interface MailboxOAuthConfig {
  googleClientId?: string;
  googleClientSecret?: string;
  m365ClientId?: string;
  m365ClientSecret?: string;
  m365Tenant?: string;
}

export interface MailboxSyncSummary {
  connectionId: string;
  ingestedCount: number;
  deduplicatedCount: number;
  nextCursor?: string;
}
