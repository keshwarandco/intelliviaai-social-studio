import mongoose, { type Model, type Types } from 'mongoose';
import { DIRECT_CHANNELS, type DirectChannel } from '@intellivia/shared';
import { tenantPlugin } from '../plugins/tenant-plugin.js';

export const DELIVERY_RECEIPT_STATUSES = ['QUEUED', 'DEFERRED', 'SENT', 'FAILED'] as const;
export type DeliveryReceiptStatus = (typeof DELIVERY_RECEIPT_STATUSES)[number];

export interface DeliveryReceiptDoc {
  workspaceId: Types.ObjectId;
  organizationId: Types.ObjectId;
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

const deliveryReceiptSchema = new mongoose.Schema<DeliveryReceiptDoc>(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
      immutable: true,
    },
    contactId: {
      type: String,
      required: true,
      trim: true,
      maxlength: 128,
      index: true,
    },
    channel: {
      type: String,
      enum: DIRECT_CHANNELS,
      required: true,
      index: true,
    },
    provider: {
      type: String,
      required: true,
      trim: true,
      maxlength: 64,
    },
    idempotencyKey: {
      type: String,
      required: true,
      trim: true,
      maxlength: 256,
    },
    status: {
      type: String,
      enum: DELIVERY_RECEIPT_STATUSES,
      required: true,
      index: true,
    },
    externalMessageId: {
      type: String,
      trim: true,
      maxlength: 256,
    },
    errorMessage: {
      type: String,
      maxlength: 2000,
    },
    errorCode: {
      type: String,
      trim: true,
      maxlength: 128,
    },
    dltTemplateId: {
      type: String,
      trim: true,
      maxlength: 128,
    },
    replyToToken: {
      type: String,
      trim: true,
      maxlength: 160,
    },
    deferUntilUtc: {
      type: Date,
    },
    sentAt: {
      type: Date,
    },
    creditReservationKey: {
      type: String,
      trim: true,
      maxlength: 256,
    },
    byokBypass: {
      type: Boolean,
      required: true,
      default: false,
    },
  },
  {
    timestamps: true,
    collection: 'delivery_receipts',
  }
);

deliveryReceiptSchema.plugin(tenantPlugin);
deliveryReceiptSchema.index({ workspaceId: 1, idempotencyKey: 1 }, { unique: true });
deliveryReceiptSchema.index({ workspaceId: 1, contactId: 1, createdAt: -1 });
deliveryReceiptSchema.index({ workspaceId: 1, status: 1, createdAt: -1 });

export const DeliveryReceiptModel: Model<DeliveryReceiptDoc> =
  (mongoose.models.DeliveryReceipt as Model<DeliveryReceiptDoc> | undefined) ??
  mongoose.model<DeliveryReceiptDoc>('DeliveryReceipt', deliveryReceiptSchema);
