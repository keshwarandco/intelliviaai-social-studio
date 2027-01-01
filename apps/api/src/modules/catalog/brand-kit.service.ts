import { z } from 'zod';
import {
  BrandKitInputSchema,
  INDUSTRY_PACKS,
  IndustryPackIdSchema,
  TargetCountrySchema,
  getIndustryPack,
  getRegulationProfile,
  type AspectRatio,
  type BrandTone,
  type IndustryPackDefinition,
  type IndustryPackId,
  type SupportedCurrency,
  type TargetCountry,
} from '@intellivia/shared';
import { BrandKitModel, type BrandKitDoc } from '../../models/brand-kit.model.js';
import { WorkspaceModel } from '../../models/workspace.model.js';
import { isValidObjectIdValue } from '../../plugins/tenant-plugin.js';

export class CatalogError extends Error {
  public readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'CatalogError';
    this.statusCode = statusCode;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export const UpsertBrandKitSchema = BrandKitInputSchema.extend({
  contentPillars: z.array(z.string().trim().min(1).max(160)).max(50).optional(),
  suggestedSequences: z.array(z.string().trim().min(1).max(160)).max(50).optional(),
  aiSystemPromptTemplate: z.string().trim().max(4000).optional(),
  posterArchetypes: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
  funnelTemplates: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
});
export type UpsertBrandKitInput = z.input<typeof UpsertBrandKitSchema>;

export const ApplyIndustryPackSchema = z
  .object({
    packId: IndustryPackIdSchema.optional(),
    industryPackId: IndustryPackIdSchema.optional(),
    brandName: z.string().trim().min(1).max(160).optional(),
    country: TargetCountrySchema.optional(),
    overwrite: z.boolean().default(false),
  })
  .superRefine((data, ctx) => {
    if (!data.packId && !data.industryPackId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['packId'],
        message: 'packId is required',
      });
    }
  });
export type ApplyIndustryPackInput = z.input<typeof ApplyIndustryPackSchema>;

