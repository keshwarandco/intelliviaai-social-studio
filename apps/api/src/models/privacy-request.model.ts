import mongoose, { type Model, type Types } from 'mongoose';
import type { ConsentModel as ConsentModelType } from '@intellivia/shared';
import { tenantPlugin } from '../plugins/tenant-plugin.js';
import { CONSENT_MODELS } from './consent-record.model.js';

export const PRIVACY_REQUEST_TYPES = [
  'export',
  'delete',
  'anonymize',
  'access',
  'rectification',
  'opt_out',
] as const;
export type PrivacyRequestType = (typeof PRIVACY_REQUEST_TYPES)[number];

export const PRIVACY_REQUEST_STATUSES = ['pending', 'in_progress', 'completed', 'rejected'] as const;
export type PrivacyRequestStatus = (typeof PRIVACY_REQUEST_STATUSES)[number];

export interface PrivacyRequestDoc {
  workspaceId: Types.ObjectId;
  contactId?: Types.ObjectId;
  subjectEmail?: string;
  subjectPhone?: string;
  requestType: PrivacyRequestType;
  status: PrivacyRequestStatus;
  consentModel: ConsentModelType;
  requestedAt: Date;
  dueAt: Date;
  completedAt?: Date;
  requestedBy: string;
  processedByUserId?: Types.ObjectId;
  notes?: string;
  exportArtifactKey?: string;
  createdAt: Date;
  updatedAt: Date;
}

const privacyRequestSchema = new mongoose.Schema<PrivacyRequestDoc>(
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
    requestType: {
      type: String,
      enum: PRIVACY_REQUEST_TYPES,
      required: true,
    },
    status: {
      type: String,
      enum: PRIVACY_REQUEST_STATUSES,
      required: true,
      default: 'pending',
    },
    consentModel: {
      type: String,
      enum: CONSENT_MODELS,
      required: true,
    },
    requestedAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
    dueAt: {
      type: Date,
      required: true,
    },
    completedAt: {
      type: Date,
    },
    requestedBy: {
      type: String,
      required: true,
      trim: true,
      maxlength: 320,
    },
    processedByUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    notes: {
      type: String,
      trim: true,
      maxlength: 2000,
    },
    exportArtifactKey: {
      type: String,
      trim: true,
      maxlength: 512,
    },
  },
  {
    timestamps: true,
    collection: 'privacy_requests',
  }
);

privacyRequestSchema.plugin(tenantPlugin);
privacyRequestSchema.index({ workspaceId: 1, status: 1, dueAt: 1 });
privacyRequestSchema.index({ workspaceId: 1, contactId: 1 });

export const PrivacyRequestModel: Model<PrivacyRequestDoc> =
  (mongoose.models.PrivacyRequest as Model<PrivacyRequestDoc> | undefined) ??
  mongoose.model<PrivacyRequestDoc>('PrivacyRequest', privacyRequestSchema);
