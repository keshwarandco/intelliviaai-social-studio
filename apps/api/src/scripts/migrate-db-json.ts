import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import {
  LEGACY_COLLECTION_NAMES,
  type LegacyCollectionName,
} from '../models/legacy-records.model.js';
import { WorkspaceModel } from '../models/workspace.model.js';
import { sanitizePlainObject } from '../modules/legacy-bridge/legacy.schemas.js';
import {
  createMongoLegacyStore,
  type LegacyRecord,
  type LegacyStore,
} from '../modules/legacy-bridge/legacy.store.js';

export interface MigrateLegacyDbJsonParams {
  snapshot: Record<string, unknown>;
  organizationId: string;
  workspaceId: string;
  store: LegacyStore;
}

export interface MigrateLegacyDbJsonResult {
  migratedCounts: Record<string, number>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function deterministicFallbackId(collection: LegacyCollectionName, payload: Record<string, unknown>): string {
  const hash = createHash('sha256')
    .update(`${collection}:${JSON.stringify(payload)}`)
    .digest('hex')
    .slice(0, 16);
  return `${collection}-${hash}`;
}

function normalizeCollectionEntries(
  collection: LegacyCollectionName,
  rawValue: unknown
): LegacyRecord[] {
  const deduped = new Map<string, LegacyRecord>();

  if (Array.isArray(rawValue)) {
    for (const item of rawValue) {
      if (!isPlainObject(item)) continue;
      const clean = sanitizePlainObject(item);
      const rawId = clean.id;
      const id =
        typeof rawId === 'string' && rawId.trim().length > 0
          ? rawId.trim()
          : deterministicFallbackId(collection, clean);
      deduped.set(id, { ...clean, id });
    }
    return Array.from(deduped.values());
  }

  if (isPlainObject(rawValue)) {
    for (const [mapKey, mapVal] of Object.entries(rawValue)) {
      if (mapKey === '__proto__' || mapKey === 'constructor' || mapKey === 'prototype') {
        continue;
      }
      const base = isPlainObject(mapVal) ? sanitizePlainObject(mapVal) : { value: mapVal };
      const rawId = base.id;
      const id = typeof rawId === 'string' && rawId.trim().length > 0 ? rawId.trim() : mapKey;
      deduped.set(id, { ...base, id });
    }
    return Array.from(deduped.values());
  }

  return [];
}

/**
 * Idempotently migrates all 12 legacy db.json collections into the target workspace.
 * Supports both arrays and key-mapped objects (e.g. circuit_breakers, integration_checks).
 */
export async function migrateLegacyDbJson(
  params: MigrateLegacyDbJsonParams
): Promise<MigrateLegacyDbJsonResult> {
  const migratedCounts: Record<string, number> = {};

  for (const collection of LEGACY_COLLECTION_NAMES) {
    const rawCollection = params.snapshot[collection];
    const records = normalizeCollectionEntries(collection, rawCollection);
    if (records.length === 0) {
      migratedCounts[collection] = 0;
      continue;
    }

    const { insertedCount } = await params.store.upsertMany(
      params.workspaceId,
      collection,
      records,
      params.organizationId
    );
    migratedCounts[collection] = insertedCount;
  }

  return { migratedCounts };
}

function parseCliArg(argv: string[], flag: string): string | undefined {
  const idx = argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < argv.length) {
    return argv[idx + 1];
  }
  return undefined;
}

export async function runCli(argv: string[] = process.argv.slice(2)): Promise<MigrateLegacyDbJsonResult> {
  const filePath = parseCliArg(argv, '--file') ?? process.env.DB_JSON_PATH;
  if (!filePath) {
    throw new Error('Missing --file <path/to/db.json> argument or DB_JSON_PATH env var');
  }

  const mongoUri = process.env.MONGODB_URI;
  if (!mongoUri || !/^mongodb(\+srv)?:\/\//.test(mongoUri)) {
    throw new Error('Valid MONGODB_URI environment variable is required');
  }

  const workspaceSlug = parseCliArg(argv, '--workspace') ?? 'intellivia-hq';
  const rawContent = await readFile(filePath, 'utf8');
  const snapshot = JSON.parse(rawContent) as Record<string, unknown>;

  await mongoose.connect(mongoUri);
  try {
    const workspace = await WorkspaceModel.findOne({ slug: workspaceSlug }).lean();
    if (!workspace) {
      throw new Error(`Workspace with slug "${workspaceSlug}" not found`);
    }

    const result = await migrateLegacyDbJson({
      snapshot,
      organizationId: workspace.organizationId.toHexString(),
      workspaceId: workspace._id.toHexString(),
      store: createMongoLegacyStore(),
    });

    console.info(JSON.stringify({ workspaceSlug, ...result }));
    return result;
  } finally {
    await mongoose.disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli().catch((err) => {
    console.error('Migration failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}
