import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { SignJWT, jwtVerify } from 'jose';
import {
  roleHasPermission,
  type DataRegion,
  type Permission,
  type WorkspaceContext,
  type WorkspaceRole,
} from '@intellivia/shared';
import { OrganizationModel } from '../models/organization.model.js';
import { WorkspaceModel } from '../models/workspace.model.js';
import { WorkspaceMemberModel } from '../models/workspace-member.model.js';
import { isValidObjectIdValue } from './tenant-plugin.js';

const OBJECT_ID_HEX_REGEX = /^[0-9a-fA-F]{24}$/;

export interface AuthTokenPayload {
  userId: string;
  organizationId: string;
  defaultWorkspaceId?: string;
  email?: string;
}

export interface WorkspaceMembershipRecord {
  organizationId: string;
  workspaceId: string;
  userId: string;
  role: WorkspaceRole;
  dataRegion: DataRegion;
  status: 'active' | 'invited' | 'revoked';
  organizationStatus?: 'active' | 'suspended' | 'deleted';
  workspaceStatus?: 'active' | 'archived';
}

export interface AuthGuardDeps {
  jwtSecret: string;
  resolveMembership?: (input: {
    userId: string;
    workspaceId: string;
  }) => Promise<WorkspaceMembershipRecord | null>;
}

declare module 'fastify' {
  interface FastifyInstance {
    authGuardDeps?: AuthGuardDeps;
  }
  interface FastifyRequest {
    authUser?: AuthTokenPayload;
    workspaceContext?: WorkspaceContext;
  }
}

export class AuthConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthConfigError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

function getSigningKey(jwtSecret: string): Uint8Array {
  if (!jwtSecret || jwtSecret.length < 32) {
    throw new AuthConfigError('JWT_SECRET must be at least 32 characters');
  }
  return new TextEncoder().encode(jwtSecret);
}

/**
 * Signs a short-lived HS256 access token (default 15 minutes).
 */
export async function signAccessToken(
  payload: AuthTokenPayload,
  jwtSecret: string,
  expiresIn = '15m'
): Promise<string> {
  const key = getSigningKey(jwtSecret);
  const claims: Record<string, unknown> = {
    typ: 'access',
    orgId: payload.organizationId,
  };
  if (payload.defaultWorkspaceId) {
    claims.wsId = payload.defaultWorkspaceId;
  }
  if (payload.email) {
    claims.email = payload.email;
  }

  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(payload.userId)
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(key);
}

async function verifyAccessTokenWithKey(token: string, key: Uint8Array): Promise<AuthTokenPayload> {
  const { payload } = await jwtVerify(token, key, { algorithms: ['HS256'] });

  if (payload.typ !== 'access') {
    throw new Error('Invalid token type');
  }
  if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
    throw new Error('Missing token subject');
  }
  if (typeof payload.orgId !== 'string' || payload.orgId.length === 0) {
    throw new Error('Missing organization claim');
  }

  return {
    userId: payload.sub,
    organizationId: payload.orgId,
    defaultWorkspaceId: typeof payload.wsId === 'string' && payload.wsId.length > 0 ? payload.wsId : undefined,
    email: typeof payload.email === 'string' ? payload.email : undefined,
  };
}

/**
 * Strictly verifies an HS256 access JWT and validates required claims.
 */
export async function verifyAccessToken(token: string, jwtSecret: string): Promise<AuthTokenPayload> {
  const key = getSigningKey(jwtSecret);
  return verifyAccessTokenWithKey(token, key);
}

/**
 * Default MongoDB-backed workspace membership resolver.
 * Queries WorkspaceMember with explicit workspaceId to satisfy tenantPlugin.
 */
export async function resolveMembershipFromMongo(input: {
  userId: string;
  workspaceId: string;
}): Promise<WorkspaceMembershipRecord | null> {
  if (!isValidObjectIdValue(input.workspaceId) || !isValidObjectIdValue(input.userId)) {
    return null;
  }

  const membership = await WorkspaceMemberModel.findOne({
    workspaceId: input.workspaceId,
    userId: input.userId,
    status: 'active',
  }).lean();

  if (!membership) {
    return null;
  }

  const [workspace, organization] = await Promise.all([
    WorkspaceModel.findById(membership.workspaceId).lean(),
    OrganizationModel.findById(membership.organizationId).lean(),
  ]);

  if (!workspace || !organization) {
    return null;
  }

  if (workspace.organizationId.toHexString() !== organization._id.toHexString()) {
    return null;
  }

  return {
    organizationId: organization._id.toHexString(),
    workspaceId: workspace._id.toHexString(),
    userId: membership.userId.toHexString(),
    role: membership.role,
    dataRegion: organization.dataRegion,
    status: membership.status,
    organizationStatus: organization.status,
    workspaceStatus: workspace.status,
  };
}

export function configureAuthGuard(app: FastifyInstance, deps: AuthGuardDeps): void {
  getSigningKey(deps.jwtSecret);
  app.decorate('authGuardDeps', deps);
}

