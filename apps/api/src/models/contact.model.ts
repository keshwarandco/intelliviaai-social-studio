import mongoose, { type Model, type Types } from 'mongoose';
import {
  DIRECT_CHANNELS,
  TARGET_COUNTRIES,
  type ConsentModel as ConsentModelType,
  type DirectChannel,
  type TargetCountry,
} from '@intellivia/shared';
import { tenantPlugin } from '../plugins/tenant-plugin.js';
import { CONSENT_MODELS } from './consent-record.model.js';

export const CASL_CONSENT_TYPES = ['express', 'implied'] as const;
export type CaslConsentType = (typeof CASL_CONSENT_TYPES)[number];

export interface ContactDoc {
  workspaceId: Types.ObjectId;
  email?: string;
  phone?: string;
  firstName?: string;
  lastName?: string;
  country: TargetCountry;
  timezone?: string;
  smsOptIn: boolean;
  emailOptIn: boolean;
  whatsappOptIn: boolean;
  rcsOptIn: boolean;
  webPushOptIn: boolean;
  suppressedChannels: DirectChannel[];
  caslConsentType?: CaslConsentType;
  caslConsentedAt?: Date;
  consentModel?: ConsentModelType;
  tags: string[];
  source?: string;
  isErased: boolean;
  erasedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const contactSchema = new mongoose.Schema<ContactDoc>(
  {
    email: {
      type: String,
      lowercase: true,
      trim: true,
      maxlength: 320,
    },
    phone: {
      type: String,
      trim: true,
      maxlength: 40,
    },
    firstName: {
      type: String,
      trim: true,
      maxlength: 120,
    },
    lastName: {
      type: String,
      trim: true,
      maxlength: 120,
    },
    country: {
      type: String,
      enum: TARGET_COUNTRIES,
      required: true,
    },
    timezone: {
      type: String,
      trim: true,
      maxlength: 100,
    },
    smsOptIn: {
      type: Boolean,
      required: true,
      default: false,
    },
    emailOptIn: {
      type: Boolean,
      required: true,
      default: false,
    },
    whatsappOptIn: {
      type: Boolean,
      required: true,
      default: false,
    },
    rcsOptIn: {
      type: Boolean,
      required: true,
      default: false,
    },
    webPushOptIn: {
      type: Boolean,
      required: true,
      default: false,
    },
    suppressedChannels: {
      type: [String],
      enum: DIRECT_CHANNELS,
      required: true,
      default: [],
    },
    caslConsentType: {
      type: String,
      enum: CASL_CONSENT_TYPES,
    },
    caslConsentedAt: {
      type: Date,
    },
    consentModel: {
      type: String,
      enum: CONSENT_MODELS,
    },
    tags: {
      type: [String],
      required: true,
      default: [],
    },
    source: {
      type: String,
      trim: true,
      maxlength: 200,
    },
    isErased: {
      type: Boolean,
      required: true,
      default: false,
    },
    erasedAt: {
      type: Date,
    },
  },
  {
    timestamps: true,
    collection: 'contacts',
  }
);

contactSchema.plugin(tenantPlugin);
contactSchema.index(
  { workspaceId: 1, email: 1 },
  { unique: true, partialFilterExpression: { email: { $type: 'string' } } }
);
contactSchema.index({ workspaceId: 1, phone: 1 });
contactSchema.index({ workspaceId: 1, country: 1, isErased: 1 });

export const ContactModel: Model<ContactDoc> =
  (mongoose.models.Contact as Model<ContactDoc> | undefined) ??
  mongoose.model<ContactDoc>('Contact', contactSchema);
