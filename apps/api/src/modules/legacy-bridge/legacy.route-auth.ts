import type { FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { roleHasPermission, type Permission } from '@intellivia/shared';
import { verifyAccessToken } from '../../plugins/auth-guard.js';
import { SlidingWindowRateLimiter } from './legacy.helpers.js';
import { LegacyBridgeError, type LegacyService } from './legacy.service.js';

function extractBearer(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

export async function handleLegacyRouteError(reply: FastifyReply, err: unknown): Promise<void> {
  if (err instanceof LegacyBridgeError) {
    await reply.code(err.statusCode).send({ error: err.message });
    return;
  }
  if (err instanceof ZodError) {
    await reply.code(400).send({
      error: 'Validation failed',
      issues: err.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
    return;
  }
  throw err;
}

export function createLegacyRouteHelpers(service: LegacyService, jwtSecret: string) {
  async function authorizeLegacy(
    request: FastifyRequest,
    reply: FastifyReply,
    anyPermission: Permission[]
  ): Promise<boolean> {
    const token = extractBearer(request);
    if (!token) {
      await reply.code(401).send({ error: 'Authentication required' });
      return false;
    }

    let payload;
    try {
      payload = await verifyAccessToken(token, jwtSecret);
    } catch {
      await reply.code(401).send({ error: 'Invalid or expired access token' });
      return false;
    }

    const flagship = await service.getFlagshipWorkspace();
    const headerWs = request.headers['x-workspace-id'];
    if (typeof headerWs === 'string' && headerWs.trim() !== flagship.workspaceId) {
      await reply.code(403).send({ error: 'Forbidden: legacy routes are scoped to intellivia-hq' });
      return false;
    }

    const membership = await service.checkMembership(payload.userId);
    if (
      !membership ||
      membership.status !== 'active' ||
      membership.organizationId !== payload.organizationId ||
      (membership.organizationStatus && membership.organizationStatus !== 'active') ||
      (membership.workspaceStatus && membership.workspaceStatus !== 'active')
    ) {
      await reply.code(403).send({ error: 'Forbidden: no active access to intellivia-hq' });
      return false;
    }

    const permitted = anyPermission.some((perm) => roleHasPermission(membership.role, perm));
    if (!permitted) {
      await reply.code(403).send({ error: 'Forbidden: insufficient workspace permissions' });
      return false;
    }

    return true;
  }

  async function resolveOptionalAuth(
    request: FastifyRequest,
    reply: FastifyReply
  ): Promise<{ authenticated: boolean; aborted: boolean }> {
    if (request.headers.authorization === undefined) {
      return { authenticated: false, aborted: false };
    }
    const ok = await authorizeLegacy(request, reply, [
      'legacy:manage',
      'brand:read',
      'workspace:read',
    ]);
    return { authenticated: ok, aborted: !ok };
  }

  async function enforceRateLimit(
    limiter: SlidingWindowRateLimiter,
    request: FastifyRequest,
    reply: FastifyReply,
    bucket: string
  ): Promise<boolean> {
    if (!limiter.consume(`${bucket}:${request.ip}`)) {
      await reply.code(429).send({ error: 'Too many requests' });
      return false;
    }
    return true;
  }

  return { authorizeLegacy, resolveOptionalAuth, enforceRateLimit };
}
