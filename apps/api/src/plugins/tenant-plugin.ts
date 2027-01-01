import { AsyncLocalStorage } from 'node:async_hooks';
import mongoose, { type Aggregate, type Model, type PipelineStage, type Query, type Schema } from 'mongoose';

const OBJECT_ID_HEX_REGEX = /^[0-9a-fA-F]{24}$/;

interface SystemTenantBypassContext {
  reason: string;
}

const systemTenantBypassStorage = new AsyncLocalStorage<SystemTenantBypassContext>();

const SCOPED_QUERY_OPERATIONS = [
  'find',
  'findOne',
  'countDocuments',
  'updateOne',
  'updateMany',
  'deleteOne',
  'deleteMany',
  'findOneAndUpdate',
  'findOneAndDelete',
  'findOneAndReplace',
  'replaceOne',
  'distinct',
] as const;

const FORBIDDEN_CROSS_COLLECTION_STAGES = new Set(['$lookup', '$unionWith', '$graphLookup']);

export class MissingTenantScopeError extends Error {
  public readonly code = 'MISSING_TENANT_SCOPE';
  public readonly modelName: string;
  public readonly operation: string;

  constructor(modelName: string, operation: string, detail?: string) {
    const suffix = detail ? `: ${detail}` : '';
    super(`Refusing unscoped tenant query on ${modelName}.${operation} without valid workspaceId${suffix}`);
    this.name = 'MissingTenantScopeError';
    this.modelName = modelName;
    this.operation = operation;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Runs an async system operation (cron jobs, migrations, cross-workspace user lookup)
 * with explicit tenant-plugin bypass scoped strictly to the AsyncLocalStorage context.
 */
export async function runWithSystemTenantBypass<T>(reason: string, fn: () => Promise<T>): Promise<T> {
  const normalizedReason = typeof reason === 'string' ? reason.trim() : '';
  if (normalizedReason.length === 0) {
    throw new Error('runWithSystemTenantBypass requires a non-empty audit reason');
  }
  return systemTenantBypassStorage.run({ reason: normalizedReason }, fn);
}

export function isSystemTenantBypassActive(): boolean {
  return systemTenantBypassStorage.getStore() !== undefined;
}

export function getSystemTenantBypassReason(): string | undefined {
  return systemTenantBypassStorage.getStore()?.reason;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isValidObjectIdValue(value: unknown): boolean {
  if (value instanceof mongoose.Types.ObjectId) {
    return true;
  }
  if (typeof value === 'string') {
    return OBJECT_ID_HEX_REGEX.test(value);
  }
  if (typeof value === 'object' && value !== null) {
    const maybeBson = value as { _bsontype?: unknown; toHexString?: unknown };
    if (maybeBson._bsontype === 'ObjectId') {
      if (typeof maybeBson.toHexString === 'function') {
        const hex = maybeBson.toHexString();
        return typeof hex === 'string' && OBJECT_ID_HEX_REGEX.test(hex);
      }
      return OBJECT_ID_HEX_REGEX.test(String(value));
    }
  }
  return false;
}

function isValidWorkspaceIdCondition(condition: unknown): boolean {
  if (isValidObjectIdValue(condition)) {
    return true;
  }
  if (!isPlainObject(condition)) {
    return false;
  }
  const keys = Object.keys(condition);
  if (keys.length !== 1) {
    return false;
  }
  const operator = keys[0];
  if (operator === '$eq') {
    return isValidObjectIdValue(condition.$eq);
  }
  if (operator === '$in') {
    return Array.isArray(condition.$in) && condition.$in.length > 0 && condition.$in.every(isValidObjectIdValue);
  }
  return false;
}

function hasValidWorkspaceIdInFilter(filter: unknown): boolean {
  if (!isPlainObject(filter)) {
    return false;
  }
  // If workspaceId is explicitly present at top level, validate it directly and never fall through to $and.
  if (Object.prototype.hasOwnProperty.call(filter, 'workspaceId')) {
    return isValidWorkspaceIdCondition(filter.workspaceId);
  }
  // Conjunctive $and guarantees every returned document satisfies the matching clause.
  // $or / $nor never satisfy tenant scoping.
  if (Object.prototype.hasOwnProperty.call(filter, '$and') && Array.isArray(filter.$and)) {
    return filter.$and.some((clause) => isPlainObject(clause) && hasValidWorkspaceIdInFilter(clause));
  }
  return false;
}

function assertNoForbiddenStages(stages: unknown[], modelName: string): void {
  for (const stage of stages) {
    if (!isPlainObject(stage)) {
      continue;
    }
    for (const stageKey of Object.keys(stage)) {
      if (FORBIDDEN_CROSS_COLLECTION_STAGES.has(stageKey)) {
        throw new MissingTenantScopeError(
          modelName,
          'aggregate',
          `${stageKey} is forbidden outside runWithSystemTenantBypass`
        );
      }
    }
    if (Object.prototype.hasOwnProperty.call(stage, '$facet') && isPlainObject(stage.$facet)) {
      for (const branch of Object.values(stage.$facet)) {
        if (Array.isArray(branch)) {
          assertNoForbiddenStages(branch, modelName);
        }
      }
    }
  }
}

export function assertTenantFilter(filter: unknown, modelName: string, operation: string): void {
  if (isSystemTenantBypassActive()) {
    return;
  }
  if (!hasValidWorkspaceIdInFilter(filter)) {
    throw new MissingTenantScopeError(modelName, operation);
  }
}

export function assertTenantAggregatePipeline(pipeline: unknown, modelName: string): void {
  if (isSystemTenantBypassActive()) {
    return;
  }
  if (!Array.isArray(pipeline) || pipeline.length === 0) {
    throw new MissingTenantScopeError(modelName, 'aggregate', 'pipeline must begin with $match.workspaceId');
  }
  const firstStage = pipeline[0];
  if (!isPlainObject(firstStage) || !Object.prototype.hasOwnProperty.call(firstStage, '$match')) {
    throw new MissingTenantScopeError(modelName, 'aggregate', 'first pipeline stage must be $match.workspaceId');
  }
  if (!hasValidWorkspaceIdInFilter(firstStage.$match)) {
    throw new MissingTenantScopeError(modelName, 'aggregate', 'first $match stage must filter by valid workspaceId');
  }
  assertNoForbiddenStages(pipeline, modelName);
}

export function assertTenantBulkWriteOps(ops: unknown, modelName: string): void {
  if (isSystemTenantBypassActive()) {
    return;
  }
  if (!Array.isArray(ops) || ops.length === 0) {
    throw new MissingTenantScopeError(modelName, 'bulkWrite', 'bulkWrite operations must be scoped by workspaceId');
  }

  for (const op of ops) {
    if (!isPlainObject(op)) {
      throw new MissingTenantScopeError(modelName, 'bulkWrite', 'invalid bulkWrite operation');
    }
    const keys = Object.keys(op);
    if (keys.length !== 1) {
      throw new MissingTenantScopeError(modelName, 'bulkWrite', 'invalid bulkWrite operation shape');
    }
    const opType = keys[0];
    const payload = op[opType];
    if (!isPlainObject(payload)) {
      throw new MissingTenantScopeError(modelName, 'bulkWrite', `invalid ${opType} payload`);
    }

    if (opType === 'insertOne') {
      const doc = payload.document;
      if (!isPlainObject(doc) || !isValidObjectIdValue(doc.workspaceId)) {
        throw new MissingTenantScopeError(modelName, 'bulkWrite', 'insertOne document requires valid workspaceId');
      }
      continue;
    }

    if (
      opType === 'updateOne' ||
      opType === 'updateMany' ||
      opType === 'deleteOne' ||
      opType === 'deleteMany' ||
      opType === 'replaceOne'
    ) {
      if (!hasValidWorkspaceIdInFilter(payload.filter)) {
        throw new MissingTenantScopeError(modelName, 'bulkWrite', `${opType} filter requires valid workspaceId`);
      }
      if (opType === 'replaceOne') {
        const replacement = payload.replacement;
        if (!isPlainObject(replacement) || !isValidObjectIdValue(replacement.workspaceId)) {
          throw new MissingTenantScopeError(
            modelName,
            'bulkWrite',
            'replaceOne replacement requires valid workspaceId'
          );
        }
      }
      continue;
    }

    throw new MissingTenantScopeError(modelName, 'bulkWrite', `unsupported bulkWrite operation: ${opType}`);
  }
}

/**
 * Attaches an indexed, required, immutable `workspaceId` field and fail-closed
 * query/aggregate/bulkWrite pre-hooks to every workspace-owned Mongoose schema.
 *
 * Note: Raw driver calls (`Model.collection.*`) bypass Mongoose middleware and
 * must never be used without explicit workspaceId scoping.
 */
export function tenantPlugin(schema: Schema): void {
  if (!schema.path('workspaceId')) {
    schema.add({
      workspaceId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Workspace',
        required: true,
        index: true,
        immutable: true,
      },
    });
  } else {
    schema.path('workspaceId').required(true);
    schema.path('workspaceId').index(true);
    schema.path('workspaceId').immutable(true);
  }

  for (const operation of SCOPED_QUERY_OPERATIONS) {
    schema.pre(operation, { query: true, document: false }, function (this: Query<unknown, unknown>) {
      const modelName = this.model?.modelName ?? 'UnknownModel';
      assertTenantFilter(this.getFilter(), modelName, operation);
    });
  }

  schema.pre('estimatedDocumentCount', { query: true, document: false }, function (this: Query<unknown, unknown>) {
    if (isSystemTenantBypassActive()) {
      return;
    }
    const modelName = this.model?.modelName ?? 'UnknownModel';
    throw new MissingTenantScopeError(
      modelName,
      'estimatedDocumentCount',
      'use countDocuments({ workspaceId }) instead'
    );
  });

  schema.pre('bulkWrite', function (this: Model<unknown>, next: (err?: Error) => void, ops: unknown) {
    try {
      assertTenantBulkWriteOps(ops, this.modelName ?? 'UnknownModel');
      next();
    } catch (err) {
      next(err instanceof Error ? err : new Error(String(err)));
    }
  });

  schema.pre('aggregate', function (this: Aggregate<unknown[]>) {
    const modelName = this.model()?.modelName ?? 'UnknownModel';
    const pipeline = this.pipeline() as PipelineStage[];
    assertTenantAggregatePipeline(pipeline, modelName);
  });
}