function extractBearerToken(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (typeof header !== 'string') {
    return null;
  }
  const trimmed = header.trim();
  const match = /^Bearer\s+(\S+)$/i.exec(trimmed);
  return match ? match[1] : null;
}

async function authenticateBearer(
  request: FastifyRequest,
  reply: FastifyReply,
  jwtSecret: string
): Promise<AuthTokenPayload | null> {
  let key: Uint8Array;
  try {
    key = getSigningKey(jwtSecret);
  } catch {
    await reply.code(500).send({ error: 'Auth guard is misconfigured' });
    return null;
  }

  const token = extractBearerToken(request);
  if (!token) {
    await reply.code(401).send({ error: 'Authentication required' });
    return null;
  }
  try {
    const payload = await verifyAccessTokenWithKey(token, key);
    request.authUser = payload;
    return payload;
  } catch {
    await reply.code(401).send({ error: 'Invalid or expired access token' });
    return null;
  }
}

/**
 * Verifies a Bearer access JWT without requiring a workspace header (e.g. GET /api/v1/workspaces).
 */
export function requireAuth(jwtSecretOverride?: string): preHandlerHookHandler {
  if (jwtSecretOverride !== undefined) {
    getSigningKey(jwtSecretOverride);
  }
  return async (request, reply) => {
    const jwtSecret = jwtSecretOverride ?? request.server.authGuardDeps?.jwtSecret;
    if (!jwtSecret) {
      await reply.code(500).send({ error: 'Auth guard is not configured' });
      return;
    }
    const payload = await authenticateBearer(request, reply, jwtSecret);
    if (!payload) {
      return;
    }
  };
}

function resolveRequestedWorkspaceId(
  request: FastifyRequest,
  payload: AuthTokenPayload
): { ok: true; workspaceId: string } | { ok: false; error: string } {
  const header = request.headers['x-workspace-id'];
  if (Array.isArray(header)) {
    return { ok: false, error: 'Invalid X-Workspace-Id header' };
  }
  if (typeof header === 'string') {
    const trimmed = header.trim();
    if (!OBJECT_ID_HEX_REGEX.test(trimmed)) {
      return { ok: false, error: 'Invalid X-Workspace-Id header' };
    }
    return { ok: true, workspaceId: trimmed };
  }
  if (payload.defaultWorkspaceId && OBJECT_ID_HEX_REGEX.test(payload.defaultWorkspaceId)) {
    return { ok: true, workspaceId: payload.defaultWorkspaceId };
  }
  return { ok: false, error: 'Workspace context required via X-Workspace-Id header' };
}

/**
 * Creates a fail-closed workspace auth preHandler bound to explicit dependencies.
 */
export function createRequireWorkspaceAuth(deps: AuthGuardDeps) {
  getSigningKey(deps.jwtSecret);
  const resolveMembership = deps.resolveMembership ?? resolveMembershipFromMongo;

  return function requireScopedWorkspaceAuth(permissions?: Permission[]): preHandlerHookHandler {
    return async (request, reply) => {
      const payload = await authenticateBearer(request, reply, deps.jwtSecret);
      if (!payload) {
        return;
      }

      const workspaceIdResult = resolveRequestedWorkspaceId(request, payload);
      if (!workspaceIdResult.ok) {
        await reply.code(400).send({ error: workspaceIdResult.error });
        return;
      }

      const membership = await resolveMembership({
        userId: payload.userId,
        workspaceId: workspaceIdResult.workspaceId,
      });

      if (
        !membership ||
        membership.status !== 'active' ||
        (membership.organizationStatus && membership.organizationStatus !== 'active') ||
        (membership.workspaceStatus && membership.workspaceStatus !== 'active') ||
        membership.organizationId !== payload.organizationId
      ) {
        await reply.code(403).send({ error: 'Forbidden: no active access to requested workspace' });
        return;
      }

      if (permissions && permissions.length > 0) {
        const allowed = permissions.every((permission) => roleHasPermission(membership.role, permission));
        if (!allowed) {
          await reply.code(403).send({ error: 'Forbidden: insufficient workspace permissions' });
          return;
        }
      }

      request.workspaceContext = {
        organizationId: membership.organizationId,
        workspaceId: membership.workspaceId,
        userId: membership.userId,
        role: membership.role,
        dataRegion: membership.dataRegion,
      };
    };
  };
}

/**
 * Fastify preHandler resolving and verifying WorkspaceContext using `app.authGuardDeps`.
 */
export function requireWorkspaceAuth(permissions?: Permission[]): preHandlerHookHandler {
  return async (request, reply) => {
    const deps = request.server.authGuardDeps;
    if (!deps) {
      await reply.code(500).send({ error: 'Auth guard is not configured' });
      return;
    }
    if (!deps.jwtSecret || deps.jwtSecret.length < 32) {
      await reply.code(500).send({ error: 'Auth guard is misconfigured' });
      return;
    }
    const handler = createRequireWorkspaceAuth(deps)(permissions);
    return handler.call(request.server, request, reply, () => undefined);
  };
}
