import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

export const PRODUCTION_ALLOWED_ORIGINS = [
  'https://intelliviaai.com',
  'https://www.intelliviaai.com',
  'https://app.intelliviaai.com',
  'https://go.intelliviaai.com',
  'https://admin.intelliviaai.com',
] as const;

export const DEV_ALLOWED_ORIGINS = [
  'http://localhost:3000',
  'http://localhost:5173',
] as const;

export interface BuildAllowedOriginsOptions {
  nodeEnv?: string;
  additionalOrigins?: string | string[];
}

export interface CorsPluginOptions extends BuildAllowedOriginsOptions {
  /**
   * Paths (e.g. ['/api/chat']) that require an explicit allowlisted Origin header
   * and reject requests with missing Origin headers as 403.
   */
  strictOriginPaths?: string[];
}

function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, '');
}

/**
 * Builds the strict CORS allowlist. Localhost origins are excluded in production.
 */
export function buildAllowedOrigins(options: BuildAllowedOriginsOptions = {}): Set<string> {
  const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV ?? 'development';
  const allowlist = new Set<string>(PRODUCTION_ALLOWED_ORIGINS);

  if (nodeEnv !== 'production') {
    for (const devOrigin of DEV_ALLOWED_ORIGINS) {
      allowlist.add(devOrigin);
    }
  }

  if (options.additionalOrigins) {
    const extras = Array.isArray(options.additionalOrigins)
      ? options.additionalOrigins
      : options.additionalOrigins.split(',');
    for (const entry of extras) {
      const normalized = normalizeOrigin(entry);
      if (normalized.length === 0) continue;
      if (nodeEnv === 'production' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(normalized)) {
        continue;
      }
      allowlist.add(normalized);
    }
  }

  return allowlist;
}

export function isOriginAllowed(origin: string | undefined, allowlist: ReadonlySet<string>): boolean {
  if (!origin) return false;
  return allowlist.has(normalizeOrigin(origin));
}

function resolveRequestPath(request: FastifyRequest): string {
  const raw = request.url;
  const queryIdx = raw.indexOf('?');
  return queryIdx === -1 ? raw : raw.slice(0, queryIdx);
}

function setCorsHeaders(reply: FastifyReply, allowedOrigin: string): void {
  reply.header('Access-Control-Allow-Origin', allowedOrigin);
  reply.header('Access-Control-Allow-Credentials', 'true');
  reply.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  reply.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Workspace-Id');
  reply.header('Access-Control-Max-Age', '86400');
}

/**
 * Registers strict fail-closed CORS validation.
 * Never falls back to ALLOWED_ORIGINS[0] for disallowed origins.
 */
export async function registerCorsPlugin(
  app: FastifyInstance,
  options: CorsPluginOptions = {}
): Promise<void> {
  const allowlist = buildAllowedOrigins(options);
  const strictPaths = new Set((options.strictOriginPaths ?? []).map((p) => p.trim()));

  app.addHook('onRequest', async (request, reply) => {
    reply.header('Vary', 'Origin');

    const rawOrigin = request.headers.origin;
    if (Array.isArray(rawOrigin)) {
      return reply.code(403).send({ error: 'Origin not allowed' });
    }

    const origin = typeof rawOrigin === 'string' ? normalizeOrigin(rawOrigin) : undefined;
    const requestPath = resolveRequestPath(request);

    if (origin !== undefined) {
      if (!allowlist.has(origin)) {
        return reply.code(403).send({ error: 'Origin not allowed' });
      }
      setCorsHeaders(reply, origin);
    } else if (strictPaths.has(requestPath)) {
      return reply.code(403).send({ error: 'Origin not allowed' });
    }

    if (request.method === 'OPTIONS') {
      return reply.code(204).send();
    }
  });
}
