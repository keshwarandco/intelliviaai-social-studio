import mongoose, { type Model, type Types } from 'mongoose';
import {
  CREDIT_CATEGORIES,
  PAYMENT_GATEWAYS,
  type CreditCategory,
  type PaymentGatewayType,
} from '@intellivia/shared';

export const CREDIT_LEDGER_ENTRY_TYPES = ['reservation', 'top_up', 'adjustment'] as const;
export type CreditLedgerEntryType = (typeof CREDIT_LEDGER_ENTRY_TYPES)[number];

export const CREDIT_LEDGER_STATUSES = [
  'pending',
  'reserved',
  'settled',
  'refunded',
  'credited',
  'bypassed',
] as const;
export type CreditLedgerStatus = (typeof CREDIT_LEDGER_STATUSES)[number];

export interface CreditLedgerDoc {
  organizationId: Types.ObjectId;
  workspaceId?: Types.ObjectId;
  idempotencyKey: string;
  entryType: CreditLedgerEntryType;
  category?: CreditCategory;
  /** Actual credits deducted or credited (0 when byokBypass === true). */
  amount: number;
  /** Requested credit amount preserved for audit trails (including BYOK bypass rows). */
  requestedAmount?: number;
  balanceAfter?: number;
  byokBypass: boolean;
  status: CreditLedgerStatus;
  refundReason?: string;
  provider?: PaymentGatewayType;
  providerEventId?: string;
  metadata?: Map<string, string>;
  settledAt?: Date;
  refundedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Organization-scoped immutable credit ledger.
 * Intentionally does NOT apply tenantPlugin because org credits pool across
 * workspaces and webhook top-ups arrive at organizationId scope without workspaceId.
 */
const creditLedgerSchema = new mongoose.Schema<CreditLedgerDoc>(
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
    idempotencyKey: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      maxlength: 256,
      immutable: true,
    },
    entryType: {
      type: String,
      enum: CREDIT_LEDGER_ENTRY_TYPES,
      required: true,
      immutable: true,
    },
    category: {
      type: String,
      enum: CREDIT_CATEGORIES,
      required: false,
      immutable: true,
    },
    amount: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: 'amount must be an integer',
      },
      immutable: true,
    },
    requestedAmount: {
      type: Number,
      required: false,
      min: 0,
      validate: {
        validator: (value: number | undefined) => value === undefined || Number.isInteger(value),
        message: 'requestedAmount must be an integer',
      },
      immutable: true,
    },
    balanceAfter: {
      type: Number,
      required: false,
      min: 0,
    },
    byokBypass: {
      type: Boolean,
      required: true,
      default: false,
      immutable: true,
    },
    status: {
      type: String,
      enum: CREDIT_LEDGER_STATUSES,
      required: true,
    },
    refundReason: {
      type: String,
      required: false,
      trim: true,
      maxlength: 500,
    },
    provider: {
      type: String,
      enum: PAYMENT_GATEWAYS,
      required: false,
      immutable: true,
    },
    providerEventId: {
      type: String,
      required: false,
      trim: true,
      maxlength: 256,
      immutable: true,
    },
    metadata: {
      type: Map,
      of: String,
      required: false,
    },
    settledAt: {
      type: Date,
      required: false,
    },
    refundedAt: {
      type: Date,
      required: false,
    },
  },
  {
    timestamps: true,
    collection: 'credit_ledgers',
  }
);

creditLedgerSchema.index({ organizationId: 1, createdAt: -1 });
creditLedgerSchema.index({ organizationId: 1, status: 1 });
creditLedgerSchema.index({ organizationId: 1, workspaceId: 1, createdAt: -1 });

export const CreditLedgerModel: Model<CreditLedgerDoc> =
  (mongoose.models.CreditLedger as Model<CreditLedgerDoc> | undefined) ??
  mongoose.model<CreditLedgerDoc>('CreditLedger', creditLedgerSchema);
