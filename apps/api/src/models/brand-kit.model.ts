import mongoose, { type Model, type Types } from 'mongoose';
import {
  ASPECT_RATIOS,
  BRAND_TONES,
  INDUSTRY_PACK_IDS,
  SUPPORTED_CURRENCIES,
  httpUrlSchema,
  type AspectRatio,
  type BrandTone,
  type IndustryPackId,
  type SupportedCurrency,
} from '@intellivia/shared';
import { tenantPlugin } from '../plugins/tenant-plugin.js';

const HEX_COLOR_REGEX = /^#[0-9A-Fa-f]{6}$/;

function isOptionalHttpUrl(value: string | undefined): boolean {
  if (value === undefined) return true;
  return httpUrlSchema.safeParse(value).success;
}

export interface BrandKitDoc {
  workspaceId: Types.ObjectId;
  brandName: string;
  primaryColor: string;
  secondaryColor?: string;
  accentColor?: string;
  lightLogoUrl?: string;
  darkLogoUrl?: string;
  headingFont?: string;
  bodyFont?: string;
  watermarkEnabled: boolean;
  defaultAspectRatios: AspectRatio[];
  tone: BrandTone;
  targetAudiences: string[];
  valuePropositions: string[];
  proofPoints: string[];
  ctaStyles: string[];
  prohibitedClaims: string[];
  mandatoryDisclaimers: string[];
  aiDisclosureEnabled: boolean;
  primaryLanguage: string;
  spellingVariant: 'en-GB' | 'en-US';
  currency: SupportedCurrency;
  industryPackId?: IndustryPackId;
  contentPillars: string[];
  suggestedSequences: string[];
  aiSystemPromptTemplate?: string;
  posterArchetypes: string[];
  funnelTemplates: string[];
  updatedByUserId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const brandKitSchema = new mongoose.Schema<BrandKitDoc>(
  {
    brandName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 160,
    },
    primaryColor: {
      type: String,
      required: true,
      default: '#0F172A',
      match: HEX_COLOR_REGEX,
    },
    secondaryColor: {
      type: String,
      match: HEX_COLOR_REGEX,
    },
    accentColor: {
      type: String,
      match: HEX_COLOR_REGEX,
    },
    lightLogoUrl: {
      type: String,
      trim: true,
      maxlength: 2048,
      validate: {
        validator: isOptionalHttpUrl,
        message: 'lightLogoUrl must use http or https protocol',
      },
    },
    darkLogoUrl: {
      type: String,
      trim: true,
      maxlength: 2048,
      validate: {
        validator: isOptionalHttpUrl,
        message: 'darkLogoUrl must use http or https protocol',
      },
    },
    headingFont: {
      type: String,
      trim: true,
      maxlength: 80,
    },
    bodyFont: {
      type: String,
      trim: true,
      maxlength: 80,
    },
    watermarkEnabled: {
      type: Boolean,
      required: true,
      default: false,
    },
    defaultAspectRatios: {
      type: [String],
      enum: ASPECT_RATIOS,
      required: true,
      default: ['1:1', '4:5'],
      validate: {
        validator: (arr: string[]) => Array.isArray(arr) && arr.length >= 1,
        message: 'At least one default aspect ratio is required',
      },
    },
    tone: {
      type: String,
      enum: BRAND_TONES,
      required: true,
      default: 'authoritative',
    },
    targetAudiences: {
      type: [String],
      required: true,
      default: [],
    },
    valuePropositions: {
      type: [String],
      required: true,
      default: [],
    },
    proofPoints: {
      type: [String],
      required: true,
      default: [],
    },
    ctaStyles: {
      type: [String],
      required: true,
      default: [],
    },
    prohibitedClaims: {
      type: [String],
      required: true,
      default: [],
    },
    mandatoryDisclaimers: {
      type: [String],
      required: true,
      default: [],
    },
    aiDisclosureEnabled: {
      type: Boolean,
      required: true,
      default: false,
    },
    primaryLanguage: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 16,
      default: 'en-GB',
    },
    spellingVariant: {
      type: String,
      enum: ['en-GB', 'en-US'],
      required: true,
      default: 'en-GB',
    },
    currency: {
      type: String,
      enum: SUPPORTED_CURRENCIES,
      required: true,
      default: 'GBP',
    },
    industryPackId: {
      type: String,
      enum: INDUSTRY_PACK_IDS,
    },
    contentPillars: {
      type: [String],
      required: true,
      default: [],
    },
    suggestedSequences: {
      type: [String],
      required: true,
      default: [],
    },
    aiSystemPromptTemplate: {
      type: String,
      trim: true,
      maxlength: 4000,
    },
    posterArchetypes: {
      type: [String],
      required: true,
      default: [],
    },
    funnelTemplates: {
      type: [String],
      required: true,
      default: [],
    },
    updatedByUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
  },
  {
    timestamps: true,
    collection: 'brand_kits',
  }
);

brandKitSchema.plugin(tenantPlugin);
brandKitSchema.path('workspaceId').index({ unique: true });

export const BrandKitModel: Model<BrandKitDoc> =
  (mongoose.models.BrandKit as Model<BrandKitDoc> | undefined) ??
  mongoose.model<BrandKitDoc>('BrandKit', brandKitSchema);
