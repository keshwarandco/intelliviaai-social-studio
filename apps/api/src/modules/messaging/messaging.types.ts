import { z } from 'zod';
import { DirectChannelSchema, type DirectChannel } from '@intellivia/shared';
import type { DeliveryReceiptStatus } from '../../models/delivery-receipt.model.js';
import type { ComplianceDecision } from '../compliance/preflight.service.js';
import type {
  ContactComplianceState,
  WorkspaceComplianceConfig,
} from '../compliance/preflight.service.js';

export class MessagingError extends Error {
  public readonly statusCode: number;
  public readonly code?: string;

  constructor(statusCode: number, message: string, code?: string) {
    super(message);
    this.name = 'MessagingError';
    this.statusCode = statusCode;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface ContactMessagingTarget extends ContactComplianceState {
  id: string;
  email?: string;
  phone?: string;
}

export interface WebPushSubscriptionTarget {
  id: string;
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  expirationTime?: number | null;
}

export interface StoredDeliveryReceipt {
  id: string;
  workspaceId: string;
  organizationId: string;
  contactId: string;
  channel: DirectChannel;
  provider: string;
  idempotencyKey: string;
  status: DeliveryReceiptStatus;
  externalMessageId?: string;
  errorMessage?: string;
  errorCode?: string;
  dltTemplateId?: string;
  replyToToken?: string;
  deferUntilUtc?: Date;
  sentAt?: Date;
  creditReservationKey?: string;
  byokBypass: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export type DeliveryReceiptUpdatePatch = Partial<
  Pick<
    StoredDeliveryReceipt,
    'status' | 'errorCode' | 'errorMessage' | 'externalMessageId' | 'sentAt'
  >
>;

export interface MessagingStore {
  findContact(workspaceId: string, contactId: string): Promise<ContactMessagingTarget | null>;
  findActiveWebPushSubscription?(
    workspaceId: string,
    contactId: string
  ): Promise<WebPushSubscriptionTarget | null>;
  getWorkspaceComplianceConfig(workspaceId: string): Promise<WorkspaceComplianceConfig | null>;
  findReceiptByIdempotencyKey(
    workspaceId: string,
    idempotencyKey: string
  ): Promise<StoredDeliveryReceipt | null>;
  createDeliveryReceipt(
    input: Omit<StoredDeliveryReceipt, 'id' | 'createdAt' | 'updatedAt'>
  ): Promise<StoredDeliveryReceipt>;
  updateReceipt(
    workspaceId: string,
    receiptId: string,
    patch: DeliveryReceiptUpdatePatch
  ): Promise<StoredDeliveryReceipt | null>;
}

export const MESSAGING_PROVIDERS = [
  'meta_whatsapp_cloud',
  'resend_email',
  'aws_ses',
  'twilio_sms',
  'smsgatewayhub_dlt',
  'msg91_dlt',
  'gupshup_rcs',
  'web_push',
] as const;

export const CHANNEL_ALLOWED_PROVIDERS: Record<
  DirectChannel,
  readonly (typeof MESSAGING_PROVIDERS)[number][]
> = {
  email: ['resend_email', 'aws_ses'],
  whatsapp: ['meta_whatsapp_cloud'],
  sms: ['twilio_sms', 'smsgatewayhub_dlt', 'msg91_dlt'],
  rcs: ['gupshup_rcs'],
  web_push: ['web_push'],
};

export const SendDirectMessageSchema = z.object({
  contactId: z.string().trim().min(1).max(128),
  channel: DirectChannelSchema,
  provider: z.enum(MESSAGING_PROVIDERS).optional(),
  subject: z.string().trim().min(1).max(300).optional(),
  body: z.string().trim().min(1).max(10000),
  from: z.string().trim().min(1).max(320).optional(),
  senderHeader: z.string().trim().min(1).max(32).optional(),
  templateName: z.string().trim().min(1).max(160).optional(),
  dltTemplateId: z.string().trim().min(1).max(128).optional(),
  replyToToken: z.string().trim().min(1).max(160).optional(),
  idempotencyKey: z.string().trim().min(1).max(256).optional(),
});
export type SendDirectMessageInput = z.input<typeof SendDirectMessageSchema>;

export interface PublicDeliveryReceipt {
  id: string;
  workspaceId: string;
  organizationId: string;
  contactId: string;
  channel: DirectChannel;
  provider: string;
  idempotencyKey: string;
  status: DeliveryReceiptStatus;
  externalMessageId?: string;
  errorMessage?: string;
  errorCode?: string;
  dltTemplateId?: string;
  replyToToken?: string;
  deferUntilUtc?: string;
  sentAt?: string;
  byokBypass: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SendDirectMessageResult {
  httpStatus: 202 | 422;
  receipt: PublicDeliveryReceipt;
  decision: ComplianceDecision;
}
