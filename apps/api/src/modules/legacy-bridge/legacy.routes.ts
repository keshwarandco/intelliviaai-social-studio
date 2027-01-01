import type { FastifyInstance } from 'fastify';
import { buildAllowedOrigins, isOriginAllowed } from '../../plugins/cors.js';
import { SlidingWindowRateLimiter } from './legacy.helpers.js';
import { createLegacyRouteHelpers, handleLegacyRouteError } from './legacy.route-auth.js';
import type { LegacyService } from './legacy.service.js';

export interface LegacyRoutesOptions {
  service: LegacyService;
  jwtSecret: string;
  nodeEnv?: string;
  additionalOrigins?: string | string[];
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
  loginRateLimitMax?: number;
}

export function registerLegacyRoutes(app: FastifyInstance, options: LegacyRoutesOptions): void {
  const { service, jwtSecret } = options;
  const allowedOrigins = buildAllowedOrigins({
    nodeEnv: options.nodeEnv,
    additionalOrigins: options.additionalOrigins,
  });

  const windowMs = options.rateLimitWindowMs ?? 60_000;
  const intakeLimiter = new SlidingWindowRateLimiter({
    maxRequests: options.rateLimitMax ?? 20,
    windowMs,
  });
  const chatEventLimiter = new SlidingWindowRateLimiter({
    maxRequests: options.rateLimitMax ?? 60,
    windowMs,
  });
  const chatProxyLimiter = new SlidingWindowRateLimiter({
    maxRequests: options.rateLimitMax ?? 30,
    windowMs,
  });
  const loginLimiter = new SlidingWindowRateLimiter({
    maxRequests: options.loginRateLimitMax ?? 10,
    windowMs,
  });

  const { authorizeLegacy, resolveOptionalAuth, enforceRateLimit } = createLegacyRouteHelpers(
    service,
    jwtSecret
  );

  // 1-4: Blogs
  app.get('/api/blogs', async (request, reply) => {
    try {
      const auth = await resolveOptionalAuth(request, reply);
      if (auth.aborted) return;
      return await reply.code(200).send(await service.listBlogs(auth.authenticated));
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  app.post('/api/blogs', async (request, reply) => {
    try {
      if (!(await authorizeLegacy(request, reply, ['legacy:manage']))) return;
      return await reply.code(201).send(await service.createBlog(request.body));
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  app.put<{ Params: { id: string } }>('/api/blogs/:id', async (request, reply) => {
    try {
      if (!(await authorizeLegacy(request, reply, ['legacy:manage']))) return;
      return await reply.code(200).send(await service.updateBlog(request.params.id, request.body));
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/blogs/:id', async (request, reply) => {
    try {
      if (!(await authorizeLegacy(request, reply, ['legacy:manage']))) return;
      return await reply.code(200).send(await service.deleteBlog(request.params.id));
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  // 5-8: Portfolio
  app.get('/api/portfolio', async (request, reply) => {
    try {
      const auth = await resolveOptionalAuth(request, reply);
      if (auth.aborted) return;
      return await reply.code(200).send(await service.listPortfolio(auth.authenticated));
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  app.post('/api/portfolio', async (request, reply) => {
    try {
      if (!(await authorizeLegacy(request, reply, ['legacy:manage']))) return;
      return await reply.code(201).send(await service.createPortfolio(request.body));
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  app.put<{ Params: { id: string } }>('/api/portfolio/:id', async (request, reply) => {
    try {
      if (!(await authorizeLegacy(request, reply, ['legacy:manage']))) return;
      return await reply.code(200).send(await service.updatePortfolio(request.params.id, request.body));
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/portfolio/:id', async (request, reply) => {
    try {
      if (!(await authorizeLegacy(request, reply, ['legacy:manage']))) return;
      return await reply.code(200).send(await service.deletePortfolio(request.params.id));
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  // 9: Legacy Auth Login
  app.post('/api/auth/login', async (request, reply) => {
    try {
      if (!(await enforceRateLimit(loginLimiter, request, reply, 'login'))) return;
      return await reply.code(200).send(await service.login(request.body));
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  // 10-13: Leads
  app.get('/api/leads', async (request, reply) => {
    try {
      if (!(await authorizeLegacy(request, reply, ['legacy:manage']))) return;
      return await reply.code(200).send(await service.listLeads());
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  app.post('/api/leads', async (request, reply) => {
    try {
      if (!(await enforceRateLimit(intakeLimiter, request, reply, 'leads'))) return;
      return await reply.code(201).send(await service.createLead(request.body));
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  app.put<{ Params: { id: string } }>('/api/leads/:id', async (request, reply) => {
    try {
      if (!(await authorizeLegacy(request, reply, ['legacy:manage']))) return;
      return await reply.code(200).send(await service.updateLead(request.params.id, request.body));
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/leads/:id', async (request, reply) => {
    try {
      if (!(await authorizeLegacy(request, reply, ['legacy:manage']))) return;
      return await reply.code(200).send(await service.deleteLead(request.params.id));
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  // 14-16: Chat, Chatbot Lead, Chat Events
  app.post('/api/chat', async (request, reply) => {
    try {
      const origin = typeof request.headers.origin === 'string' ? request.headers.origin : undefined;
      if (!isOriginAllowed(origin, allowedOrigins)) {
        return await reply.code(403).send({ error: 'Origin not allowed' });
      }
      if (!(await enforceRateLimit(chatProxyLimiter, request, reply, 'chat'))) return;
      return await reply.code(200).send(await service.proxyChat(request.body));
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  app.post('/api/leads/chatbot', async (request, reply) => {
    try {
      if (!(await enforceRateLimit(intakeLimiter, request, reply, 'chatbot'))) return;
      return await reply.code(201).send(await service.createChatbotLead(request.body));
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  app.post('/api/chat-events', async (request, reply) => {
    try {
      if (!(await enforceRateLimit(chatEventLimiter, request, reply, 'chat-events'))) return;
      return await reply.code(201).send(await service.recordChatEvent(request.body));
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  // 17-20: Forms
  app.get('/api/forms', async (request, reply) => {
    try {
      if (!(await authorizeLegacy(request, reply, ['legacy:manage']))) return;
      return await reply.code(200).send(await service.listForms());
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  app.get<{ Params: { tokenOrId: string } }>('/api/forms/:tokenOrId', async (request, reply) => {
    try {
      const auth = await resolveOptionalAuth(request, reply);
      if (auth.aborted) return;
      return await reply
        .code(200)
        .send(await service.getForm(request.params.tokenOrId, auth.authenticated));
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  app.post('/api/forms', async (request, reply) => {
    try {
      if (!(await authorizeLegacy(request, reply, ['legacy:manage']))) return;
      return await reply.code(201).send(await service.createForm(request.body));
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  app.put<{ Params: { id: string } }>('/api/forms/:id', async (request, reply) => {
    try {
      if (!(await authorizeLegacy(request, reply, ['legacy:manage']))) return;
      return await reply.code(200).send(await service.updateForm(request.params.id, request.body));
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  // 21: Submissions
  app.post('/api/submissions', async (request, reply) => {
    try {
      if (!(await enforceRateLimit(intakeLimiter, request, reply, 'submissions'))) return;
      return await reply.code(201).send(await service.createSubmission(request.body));
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  // 22-27: Templates
  app.get('/api/templates', async (request, reply) => {
    try {
      if (!(await authorizeLegacy(request, reply, ['legacy:manage']))) return;
      return await reply.code(200).send(await service.listTemplates());
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>('/api/templates/:id', async (request, reply) => {
    try {
      if (!(await authorizeLegacy(request, reply, ['legacy:manage']))) return;
      return await reply.code(200).send(await service.getTemplate(request.params.id));
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  app.post('/api/templates', async (request, reply) => {
    try {
      if (!(await authorizeLegacy(request, reply, ['legacy:manage']))) return;
      return await reply.code(201).send(await service.createTemplate(request.body));
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  app.put<{ Params: { id: string } }>('/api/templates/:id', async (request, reply) => {
    try {
      if (!(await authorizeLegacy(request, reply, ['legacy:manage']))) return;
      return await reply.code(200).send(await service.updateTemplate(request.params.id, request.body));
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/templates/:id', async (request, reply) => {
    try {
      if (!(await authorizeLegacy(request, reply, ['legacy:manage']))) return;
      return await reply.code(200).send(await service.deleteTemplate(request.params.id));
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/templates/:id/preview', async (request, reply) => {
    try {
      if (!(await authorizeLegacy(request, reply, ['legacy:manage']))) return;
      return await reply.code(200).send(await service.previewTemplate(request.params.id, request.body));
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  // 28-29: Notifications
  app.get('/api/notifications', async (request, reply) => {
    try {
      if (!(await authorizeLegacy(request, reply, ['legacy:manage']))) return;
      return await reply.code(200).send(await service.listNotifications());
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  app.put<{ Params: { id: string } }>('/api/notifications/:id', async (request, reply) => {
    try {
      if (!(await authorizeLegacy(request, reply, ['legacy:manage']))) return;
      return await reply.code(200).send(await service.updateNotification(request.params.id, request.body));
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  // 30-31: System Health & DLQ Retry
  app.get('/api/system-health', async (request, reply) => {
    try {
      if (!(await authorizeLegacy(request, reply, ['legacy:manage']))) return;
      return await reply.code(200).send(await service.getSystemHealth());
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  app.post('/api/system-health/dlq/retry-all', async (request, reply) => {
    try {
      if (!(await authorizeLegacy(request, reply, ['legacy:manage']))) return;
      return await reply.code(200).send(await service.retryAllDlq());
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });

  // 32: Events
  app.get('/api/events', async (request, reply) => {
    try {
      if (!(await authorizeLegacy(request, reply, ['legacy:manage']))) return;
      return await reply.code(200).send(await service.listEvents());
    } catch (err) {
      return handleLegacyRouteError(reply, err);
    }
  });
}
