import mongoose, { type Model, type Types } from 'mongoose';
import type { ConsentModel as ConsentModelType } from '@intellivia/shared';
import { tenantPlugin } from '../plugins/tenant-plugin.js';

export const CONSENT_CHANNELS = [
  'email',
  'sms',
  'whatsapp',
  'rcs',
  'web_push',
  'ai_processing',
  'marketing_all',
] as const;
export type ConsentChannel = (typeof CONSENT_CHANNELS)[number];

export const CONSENT_TYPES = [
  'express',
  'implied',
  'transactional',
  'legitimate_interest',
  'withdrawn',
] as const;
export type ConsentType = (typeof CONSENT_TYPES)[number];

export const CONSENT_MODELS = [
  'GDPR',
  'CCPA',
  'CASL',
  'APPs',
  'NZ_PRIVACY',
  'DPDP',
] as const satisfies readonly ConsentModelType[];
type _AssertConsentModelsExhaustive = Exclude<ConsentModelType, (typeof CONSENT_MODELS)[number]> extends never
  ? true
  : never;
const _consentModelsParityCheck: _AssertConsentModelsExhaustive = true;
void _consentModelsParityCheck;

export interface ConsentRecordDoc {
  workspaceId: Types.ObjectId;
  contactId?: Types.ObjectId;
  subjectEmail?: string;
  subjectPhone?: string;
  channel: ConsentChannel;
  consentType: ConsentType;
  consentModel: ConsentModelType;
  purpose: string;
  source: string;
  granted: boolean;
  grantedAt: Date;
  expiresAt?: Date;
  withdrawnAt?: Date;
  evidence?: {
    ipAddress?: string;
    userAgent?: string;
    formUrl?: string;
    textSnapshot?: string;
  };
  recordedByUserId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const consentRecordSchema = new mongoose.Schema<ConsentRecordDoc>(
  {
    contactId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Contact',
      index: true,
    },
    subjectEmail: {
      type: String,
      lowercase: true,
      trim: true,
      maxlength: 320,
    },
    subjectPhone: {
      type: String,
      trim: true,
      maxlength: 40,
    },
    channel: {
      type: String,
      enum: CONSENT_CHANNELS,
      required: true,
    },
    consentType: {
      type: String,
      enum: CONSENT_TYPES,
      required: true,
    },
    consentModel: {
      type: String,
      enum: CONSENT_MODELS,
      required: true,
    },
    purpose: {
      type: String,
      required: true,
      trim: true,
      maxlength: 500,
    },
    source: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    granted: {
      type: Boolean,
      required: true,
    },
    grantedAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
    expiresAt: {
      type: Date,
    },
    withdrawnAt: {
      type: Date,
    },
    evidence: {
      ipAddress: { type: String, maxlength: 128 },
      userAgent: { type: String, maxlength: 512 },
      formUrl: { type: String, maxlength: 2048 },
      textSnapshot: { type: String, maxlength: 2000 },
    },
    recordedByUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
  },
  {
    timestamps: true,
    collection: 'consent_records',
  }
);

consentRecordSchema.plugin(tenantPlugin);
consentRecordSchema.index({ workspaceId: 1, contactId: 1, channel: 1, createdAt: -1 });
consentRecordSchema.index({ workspaceId: 1, subjectEmail: 1 });
consentRecordSchema.index({ workspaceId: 1, subjectPhone: 1 });

export const ConsentRecordModel: Model<ConsentRecordDoc> =
  (mongoose.models.ConsentRecord as Model<ConsentRecordDoc> | undefined) ??
  mongoose.model<ConsentRecordDoc>('ConsentRecord', consentRecordSchema);
