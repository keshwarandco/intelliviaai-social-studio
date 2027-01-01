import mongoose, { type Model, type Types } from 'mongoose';
import {
  PAYMENT_GATEWAYS,
  SUPPORTED_CURRENCIES,
  type PaymentGatewayType,
  type SupportedCurrency,
} from '@intellivia/shared';

export const BILLING_EVENT_STATUSES = ['processed', 'ignored', 'failed'] as const;
export type BillingEventStatus = (typeof BILLING_EVENT_STATUSES)[number];

export const SUBSCRIPTION_STATUSES = [
  'trialing',
  'active',
  'past_due',
  'canceled',
  'inactive',
] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export interface BillingEventDoc {
  organizationId: Types.ObjectId;
  workspaceId?: Types.ObjectId;
  provider: PaymentGatewayType;
  providerEventId: string;
  eventType: string;
  status: BillingEventStatus;
  amountMinor?: number;
  currency?: SupportedCurrency;
  creditsGranted: number;
  planCode?: string;
  subscriptionStatus?: SubscriptionStatus;
  gstin?: string;
  sacCode?: string;
  gstAmountPaise?: number;
  totalPaise?: number;
  metadata?: Map<string, string>;
  processedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Organization-scoped billing webhook deduplication and audit log.
 * Intentionally does NOT apply tenantPlugin because Stripe/Razorpay webhooks
 * operate at organizationId scope and omit workspaceId.
 */
const billingEventSchema = new mongoose.Schema<BillingEventDoc>(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
      immutable: true,
    },
    workspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Workspace',
      required: false,
      index: true,
      immutable: true,
    },
    provider: {
      type: String,
      enum: PAYMENT_GATEWAYS,
      required: true,
      immutable: true,
    },
    providerEventId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      maxlength: 256,
      immutable: true,
    },
    eventType: {
      type: String,
      required: true,
      trim: true,
      maxlength: 128,
      immutable: true,
    },
    status: {
      type: String,
      enum: BILLING_EVENT_STATUSES,
      required: true,
      default: 'processed',
    },
    amountMinor: {
      type: Number,
      required: false,
      min: 0,
      validate: {
        validator: (value: number | undefined) => value === undefined || Number.isInteger(value),
        message: 'amountMinor must be an integer',
      },
    },
    currency: {
      type: String,
      enum: SUPPORTED_CURRENCIES,
      required: false,
    },
    creditsGranted: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: 'creditsGranted must be an integer',
      },
    },
    planCode: {
      type: String,
      required: false,
      trim: true,
      maxlength: 100,
    },
    subscriptionStatus: {
      type: String,
      enum: SUBSCRIPTION_STATUSES,
      required: false,
    },
    gstin: {
      type: String,
      required: false,
      trim: true,
      maxlength: 20,
    },
    sacCode: {
      type: String,
      required: false,
      trim: true,
      maxlength: 16,
    },
    gstAmountPaise: {
      type: Number,
      required: false,
      min: 0,
    },
    totalPaise: {
      type: Number,
      required: false,
      min: 0,
    },
    metadata: {
      type: Map,
      of: String,
      required: false,
    },
    processedAt: {
      type: Date,
      required: false,
    },
  },
  {
    timestamps: true,
    collection: 'billing_events',
  }
);

billingEventSchema.index({ organizationId: 1, createdAt: -1 });
billingEventSchema.index({ organizationId: 1, provider: 1, eventType: 1 });

export const BillingEventModel: Model<BillingEventDoc> =
  (mongoose.models.BillingEvent as Model<BillingEventDoc> | undefined) ??
  mongoose.model<BillingEventDoc>('BillingEvent', billingEventSchema);
