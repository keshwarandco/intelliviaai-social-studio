import type { FastifyInstance, FastifyReply } from 'fastify';
import { ZodError } from 'zod';
import { CheckoutSessionInputSchema } from '@intellivia/shared';
import { requireWorkspaceAuth } from '../../plugins/auth-guard.js';
import { CreditLedgerError, InsufficientCreditsError } from './credit-ledger.service.js';
import { BillingError, BillingRouterService } from './billing-router.service.js';

const WEBHOOK_BODY_LIMIT_BYTES = 1_048_576;

export interface BillingRoutesOptions {
  billingService: BillingRouterService;
}

async function handleRouteError(reply: FastifyReply, err: unknown): Promise<void> {
  if (err instanceof InsufficientCreditsError) {
    await reply.code(402).send({ error: err.message, code: err.code });
    return;
  }
  if (err instanceof BillingError || err instanceof CreditLedgerError) {
    await reply.code(err.statusCode).send({ error: err.message, ...(err.code ? { code: err.code } : {}) });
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

export function registerBillingRoutes(
  app: FastifyInstance,
  options: BillingRoutesOptions
): void {
  app.get(
    '/api/v1/billing/summary',
    { preHandler: [requireWorkspaceAuth(['billing:read'])] },
    async (request, reply) => {
      try {
        const organizationId = request.workspaceContext?.organizationId;
        if (!organizationId) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const summary = await options.billingService.getBillingSummary(organizationId);
        return await reply.code(200).send(summary);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  app.post(
    '/api/v1/billing/checkout',
    { preHandler: [requireWorkspaceAuth(['billing:manage'])] },
    async (request, reply) => {
      try {
        const organizationId = request.workspaceContext?.organizationId;
        if (!organizationId) {
          return await reply.code(403).send({ error: 'Workspace context required' });
        }
        const body = CheckoutSessionInputSchema.parse(request.body);
        if (body.organizationId !== organizationId) {
          return await reply.code(403).send({
            error: 'Forbidden: checkout organizationId must match active organization',
          });
        }
        const session = await options.billingService.createCheckoutSession({
          ...body,
          organizationId,
        });
        return await reply.code(201).send(session);
      } catch (err) {
        return handleRouteError(reply, err);
      }
    }
  );

  // Scoped encapsulated plugin preserves the exact raw UTF-8 body string for HMAC
  // signature verification without altering JSON parsing on any other API route.
  app.register(async (webhookScope) => {
    webhookScope.addContentTypeParser(
      'application/json',
      { parseAs: 'string' },
      (_req, body, done) => {
        done(null, body);
      }
    );

    webhookScope.post(
      '/api/v1/webhooks/stripe',
      { bodyLimit: WEBHOOK_BODY_LIMIT_BYTES },
      async (request, reply) => {
        try {
          const rawBody = typeof request.body === 'string' ? request.body : '';
          const sigHeader = request.headers['stripe-signature'];
          const signature = typeof sigHeader === 'string' ? sigHeader : undefined;
          const result = await options.billingService.handleStripeWebhook(rawBody, signature);
          return await reply.code(200).send(result);
        } catch (err) {
          return handleRouteError(reply, err);
        }
      }
    );

    webhookScope.post(
      '/api/v1/webhooks/razorpay',
      { bodyLimit: WEBHOOK_BODY_LIMIT_BYTES },
      async (request, reply) => {
        try {
          const rawBody = typeof request.body === 'string' ? request.body : '';
          const sigHeader = request.headers['x-razorpay-signature'];
          const eventIdHeader = request.headers['x-razorpay-event-id'];
          const result = await options.billingService.handleRazorpayWebhook(
            rawBody,
            typeof sigHeader === 'string' ? sigHeader : undefined,
            typeof eventIdHeader === 'string' ? eventIdHeader : undefined
          );
          return await reply.code(200).send(result);
        } catch (err) {
          return handleRouteError(reply, err);
        }
      }
    );
  });
}
