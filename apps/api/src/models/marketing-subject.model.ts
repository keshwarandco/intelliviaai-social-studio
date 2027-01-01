import mongoose, { type Model, type Types } from 'mongoose';
import {
  SUBJECT_TYPES,
  SUPPORTED_CURRENCIES,
  httpUrlSchema,
  type MarketingSubjectType,
  type SupportedCurrency,
} from '@intellivia/shared';
import { tenantPlugin } from '../plugins/tenant-plugin.js';

export const SUBJECT_STATUSES = ['active', 'draft', 'archived'] as const;
export type SubjectStatus = (typeof SUBJECT_STATUSES)[number];

export const BILLING_PERIODS = ['one_time', 'monthly', 'annual', 'per_session'] as const;
export type SubjectBillingPeriod = (typeof BILLING_PERIODS)[number];

export const FORBIDDEN_ATTRIBUTE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
export const MAX_ATTRIBUTES_DEPTH = 5;
export const MAX_ATTRIBUTES_KEYS = 100;
export const MAX_ATTRIBUTES_ARRAY_ITEMS = 100;
export const MAX_ATTRIBUTE_KEY_LENGTH = 128;

function isOptionalHttpUrl(value: string | undefined): boolean {
  if (value === undefined) return true;
  return httpUrlSchema.safeParse(value).success;
}

export function isSafeAttributesValue(value: unknown, depth = 0): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return true;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value);
  }
  if (Array.isArray(value)) {
    if (depth >= MAX_ATTRIBUTES_DEPTH) return false;
    if (value.length > MAX_ATTRIBUTES_ARRAY_ITEMS) return false;
    for (const item of value) {
      if (!isSafeAttributesValue(item, depth + 1)) {
        return false;
      }
    }
    return true;
  }
  if (typeof value === 'object') {
    if (depth >= MAX_ATTRIBUTES_DEPTH) return false;
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      return false;
    }
    const keys = Object.getOwnPropertyNames(value);
    if (keys.length > MAX_ATTRIBUTES_KEYS) return false;
    for (const key of keys) {
      if (FORBIDDEN_ATTRIBUTE_KEYS.has(key)) {
        return false;
      }
      if (key.trim().length === 0 || key.length > MAX_ATTRIBUTE_KEY_LENGTH) {
        return false;
      }
      const child = (value as Record<string, unknown>)[key];
      if (child !== undefined && !isSafeAttributesValue(child, depth + 1)) {
        return false;
      }
    }
    return true;
  }
  return false;
}

function isSafeAttributesRecord(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  return isSafeAttributesValue(value, 0);
}

export interface SubjectPricingDoc {
  amount: number;
  currency: SupportedCurrency;
  billingPeriod: SubjectBillingPeriod;
  discountLabel?: string;
}

export interface MarketingSubjectDoc {
  workspaceId: Types.ObjectId;
  subjectType: MarketingSubjectType;
  title: string;
  subtitle?: string;
  description?: string;
  category?: string;
  pricing?: SubjectPricingDoc;
  landingUrl?: string;
  bookingUrl?: string;
  mediaAssets: string[];
  attributes: Record<string, unknown>;
  complianceFacts: string[];
  status: SubjectStatus;
  createdByUserId?: Types.ObjectId;
  updatedByUserId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const subjectPricingSchema = new mongoose.Schema<SubjectPricingDoc>(
  {
    amount: {
      type: Number,
      required: true,
      min: 0,
    },
    currency: {
      type: String,
      enum: SUPPORTED_CURRENCIES,
      required: true,
    },
    billingPeriod: {
      type: String,
      enum: BILLING_PERIODS,
      required: true,
      default: 'one_time',
    },
    discountLabel: {
      type: String,
      trim: true,
      maxlength: 80,
    },
  },
  { _id: false }
);

const marketingSubjectSchema = new mongoose.Schema<MarketingSubjectDoc>(
  {
    subjectType: {
      type: String,
      enum: SUBJECT_TYPES,
      required: true,
      index: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    subtitle: {
      type: String,
      trim: true,
      maxlength: 300,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 4000,
    },
    category: {
      type: String,
      trim: true,
      maxlength: 120,
    },
    pricing: {
      type: subjectPricingSchema,
      required: false,
    },
    landingUrl: {
      type: String,
      trim: true,
      maxlength: 2048,
      validate: {
        validator: isOptionalHttpUrl,
        message: 'landingUrl must use http or https protocol',
      },
    },
    bookingUrl: {
      type: String,
      trim: true,
      maxlength: 2048,
      validate: {
        validator: isOptionalHttpUrl,
        message: 'bookingUrl must use http or https protocol',
      },
    },
    mediaAssets: {
      type: [String],
      required: true,
      default: [],
      validate: [
        {
          validator: (arr: string[]) => Array.isArray(arr) && arr.length <= 50,
          message: 'mediaAssets cannot exceed 50 items',
        },
        {
          validator: (arr: string[]) =>
            Array.isArray(arr) && arr.every((url) => httpUrlSchema.safeParse(url).success),
          message: 'All mediaAssets URLs must use http or https protocol',
        },
      ],
    },
    attributes: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
      default: {},
      validate: {
        validator: (value: unknown) => isSafeAttributesRecord(value),
        message: 'attributes must be a prototype-safe plain object',
      },
    },
    complianceFacts: {
      type: [String],
      required: true,
      default: [],
    },
    status: {
      type: String,
      enum: SUBJECT_STATUSES,
      required: true,
      default: 'active',
    },
    createdByUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    updatedByUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
  },
  {
    timestamps: true,
    collection: 'marketing_subjects',
    minimize: false,
  }
);

marketingSubjectSchema.plugin(tenantPlugin);
marketingSubjectSchema.index({ workspaceId: 1, subjectType: 1, status: 1 });
marketingSubjectSchema.index({ workspaceId: 1, status: 1, updatedAt: -1 });

export const MarketingSubjectModel: Model<MarketingSubjectDoc> =
  (mongoose.models.MarketingSubject as Model<MarketingSubjectDoc> | undefined) ??
  mongoose.model<MarketingSubjectDoc>('MarketingSubject', marketingSubjectSchema);
