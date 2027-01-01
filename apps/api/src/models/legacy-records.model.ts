import mongoose, { type Model, type SchemaDefinition, type Types } from 'mongoose';
import { tenantPlugin } from '../plugins/tenant-plugin.js';

export const LEGACY_COLLECTION_NAMES = [
  'leads',
  'forms',
  'submissions',
  'templates',
  'blogs',
  'portfolio',
  'events',
  'queue',
  'failed_webhooks',
  'circuit_breakers',
  'integration_checks',
  'notifications',
] as const;

export type LegacyCollectionName = (typeof LEGACY_COLLECTION_NAMES)[number];

export interface LegacyBaseDoc {
  workspaceId: Types.ObjectId;
  organizationId?: Types.ObjectId;
  id: string;
  createdAt: Date;
  updatedAt: Date;
  [key: string]: unknown;
}

function createLegacySchema(
  collectionName: string,
  extraFields: SchemaDefinition = {},
  extraIndexes: Array<Record<string, 1 | -1>> = []
): mongoose.Schema<LegacyBaseDoc> {
  const schema = new mongoose.Schema<LegacyBaseDoc>(
    {
      organizationId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Organization',
        required: false,
        index: true,
        immutable: true,
      },
      id: {
        type: String,
        required: true,
        trim: true,
        maxlength: 160,
      },
      ...extraFields,
    },
    {
      timestamps: true,
      strict: false,
      collection: collectionName,
    }
  );

  schema.plugin(tenantPlugin);
  schema.index({ workspaceId: 1, id: 1 }, { unique: true });

  for (const idx of extraIndexes) {
    schema.index(idx);
  }

  return schema;
}

function getOrCreateLegacyModel(
  modelName: string,
  collectionName: string,
  extraFields: SchemaDefinition = {},
  extraIndexes: Array<Record<string, 1 | -1>> = []
): Model<LegacyBaseDoc> {
  const existing = mongoose.models[modelName] as Model<LegacyBaseDoc> | undefined;
  if (existing) {
    return existing;
  }
  const schema = createLegacySchema(collectionName, extraFields, extraIndexes);
  return mongoose.model<LegacyBaseDoc>(modelName, schema);
}

