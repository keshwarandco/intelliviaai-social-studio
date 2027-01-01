import { ZodError, z } from 'zod';
import {
  MarketingSubjectInputSchema,
  MarketingSubjectTypeSchema,
  SubjectPricingSchema,
  httpUrlSchema,
  type MarketingSubjectInput,
  type MarketingSubjectType,
  type SupportedCurrency,
} from '@intellivia/shared';
import {
  FORBIDDEN_ATTRIBUTE_KEYS,
  MAX_ATTRIBUTES_ARRAY_ITEMS,
  MAX_ATTRIBUTES_DEPTH,
  MAX_ATTRIBUTES_KEYS,
  MAX_ATTRIBUTE_KEY_LENGTH,
  MarketingSubjectModel,
  SUBJECT_STATUSES,
  type MarketingSubjectDoc,
  type SubjectBillingPeriod,
  type SubjectStatus,
} from '../../models/marketing-subject.model.js';
import { isValidObjectIdValue } from '../../plugins/tenant-plugin.js';
import { CatalogError } from './brand-kit.service.js';

export interface SubjectPricing {
  amount: number;
  currency: SupportedCurrency;
  billingPeriod: SubjectBillingPeriod;
  discountLabel?: string;
}

export interface ValidatedMarketingSubject {
  subjectType: MarketingSubjectType;
  title: string;
  subtitle?: string;
  description?: string;
  category?: string;
  pricing?: SubjectPricing;
  landingUrl?: string;
  bookingUrl?: string;
  mediaAssets: string[];
  attributes: Record<string, unknown>;
  complianceFacts: string[];
  status: SubjectStatus;
}

export interface StoredMarketingSubject extends ValidatedMarketingSubject {
  id: string;
  workspaceId: string;
  createdByUserId?: string;
  updatedByUserId?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface PublicMarketingSubject extends ValidatedMarketingSubject {
  id: string;
  workspaceId: string;
  createdAt: string;
  updatedAt: string;
}

export interface CatalogPayload extends ValidatedMarketingSubject {
  id?: string;
  workspaceId?: string;
  currency?: SupportedCurrency;
}

export interface ListSubjectsFilter {
  subjectType?: MarketingSubjectType;
  status?: SubjectStatus;
  category?: string;
  search?: string;
}

export const ListSubjectsQuerySchema = z.object({
  subjectType: MarketingSubjectTypeSchema.optional(),
  status: z.enum(SUBJECT_STATUSES).optional(),
  category: z.string().trim().min(1).max(120).optional(),
  search: z.string().trim().min(1).max(160).optional(),
});

export const UpdateMarketingSubjectSchema = z.object({
  subjectType: MarketingSubjectTypeSchema.optional(),
  title: z.string().trim().min(1).max(200).optional(),
  subtitle: z.string().trim().max(300).optional(),
  description: z.string().trim().max(4000).optional(),
  category: z.string().trim().max(120).optional(),
  pricing: SubjectPricingSchema.optional(),
  landingUrl: httpUrlSchema.optional(),
  bookingUrl: httpUrlSchema.optional(),
  mediaAssets: z.array(httpUrlSchema).max(50).optional(),
  attributes: z.record(z.unknown()).optional(),
  complianceFacts: z.array(z.string().trim().min(1)).optional(),
  status: z.enum(SUBJECT_STATUSES).optional(),
});

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function addIssue(issues: z.ZodIssue[], path: (string | number)[], message: string): void {
  issues.push({ code: z.ZodIssueCode.custom, path, message });
}

function sanitizeAttributeValue(
  value: unknown,
  path: (string | number)[],
  depth: number,
  issues: z.ZodIssue[]
): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      addIssue(issues, path, 'Attribute numbers must be finite');
      return undefined;
    }
    return value;
  }
  if (Array.isArray(value)) {
    if (depth >= MAX_ATTRIBUTES_DEPTH) {
      addIssue(issues, path, `Attributes nesting cannot exceed depth ${MAX_ATTRIBUTES_DEPTH}`);
      return undefined;
    }
    if (value.length > MAX_ATTRIBUTES_ARRAY_ITEMS) {
      addIssue(issues, path, `Attributes array cannot exceed ${MAX_ATTRIBUTES_ARRAY_ITEMS} items`);
      return undefined;
    }
    return value.map((item, idx) => sanitizeAttributeValue(item, [...path, idx], depth + 1, issues));
  }
  if (isPlainObject(value)) {
    if (depth >= MAX_ATTRIBUTES_DEPTH) {
      addIssue(issues, path, `Attributes nesting cannot exceed depth ${MAX_ATTRIBUTES_DEPTH}`);
      return undefined;
    }
    const keys = Object.getOwnPropertyNames(value);
    if (keys.length > MAX_ATTRIBUTES_KEYS) {
      addIssue(issues, path, `Attributes object cannot exceed ${MAX_ATTRIBUTES_KEYS} keys`);
      return undefined;
    }
    const clean: Record<string, unknown> = {};
    for (const key of keys) {
      if (FORBIDDEN_ATTRIBUTE_KEYS.has(key)) {
        addIssue(issues, [...path, key], `Forbidden attribute key: ${key}`);
        continue;
      }
      if (key.trim().length === 0 || key.length > MAX_ATTRIBUTE_KEY_LENGTH) {
        addIssue(
          issues,
          [...path, key],
          `Attribute key must be between 1 and ${MAX_ATTRIBUTE_KEY_LENGTH} characters`
        );
        continue;
      }
      const val = value[key];
      if (val !== undefined) {
        clean[key] = sanitizeAttributeValue(val, [...path, key], depth + 1, issues);
      }
    }
    return clean;
  }
  addIssue(issues, path, 'Attribute value must be JSON-compatible primitive, array, or plain object');
  return undefined;
}

