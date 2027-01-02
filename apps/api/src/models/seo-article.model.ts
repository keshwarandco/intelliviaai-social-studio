import mongoose, { type Model, type Types } from 'mongoose';
import {
  SEO_PUBLISH_TARGETS,
  SEO_SCHEMA_TYPES,
  type SeoPublishTarget,
  type SeoSchemaType,
} from '@intellivia/shared';
import { tenantPlugin } from '../plugins/tenant-plugin.js';

export const SEO_ARTICLE_STATUSES = ['DRAFT', 'PUBLISHED', 'FAILED'] as const;
export type SeoArticleStatus = (typeof SEO_ARTICLE_STATUSES)[number];

export const SEO_TARGET_RESULT_STATUSES = ['PUBLISHED', 'FAILED', 'SKIPPED'] as const;
export type SeoTargetResultStatus = (typeof SEO_TARGET_RESULT_STATUSES)[number];

export interface SeoTargetPublishResultDoc {
  target: SeoPublishTarget;
  status: SeoTargetResultStatus;
  externalId?: string;
  externalUrl?: string;
  error?: string;
  publishedAt?: Date;
}

export interface SeoArticleDoc {
  workspaceId: Types.ObjectId;
  organizationId: Types.ObjectId;
  title: string;
  slug: string;
  targetKeyword: string;
  secondaryKeywords: string[];
  metaDescription?: string;
  contentMarkdown: string;
  subjectId?: Types.ObjectId;
  publishTargets: SeoPublishTarget[];
  schemaType: SeoSchemaType;
  jsonLd: Record<string, unknown>;
  aiBrief?: Record<string, unknown>;
  isAiGenerated: boolean;
  status: SeoArticleStatus;
  publishedAt?: Date;
  targetResults: SeoTargetPublishResultDoc[];
  createdByUserId?: string;
  createdAt: Date;
  updatedAt: Date;
}

const targetResultSchema = new mongoose.Schema<SeoTargetPublishResultDoc>(
  {
    target: { type: String, enum: SEO_PUBLISH_TARGETS, required: true },
    status: { type: String, enum: SEO_TARGET_RESULT_STATUSES, required: true },
    externalId: { type: String, trim: true, maxlength: 256 },
    externalUrl: { type: String, trim: true, maxlength: 2048 },
    error: { type: String, trim: true, maxlength: 1000 },
    publishedAt: { type: Date },
  },
  { _id: false }
);

const seoArticleSchema = new mongoose.Schema<SeoArticleDoc>(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
      immutable: true,
    },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    slug: { type: String, required: true, lowercase: true, trim: true, maxlength: 160 },
    targetKeyword: { type: String, required: true, trim: true, maxlength: 120 },
    secondaryKeywords: { type: [String], required: true, default: [] },
    metaDescription: { type: String, trim: true, maxlength: 320 },
    contentMarkdown: { type: String, required: true, maxlength: 100000 },
    subjectId: { type: mongoose.Schema.Types.ObjectId, ref: 'MarketingSubject' },
    publishTargets: {
      type: [String],
      enum: SEO_PUBLISH_TARGETS,
      required: true,
      default: ['intellivia_blog'],
    },
    schemaType: {
      type: String,
      enum: SEO_SCHEMA_TYPES,
      required: true,
      default: 'Article',
    },
    jsonLd: { type: mongoose.Schema.Types.Mixed, required: true },
    aiBrief: { type: mongoose.Schema.Types.Mixed },
    isAiGenerated: { type: Boolean, required: true, default: false },
    status: {
      type: String,
      enum: SEO_ARTICLE_STATUSES,
      required: true,
      default: 'DRAFT',
      index: true,
    },
    publishedAt: { type: Date },
    targetResults: { type: [targetResultSchema], required: true, default: [] },
    createdByUserId: { type: String, trim: true, maxlength: 128 },
  },
  {
    timestamps: true,
    collection: 'seo_articles',
  }
);

seoArticleSchema.plugin(tenantPlugin);
seoArticleSchema.index({ workspaceId: 1, slug: 1 }, { unique: true });
seoArticleSchema.index({ workspaceId: 1, status: 1, createdAt: -1 });

export const SeoArticleModel: Model<SeoArticleDoc> =
  (mongoose.models.SeoArticle as Model<SeoArticleDoc> | undefined) ??
  mongoose.model<SeoArticleDoc>('SeoArticle', seoArticleSchema);
