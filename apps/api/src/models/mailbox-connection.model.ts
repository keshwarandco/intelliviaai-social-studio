import mongoose, { type Model, type Types } from 'mongoose';
import { MAILBOX_PROVIDERS, type MailboxProvider } from '@intellivia/shared';
import type { EncryptedBlob } from '../modules/integrations/vault-crypto.js';
import { tenantPlugin } from '../plugins/tenant-plugin.js';

export const MAILBOX_CONNECTION_STATUSES = [
  'ACTIVE',
  'NEEDS_REAUTH',
  'DISCONNECTED',
] as const;
export type MailboxConnectionStatus = (typeof MAILBOX_CONNECTION_STATUSES)[number];

export interface MailboxConnectionDoc {
  workspaceId: Types.ObjectId;
  organizationId: Types.ObjectId;
  userId?: Types.ObjectId;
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

const encryptedBlobSchema = new mongoose.Schema<EncryptedBlob>(
  {
    ciphertext: { type: String, required: true },
    iv: { type: String, required: true },
    authTag: { type: String, required: true },
    keyVersion: { type: Number, required: true, default: 1 },
  },
  { _id: false }
);

const mailboxConnectionSchema = new mongoose.Schema<MailboxConnectionDoc>(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
      immutable: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    provider: {
      type: String,
      enum: MAILBOX_PROVIDERS,
      required: true,
    },
    emailAddress: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      maxlength: 320,
    },
    encryptedTokens: {
      type: encryptedBlobSchema,
      required: true,
    },
    tokenExpiresAt: {
      type: Date,
    },
    syncInbound: {
      type: Boolean,
      required: true,
      default: true,
    },
    syncOutbound: {
      type: Boolean,
      required: true,
      default: true,
    },
    labelFilter: {
      type: String,
      trim: true,
      maxlength: 120,
    },
    syncCursor: {
      type: String,
      trim: true,
      maxlength: 512,
    },
    status: {
      type: String,
      enum: MAILBOX_CONNECTION_STATUSES,
      required: true,
      default: 'ACTIVE',
      index: true,
    },
    lastSyncedAt: {
      type: Date,
    },
    lastError: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
  },
  {
    timestamps: true,
    collection: 'mailbox_connections',
  }
);

mailboxConnectionSchema.plugin(tenantPlugin);
mailboxConnectionSchema.index(
  { workspaceId: 1, provider: 1, emailAddress: 1 },
  { unique: true }
);

export const MailboxConnectionModel: Model<MailboxConnectionDoc> =
  (mongoose.models.MailboxConnection as Model<MailboxConnectionDoc> | undefined) ??
  mongoose.model<MailboxConnectionDoc>('MailboxConnection', mailboxConnectionSchema);