function validateTypedAttributes(
  subjectType: MarketingSubjectType,
  attributes: Record<string, unknown>,
  issues: z.ZodIssue[]
): void {
  if (subjectType === 'product') {
    if (attributes.sku !== undefined && (typeof attributes.sku !== 'string' || attributes.sku.trim().length === 0)) {
      addIssue(issues, ['attributes', 'sku'], 'Product sku must be a non-empty string');
    }
    if (attributes.stock !== undefined && (typeof attributes.stock !== 'number' || !Number.isInteger(attributes.stock) || attributes.stock < 0)) {
      addIssue(issues, ['attributes', 'stock'], 'Product stock must be a non-negative integer');
    }
  } else if (subjectType === 'saas_plan') {
    if (attributes.seats !== undefined && (typeof attributes.seats !== 'number' || attributes.seats <= 0)) {
      addIssue(issues, ['attributes', 'seats'], 'SaaS plan seats must be a positive number');
    }
    if (attributes.trialDays !== undefined && (typeof attributes.trialDays !== 'number' || !Number.isInteger(attributes.trialDays) || attributes.trialDays < 0)) {
      addIssue(issues, ['attributes', 'trialDays'], 'SaaS plan trialDays must be a non-negative integer');
    }
  } else if (subjectType === 'property') {
    for (const field of ['areaSqFt', 'carpetAreaSqFt'] as const) {
      const val = attributes[field];
      if (val !== undefined && (typeof val !== 'number' || val <= 0)) {
        addIssue(issues, ['attributes', field], `Property ${field} must be a positive number`);
      }
    }
  } else if (subjectType === 'course_event') {
    if (attributes.capacity !== undefined && (typeof attributes.capacity !== 'number' || !Number.isInteger(attributes.capacity) || attributes.capacity <= 0)) {
      addIssue(issues, ['attributes', 'capacity'], 'Course/event capacity must be a positive integer');
    }
  }
}

/**
 * Validates and normalizes a polymorphic MarketingSubject input against shared schemas,
 * http(s) URL constraints, prototype-safe attributes, and subjectType rules.
 */
export function validateSubjectByType(input: unknown): ValidatedMarketingSubject {
  const parsed: MarketingSubjectInput = MarketingSubjectInputSchema.parse(input);
  const rawAttributes =
    typeof input === 'object' && input !== null && 'attributes' in input
      ? (input as { attributes?: unknown }).attributes
      : parsed.attributes;

  const issues: z.ZodIssue[] = [];
  if (rawAttributes !== undefined && !isPlainObject(rawAttributes)) {
    addIssue(issues, ['attributes'], 'attributes must be a plain object');
  }

  const sanitizedAttributes = isPlainObject(rawAttributes)
    ? (sanitizeAttributeValue(rawAttributes, ['attributes'], 0, issues) as Record<string, unknown>)
    : {};

  if (issues.length === 0) {
    validateTypedAttributes(parsed.subjectType, sanitizedAttributes, issues);
  }
  if (issues.length > 0) {
    throw new ZodError(issues);
  }

  return {
    subjectType: parsed.subjectType,
    title: parsed.title,
    ...(parsed.subtitle !== undefined ? { subtitle: parsed.subtitle } : {}),
    ...(parsed.description !== undefined ? { description: parsed.description } : {}),
    ...(parsed.category !== undefined ? { category: parsed.category } : {}),
    ...(parsed.pricing !== undefined ? { pricing: { ...parsed.pricing } } : {}),
    ...(parsed.landingUrl !== undefined ? { landingUrl: parsed.landingUrl } : {}),
    ...(parsed.bookingUrl !== undefined ? { bookingUrl: parsed.bookingUrl } : {}),
    mediaAssets: [...parsed.mediaAssets],
    attributes: sanitizedAttributes,
    complianceFacts: [...parsed.complianceFacts],
    status: parsed.status,
  };
}

