import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import '@fastify/cookie';
import { ZodError } from 'zod';
import { LoginSchema, LogoutSchema, RefreshTokenSchema, RegisterSchema } from '@intellivia/shared';
import { requireAuth } from '../../plugins/auth-guard.js';
import {
  AuthError,
  AuthService,
  REFRESH_TOKEN_TTL_MS,
  type RequestMeta,
} from './auth.service.js';

export const REFRESH_COOKIE_NAME = 'intellivia_refresh';
const REFRESH_COOKIE_PATH = '/api/v1/auth';

export interface AuthRoutesOptions {
  authService: AuthService;
  jwtSecret: string;
  isProduction?: boolean;
}

function getRequestMeta(request: FastifyRequest): RequestMeta {
  const userAgent = request.headers['user-agent'];
  return {
    userAgent: typeof userAgent === 'string' ? userAgent : undefined,
    ipAddress: request.ip,
  };
}

function setRefreshCookie(reply: FastifyReply, refreshToken: string, isProduction: boolean): void {
  reply.setCookie(REFRESH_COOKIE_NAME, refreshToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProduction,
    path: REFRESH_COOKIE_PATH,
    maxAge: Math.floor(REFRESH_TOKEN_TTL_MS / 1000),
  });
}

function clearRefreshCookie(reply: FastifyReply, isProduction: boolean): void {
  reply.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProduction,
    path: REFRESH_COOKIE_PATH,
  });
}

async function handleRouteError(reply: FastifyReply, err: unknown): Promise<void> {
  if (err instanceof AuthError) {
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

export function registerAuthRoutes(app: FastifyInstance, options: AuthRoutesOptions): void {
  const isProduction = options.isProduction ?? process.env.NODE_ENV === 'production';

  app.post('/api/v1/auth/register', async (request, reply) => {
    try {
      const input = RegisterSchema.parse(request.body);
      const result = await options.authService.register(input, getRequestMeta(request));
      setRefreshCookie(reply, result.refreshToken, isProduction);
      return await reply.code(201).send(result);
    } catch (err) {
      return handleRouteError(reply, err);
    }
  });

  app.post('/api/v1/auth/login', async (request, reply) => {
    try {
      const input = LoginSchema.parse(request.body);
      const result = await options.authService.login(input, getRequestMeta(request));
      setRefreshCookie(reply, result.refreshToken, isProduction);
      return await reply.code(200).send(result);
    } catch (err) {
      return handleRouteError(reply, err);
    }
  });

  app.post('/api/v1/auth/refresh', async (request, reply) => {
    try {
      const body =
        request.body && typeof request.body === 'object'
          ? (request.body as Record<string, unknown>)
          : {};
      const candidateToken =
        typeof body.refreshToken === 'string' && body.refreshToken.trim().length > 0
          ? body.refreshToken
          : request.cookies?.[REFRESH_COOKIE_NAME];

      const parsed = RefreshTokenSchema.parse({ refreshToken: candidateToken });
      const result = await options.authService.refresh(parsed.refreshToken, getRequestMeta(request));
      setRefreshCookie(reply, result.refreshToken, isProduction);
      return await reply.code(200).send(result);
    } catch (err) {
      if (err instanceof AuthError && (err.statusCode === 401 || err.statusCode === 403)) {
        clearRefreshCookie(reply, isProduction);
      }
      return handleRouteError(reply, err);
    }
  });

  app.post('/api/v1/auth/logout', async (request, reply) => {
    try {
      const body =
        request.body && typeof request.body === 'object'
          ? LogoutSchema.parse(request.body)
          : {};
      const candidateToken = body.refreshToken ?? request.cookies?.[REFRESH_COOKIE_NAME];
      const result = await options.authService.logout(candidateToken);
      clearRefreshCookie(reply, isProduction);
      return await reply.code(200).send(result);
    } catch (err) {
      return handleRouteError(reply, err);
    }
  });

  app.get(
    '/api/v1/workspaces',
    { preHandler: [requireAuth(options.jwtSecret)] },
    async (request, reply) => {
      const userId = request.authUser?.userId;
      if (!userId) {
        return reply.code(401).send({ error: 'Authentication required' });
      }
      const workspaces = await options.authService.listWorkspaces(userId);
      return reply.code(200).send({ workspaces });
    }
  );
}