export interface StoredBrandKit {
  id: string;
  workspaceId: string;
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
  updatedByUserId?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface PublicBrandKit
  extends Omit<StoredBrandKit, 'updatedByUserId' | 'createdAt' | 'updatedAt'> {
  createdAt: string;
  updatedAt: string;
}

export type UpsertBrandKitStoreData = Omit<
  StoredBrandKit,
  'id' | 'workspaceId' | 'createdAt' | 'updatedAt'
>;

export interface BrandKitStore {
  findByWorkspaceId(workspaceId: string): Promise<StoredBrandKit | null>;
  upsertByWorkspaceId(workspaceId: string, data: UpsertBrandKitStoreData): Promise<StoredBrandKit>;
}

export interface WorkspaceDefaults {
  name?: string;
  country?: TargetCountry;
  currency?: SupportedCurrency;
  locale?: string;
}

export type WorkspaceDefaultsLoader = (workspaceId: string) => Promise<WorkspaceDefaults | null>;

export interface BrandKitServiceOptions {
  store?: BrandKitStore;
  getWorkspaceDefaults?: WorkspaceDefaultsLoader;
}

type MappableBrandKitDoc = BrandKitDoc & { _id: { toHexString(): string } };

function mapMongoBrandKit(doc: MappableBrandKitDoc): StoredBrandKit {
  return {
    id: doc._id.toHexString(),
    workspaceId: doc.workspaceId.toHexString(),
    brandName: doc.brandName,
    primaryColor: doc.primaryColor,
    secondaryColor: doc.secondaryColor,
    accentColor: doc.accentColor,
    lightLogoUrl: doc.lightLogoUrl,
    darkLogoUrl: doc.darkLogoUrl,
    headingFont: doc.headingFont,
    bodyFont: doc.bodyFont,
    watermarkEnabled: doc.watermarkEnabled,
    defaultAspectRatios: [...doc.defaultAspectRatios],
    tone: doc.tone,
    targetAudiences: [...(doc.targetAudiences ?? [])],
    valuePropositions: [...(doc.valuePropositions ?? [])],
    proofPoints: [...(doc.proofPoints ?? [])],
    ctaStyles: [...(doc.ctaStyles ?? [])],
    prohibitedClaims: [...(doc.prohibitedClaims ?? [])],
    mandatoryDisclaimers: [...(doc.mandatoryDisclaimers ?? [])],
    aiDisclosureEnabled: doc.aiDisclosureEnabled,
    primaryLanguage: doc.primaryLanguage,
    spellingVariant: doc.spellingVariant,
    currency: doc.currency,
    industryPackId: doc.industryPackId,
    contentPillars: [...(doc.contentPillars ?? [])],
    suggestedSequences: [...(doc.suggestedSequences ?? [])],
    aiSystemPromptTemplate: doc.aiSystemPromptTemplate,
    posterArchetypes: [...(doc.posterArchetypes ?? [])],
    funnelTemplates: [...(doc.funnelTemplates ?? [])],
    updatedByUserId: doc.updatedByUserId?.toHexString(),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function createMongoBrandKitStore(): BrandKitStore {
  return {
    async findByWorkspaceId(workspaceId) {
      if (!isValidObjectIdValue(workspaceId)) {
        return null;
      }
      const doc = await BrandKitModel.findOne({ workspaceId }).lean();
      return doc ? mapMongoBrandKit(doc) : null;
    },

    async upsertByWorkspaceId(workspaceId, data) {
      if (!isValidObjectIdValue(workspaceId)) {
        throw new CatalogError(400, 'Invalid workspaceId');
      }
      const updated = await BrandKitModel.findOneAndUpdate(
        { workspaceId },
        {
          $set: { ...data },
          $setOnInsert: { workspaceId },
        },
        { new: true, upsert: true, runValidators: true }
      ).lean();

      if (!updated) {
        throw new CatalogError(500, 'Failed to persist brand kit');
      }
      return mapMongoBrandKit(updated);
    },
  };
}

async function defaultMongoWorkspaceDefaults(workspaceId: string): Promise<WorkspaceDefaults | null> {
  if (!isValidObjectIdValue(workspaceId)) {
    return null;
  }
  const ws = await WorkspaceModel.findById(workspaceId).lean();
  if (!ws) return null;
  return {
    name: ws.name,
    country: ws.country,
    currency: ws.currency,
    locale: ws.locale,
  };
}

function mergeUniqueStrings(existing: string[], additions: string[]): string[] {
  const seen = new Set(existing);
  const merged = [...existing];
  for (const item of additions) {
    if (!seen.has(item)) {
      seen.add(item);
      merged.push(item);
    }
  }
  return merged;
}

export function toPublicBrandKit(record: StoredBrandKit): PublicBrandKit {
  const { updatedByUserId: _omit, createdAt, updatedAt, ...rest } = record;
  void _omit;
  return {
    ...rest,
    defaultAspectRatios: [...record.defaultAspectRatios],
    targetAudiences: [...record.targetAudiences],
    valuePropositions: [...record.valuePropositions],
    proofPoints: [...record.proofPoints],
    ctaStyles: [...record.ctaStyles],
    prohibitedClaims: [...record.prohibitedClaims],
    mandatoryDisclaimers: [...record.mandatoryDisclaimers],
    contentPillars: [...record.contentPillars],
    suggestedSequences: [...record.suggestedSequences],
    posterArchetypes: [...record.posterArchetypes],
    funnelTemplates: [...record.funnelTemplates],
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
  };
}

export class BrandKitService {
  private readonly store: BrandKitStore;
  private readonly getWorkspaceDefaults: WorkspaceDefaultsLoader;

  constructor(options: BrandKitServiceOptions = {}) {
    this.store = options.store ?? createMongoBrandKitStore();
    this.getWorkspaceDefaults = options.getWorkspaceDefaults ?? defaultMongoWorkspaceDefaults;
  }

  listIndustryPacks(): IndustryPackDefinition[] {
    return Object.values(INDUSTRY_PACKS);
  }

  async getBrandKit(workspaceId: string): Promise<PublicBrandKit | null> {
    const found = await this.store.findByWorkspaceId(workspaceId);
    return found ? toPublicBrandKit(found) : null;
  }

  async upsertBrandKit(
    workspaceId: string,
    input: UpsertBrandKitInput,
    actorUserId?: string
  ): Promise<PublicBrandKit> {
    const parsed = UpsertBrandKitSchema.parse(input);
    const existing = await this.store.findByWorkspaceId(workspaceId);

    const stored = await this.store.upsertByWorkspaceId(workspaceId, {
      brandName: parsed.brandName,
      primaryColor: parsed.primaryColor,
      secondaryColor: parsed.secondaryColor,
      accentColor: parsed.accentColor,
      lightLogoUrl: parsed.lightLogoUrl,
      darkLogoUrl: parsed.darkLogoUrl,
      headingFont: parsed.headingFont,
      bodyFont: parsed.bodyFont,
      watermarkEnabled: parsed.watermarkEnabled,
      defaultAspectRatios: parsed.defaultAspectRatios,
      tone: parsed.tone,
      targetAudiences: parsed.targetAudiences,
      valuePropositions: parsed.valuePropositions,
      proofPoints: parsed.proofPoints,
      ctaStyles: parsed.ctaStyles,
      prohibitedClaims: parsed.prohibitedClaims,
      mandatoryDisclaimers: parsed.mandatoryDisclaimers,
      aiDisclosureEnabled: parsed.aiDisclosureEnabled,
      primaryLanguage: parsed.primaryLanguage,
      spellingVariant: parsed.spellingVariant,
      currency: parsed.currency,
      industryPackId: parsed.industryPackId ?? existing?.industryPackId,
      contentPillars: parsed.contentPillars ?? existing?.contentPillars ?? [],
      suggestedSequences: parsed.suggestedSequences ?? existing?.suggestedSequences ?? [],
      aiSystemPromptTemplate: parsed.aiSystemPromptTemplate ?? existing?.aiSystemPromptTemplate,
      posterArchetypes: parsed.posterArchetypes ?? existing?.posterArchetypes ?? [],
      funnelTemplates: parsed.funnelTemplates ?? existing?.funnelTemplates ?? [],
      updatedByUserId: actorUserId,
    });

    return toPublicBrandKit(stored);
  }

  async applyIndustryPack(
    workspaceId: string,
    input: ApplyIndustryPackInput,
    actorUserId?: string
  ): Promise<{ brandKit: PublicBrandKit; pack: IndustryPackDefinition }> {
    const parsed = ApplyIndustryPackSchema.parse(input);
    const resolvedPackId = (parsed.packId ?? parsed.industryPackId)!;
    const pack = getIndustryPack(resolvedPackId);
    const [existing, wsDefaults] = await Promise.all([
      this.store.findByWorkspaceId(workspaceId),
      this.getWorkspaceDefaults(workspaceId),
    ]);

    const country = parsed.country ?? wsDefaults?.country;
    const regulation = country ? getRegulationProfile(country) : undefined;
    const defaultLanguage = wsDefaults?.locale ?? regulation?.defaultLocale ?? 'en-GB';
    const defaultSpelling: 'en-GB' | 'en-US' =
      defaultLanguage === 'en-US' || country === 'US' ? 'en-US' : 'en-GB';

    const disclaimersToAdd = pack.defaultDisclaimer ? [pack.defaultDisclaimer] : [];
    const baseDisclaimers = parsed.overwrite ? [] : existing?.mandatoryDisclaimers ?? [];
    const baseProhibitedClaims = parsed.overwrite ? [] : existing?.prohibitedClaims ?? [];

    const seedDefaults = BrandKitInputSchema.parse({
      brandName: parsed.brandName ?? existing?.brandName ?? wsDefaults?.name ?? pack.name,
      primaryColor: existing?.primaryColor ?? '#0F172A',
      secondaryColor: existing?.secondaryColor,
      accentColor: existing?.accentColor,
      lightLogoUrl: existing?.lightLogoUrl,
      darkLogoUrl: existing?.darkLogoUrl,
      headingFont: existing?.headingFont,
      bodyFont: existing?.bodyFont,
      watermarkEnabled: existing?.watermarkEnabled ?? false,
      defaultAspectRatios: existing?.defaultAspectRatios ?? ['1:1', '4:5'],
      tone: pack.defaultTone,
      targetAudiences: existing?.targetAudiences ?? [],
      valuePropositions: existing?.valuePropositions ?? [],
      proofPoints: existing?.proofPoints ?? [],
      ctaStyles: existing?.ctaStyles ?? [],
      prohibitedClaims: mergeUniqueStrings(baseProhibitedClaims, pack.defaultProhibitedClaims),
      mandatoryDisclaimers: mergeUniqueStrings(baseDisclaimers, disclaimersToAdd),
      aiDisclosureEnabled:
        existing?.aiDisclosureEnabled ?? regulation?.requiresAiDisclosure ?? false,
      primaryLanguage: existing?.primaryLanguage ?? defaultLanguage,
      spellingVariant: existing?.spellingVariant ?? defaultSpelling,
      currency: existing?.currency ?? wsDefaults?.currency ?? regulation?.currency ?? 'GBP',
      industryPackId: pack.id,
    });

    const stored = await this.store.upsertByWorkspaceId(workspaceId, {
      ...seedDefaults,
      contentPillars: [...pack.contentPillars],
      suggestedSequences: [...pack.suggestedSequences],
      aiSystemPromptTemplate: pack.aiSystemPromptTemplate,
      posterArchetypes: [...pack.posterArchetypes],
      funnelTemplates: [...pack.funnelTemplates],
      updatedByUserId: actorUserId,
    });

    return {
      brandKit: toPublicBrandKit(stored),
      pack,
    };
  }
}