/**
 * Normalizes a validated or stored MarketingSubject into a catalog payload
 * for Studio, AI generation, and API consumers.
 */
export function buildCatalogPayload(
  subject: ValidatedMarketingSubject | StoredMarketingSubject | PublicMarketingSubject
): CatalogPayload {
  const issues: z.ZodIssue[] = [];
  const safeAttributes = isPlainObject(subject.attributes)
    ? (sanitizeAttributeValue(subject.attributes, ['attributes'], 0, issues) as Record<string, unknown>)
    : {};

  return {
    ...('id' in subject ? { id: subject.id } : {}),
    ...('workspaceId' in subject ? { workspaceId: subject.workspaceId } : {}),
    subjectType: subject.subjectType,
    title: subject.title,
    ...(subject.subtitle !== undefined ? { subtitle: subject.subtitle } : {}),
    ...(subject.description !== undefined ? { description: subject.description } : {}),
    ...(subject.category !== undefined ? { category: subject.category } : {}),
    ...(subject.pricing !== undefined
      ? { pricing: { ...subject.pricing }, currency: subject.pricing.currency }
      : {}),
    ...(subject.landingUrl !== undefined ? { landingUrl: subject.landingUrl } : {}),
    ...(subject.bookingUrl !== undefined ? { bookingUrl: subject.bookingUrl } : {}),
    mediaAssets: [...subject.mediaAssets],
    attributes: safeAttributes,
    complianceFacts: [...subject.complianceFacts],
    status: subject.status,
  };
}

export interface CreateSubjectStoreData extends ValidatedMarketingSubject {
  workspaceId: string;
  createdByUserId?: string;
  updatedByUserId?: string;
}

export interface SubjectStore {
  listByWorkspace(workspaceId: string, filter?: ListSubjectsFilter): Promise<StoredMarketingSubject[]>;
  findById(workspaceId: string, subjectId: string): Promise<StoredMarketingSubject | null>;
  create(data: CreateSubjectStoreData): Promise<StoredMarketingSubject>;
  updateById(
    workspaceId: string,
    subjectId: string,
    data: ValidatedMarketingSubject & { updatedByUserId?: string }
  ): Promise<StoredMarketingSubject | null>;
  deleteById(workspaceId: string, subjectId: string): Promise<boolean>;
}

type MappableSubjectDoc = MarketingSubjectDoc & { _id: { toHexString(): string } };

function mapMongoSubject(doc: MappableSubjectDoc): StoredMarketingSubject {
  return {
    id: doc._id.toHexString(),
    workspaceId: doc.workspaceId.toHexString(),
    subjectType: doc.subjectType,
    title: doc.title,
    subtitle: doc.subtitle,
    description: doc.description,
    category: doc.category,
    pricing: doc.pricing ? { ...doc.pricing } : undefined,
    landingUrl: doc.landingUrl,
    bookingUrl: doc.bookingUrl,
    mediaAssets: [...(doc.mediaAssets ?? [])],
    attributes: isPlainObject(doc.attributes) ? { ...doc.attributes } : {},
    complianceFacts: [...(doc.complianceFacts ?? [])],
    status: doc.status,
    createdByUserId: doc.createdByUserId?.toHexString(),
    updatedByUserId: doc.updatedByUserId?.toHexString(),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function createMongoSubjectStore(): SubjectStore {
  return {
    async listByWorkspace(workspaceId, filter) {
      if (!isValidObjectIdValue(workspaceId)) return [];
      const query: Record<string, unknown> = { workspaceId };
      if (filter?.subjectType) query.subjectType = filter.subjectType;
      if (filter?.status) query.status = filter.status;
      if (filter?.category) query.category = filter.category;
      if (filter?.search) {
        const regex = new RegExp(escapeRegExp(filter.search), 'i');
        query.$or = [{ title: regex }, { subtitle: regex }, { description: regex }];
      }
      const docs = await MarketingSubjectModel.find(query).sort({ updatedAt: -1 }).lean();
      return docs.map((doc) => mapMongoSubject(doc));
    },

    async findById(workspaceId, subjectId) {
      if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(subjectId)) return null;
      const doc = await MarketingSubjectModel.findOne({ workspaceId, _id: subjectId }).lean();
      return doc ? mapMongoSubject(doc) : null;
    },

    async create(data) {
      if (!isValidObjectIdValue(data.workspaceId)) {
        throw new CatalogError(400, 'Invalid workspaceId');
      }
      const created = await MarketingSubjectModel.create({ ...data });
      return mapMongoSubject(created.toObject() as MappableSubjectDoc);
    },

    async updateById(workspaceId, subjectId, data) {
      if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(subjectId)) return null;
      const updated = await MarketingSubjectModel.findOneAndUpdate(
        { workspaceId, _id: subjectId },
        { $set: { ...data } },
        { new: true, runValidators: true }
      ).lean();
      return updated ? mapMongoSubject(updated) : null;
    },

    async deleteById(workspaceId, subjectId) {
      if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(subjectId)) return false;
      const res = await MarketingSubjectModel.deleteOne({ workspaceId, _id: subjectId });
      return res.deletedCount === 1;
    },
  };
}