export const LegacyLeadModel = getOrCreateLegacyModel(
  'LegacyLead',
  'legacy_leads',
  {
    contact: { type: String, trim: true, maxlength: 200 },
    company: { type: String, trim: true, maxlength: 200 },
    brandName: { type: String, trim: true, maxlength: 200 },
    email: { type: String, trim: true, lowercase: true, maxlength: 320 },
    phone: { type: String, trim: true, maxlength: 60 },
    budget: { type: String, trim: true, maxlength: 120 },
    systemInterest: { type: String, trim: true, maxlength: 160 },
    market: { type: String, trim: true, maxlength: 120 },
    value: { type: mongoose.Schema.Types.Mixed },
    source: { type: String, trim: true, maxlength: 120 },
    status: { type: String, trim: true, default: 'lead' },
    responseStatus: { type: String, trim: true, default: 'Awaiting Response' },
    leadScore: { type: Number, min: 0, max: 100 },
    submittedAt: { type: String, trim: true },
    customFields: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  [{ workspaceId: 1, status: 1, createdAt: -1 }]
);

export const LegacyFormModel = getOrCreateLegacyModel(
  'LegacyForm',
  'legacy_forms',
  {
    token: { type: String, trim: true, maxlength: 200 },
    title: { type: String, trim: true, maxlength: 240 },
    name: { type: String, trim: true, maxlength: 240 },
    status: { type: String, trim: true, default: 'active' },
    leadId: { type: String, trim: true, maxlength: 160 },
    fields: { type: mongoose.Schema.Types.Mixed, default: [] },
    settings: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  [{ workspaceId: 1, token: 1 }]
);

export const LegacySubmissionModel = getOrCreateLegacyModel(
  'LegacySubmission',
  'legacy_submissions',
  {
    formId: { type: String, trim: true, maxlength: 160 },
    token: { type: String, trim: true, maxlength: 200 },
    leadId: { type: String, trim: true, maxlength: 160 },
    answers: { type: mongoose.Schema.Types.Mixed, default: {} },
    submittedAt: { type: String, trim: true },
  },
  [{ workspaceId: 1, formId: 1 }]
);

export const LegacyTemplateModel = getOrCreateLegacyModel(
  'LegacyTemplate',
  'legacy_templates',
  {
    name: { type: String, trim: true, maxlength: 200 },
    subject: { type: String, maxlength: 500 },
    body: { type: String, maxlength: 50000 },
    isDefault: { type: Boolean, default: false },
  },
  [{ workspaceId: 1, isDefault: 1 }]
);

export const LegacyBlogModel = getOrCreateLegacyModel(
  'LegacyBlog',
  'legacy_blogs',
  {
    title: { type: String, trim: true, maxlength: 300 },
    slug: { type: String, trim: true, maxlength: 240 },
    status: { type: String, trim: true, default: 'draft' },
    content: { type: String },
  },
  [{ workspaceId: 1, status: 1 }]
);

export const LegacyPortfolioModel = getOrCreateLegacyModel(
  'LegacyPortfolio',
  'legacy_portfolio',
  {
    title: { type: String, trim: true, maxlength: 300 },
    slug: { type: String, trim: true, maxlength: 240 },
    status: { type: String, trim: true, default: 'draft' },
  },
  [{ workspaceId: 1, status: 1 }]
);

export const LegacyEventModel = getOrCreateLegacyModel(
  'LegacyEvent',
  'legacy_events',
  {
    type: { type: String, trim: true, maxlength: 128 },
    entityType: { type: String, trim: true, maxlength: 64 },
    entityId: { type: String, trim: true, maxlength: 160 },
    payload: { type: mongoose.Schema.Types.Mixed, default: {} },
    timestamp: { type: String, trim: true },
  },
  [{ workspaceId: 1, timestamp: -1 }]
);

export const LegacyQueueJobModel = getOrCreateLegacyModel(
  'LegacyQueueJob',
  'legacy_queue',
  {
    type: { type: String, trim: true, maxlength: 128 },
    status: { type: String, trim: true, default: 'pending' },
    attempts: { type: Number, default: 0, min: 0 },
    lastError: { type: mongoose.Schema.Types.Mixed, default: null },
    leadId: { type: String, trim: true, maxlength: 160 },
    payload: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  [{ workspaceId: 1, status: 1, leadId: 1 }]
);

export const LegacyFailedWebhookModel = getOrCreateLegacyModel(
  'LegacyFailedWebhook',
  'legacy_failed_webhooks',
  {
    url: { type: String, trim: true, maxlength: 2048 },
    status: { type: String, trim: true, default: 'failed' },
    error: { type: String, maxlength: 2000 },
  },
  [{ workspaceId: 1, status: 1 }]
);

export const LegacyCircuitBreakerModel = getOrCreateLegacyModel(
  'LegacyCircuitBreaker',
  'legacy_circuit_breakers',
  {
    name: { type: String, trim: true, maxlength: 128 },
    state: { type: String, trim: true, default: 'closed' },
    failureCount: { type: Number, default: 0, min: 0 },
  }
);

export const LegacyIntegrationCheckModel = getOrCreateLegacyModel(
  'LegacyIntegrationCheck',
  'legacy_integration_checks',
  {
    name: { type: String, trim: true, maxlength: 128 },
    status: { type: String, trim: true, default: 'healthy' },
    latencyMs: { type: Number, min: 0 },
  }
);

export const LegacyNotificationModel = getOrCreateLegacyModel(
  'LegacyNotification',
  'legacy_notifications',
  {
    title: { type: String, trim: true, maxlength: 240 },
    message: { type: String, maxlength: 2000 },
    type: { type: String, trim: true, maxlength: 64 },
    read: { type: Boolean, default: false },
    leadId: { type: String, trim: true, maxlength: 160 },
  },
  [{ workspaceId: 1, read: 1, createdAt: -1 }]
);

export const LEGACY_MODELS: Record<LegacyCollectionName, Model<LegacyBaseDoc>> = {
  leads: LegacyLeadModel,
  forms: LegacyFormModel,
  submissions: LegacySubmissionModel,
  templates: LegacyTemplateModel,
  blogs: LegacyBlogModel,
  portfolio: LegacyPortfolioModel,
  events: LegacyEventModel,
  queue: LegacyQueueJobModel,
  failed_webhooks: LegacyFailedWebhookModel,
  circuit_breakers: LegacyCircuitBreakerModel,
  integration_checks: LegacyIntegrationCheckModel,
  notifications: LegacyNotificationModel,
};