export function toPublicSubject(record: StoredMarketingSubject): PublicMarketingSubject {
  const { createdByUserId: _c, updatedByUserId: _u, createdAt, updatedAt, ...rest } = record;
  void _c;
  void _u;
  return {
    ...rest,
    ...(record.pricing ? { pricing: { ...record.pricing } } : {}),
    mediaAssets: [...record.mediaAssets],
    attributes: { ...record.attributes },
    complianceFacts: [...record.complianceFacts],
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
  };
}

export class SubjectService {
  private readonly store: SubjectStore;

  constructor(options: { store?: SubjectStore } = {}) {
    this.store = options.store ?? createMongoSubjectStore();
  }

  async listSubjects(workspaceId: string, filter?: ListSubjectsFilter): Promise<PublicMarketingSubject[]> {
    const records = await this.store.listByWorkspace(workspaceId, filter);
    return records.map(toPublicSubject);
  }

  async getSubject(workspaceId: string, subjectId: string): Promise<PublicMarketingSubject> {
    const record = await this.store.findById(workspaceId, subjectId);
    if (!record) throw new CatalogError(404, 'Subject not found');
    return toPublicSubject(record);
  }

  async createSubject(workspaceId: string, input: unknown, actorUserId?: string): Promise<PublicMarketingSubject> {
    const validated = validateSubjectByType(input);
    const created = await this.store.create({
      ...validated,
      workspaceId,
      createdByUserId: actorUserId,
      updatedByUserId: actorUserId,
    });
    return toPublicSubject(created);
  }

  async updateSubject(
    workspaceId: string,
    subjectId: string,
    input: unknown,
    actorUserId?: string
  ): Promise<PublicMarketingSubject> {
    const existing = await this.store.findById(workspaceId, subjectId);
    if (!existing) throw new CatalogError(404, 'Subject not found');

    const patch = UpdateMarketingSubjectSchema.parse(input);
    const rawPatchAttributes =
      typeof input === 'object' && input !== null && 'attributes' in input
        ? (input as { attributes?: unknown }).attributes
        : undefined;

    const validated = validateSubjectByType({
      subjectType: patch.subjectType ?? existing.subjectType,
      title: patch.title ?? existing.title,
      subtitle: patch.subtitle !== undefined ? patch.subtitle : existing.subtitle,
      description: patch.description !== undefined ? patch.description : existing.description,
      category: patch.category !== undefined ? patch.category : existing.category,
      pricing: patch.pricing !== undefined ? patch.pricing : existing.pricing,
      landingUrl: patch.landingUrl !== undefined ? patch.landingUrl : existing.landingUrl,
      bookingUrl: patch.bookingUrl !== undefined ? patch.bookingUrl : existing.bookingUrl,
      mediaAssets: patch.mediaAssets !== undefined ? patch.mediaAssets : existing.mediaAssets,
      attributes: rawPatchAttributes !== undefined ? rawPatchAttributes : existing.attributes,
      complianceFacts: patch.complianceFacts !== undefined ? patch.complianceFacts : existing.complianceFacts,
      status: patch.status ?? existing.status,
    });

    const updated = await this.store.updateById(workspaceId, subjectId, {
      ...validated,
      updatedByUserId: actorUserId,
    });
    if (!updated) throw new CatalogError(404, 'Subject not found');
    return toPublicSubject(updated);
  }

  async deleteSubject(workspaceId: string, subjectId: string): Promise<{ ok: true; id: string }> {
    const deleted = await this.store.deleteById(workspaceId, subjectId);
    if (!deleted) throw new CatalogError(404, 'Subject not found');
    return { ok: true, id: subjectId };
  }
}
