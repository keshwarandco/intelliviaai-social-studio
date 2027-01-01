import {
  SUPPORTED_CURRENCIES,
  type SupportedCurrency,
} from '@intellivia/shared';
import type { SubscriptionStatus } from '../../models/billing-event.model.js';
import {
  BillingError,
  buildIndiaGstInvoiceSummary,
  type IndiaGstInvoiceSummary,
} from './gst-invoice.js';
import {
  getPlanDefinition,
  resolvePlanCreditsOptional,
  resolvePlanQuote,
  type BillingCycle,
} from './billing.providers.js';

const SUPPORTED_CURRENCY_SET = new Set<string>(SUPPORTED_CURRENCIES);
const STRIPE_SUPPORTED_EVENTS = new Set([
  'checkout.session.completed',
  'invoice.paid',
  'invoice.payment_failed',
  'customer.subscription.updated',
  'customer.subscription.deleted',
]);
const RAZORPAY_STATUS_MAP: Record<string, SubscriptionStatus> = {
  'payment.captured': 'active',
  'order.paid': 'active',
  'subscription.charged': 'active',
  'payment.failed': 'past_due',
  'subscription.cancelled': 'canceled',
};

export interface ParsedWebhookEvent {
  ignored: boolean;
  providerEventId: string;
  eventType: string;
  organizationId?: string;
  workspaceId?: string;
  creditsToGrant: number;
  planCode?: string;
  subscriptionStatus?: SubscriptionStatus;
  amountMinor?: number;
  currency?: SupportedCurrency;
  gstSummary?: IndiaGstInvoiceSummary;
}

function asPlainRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function parseBillingCycle(raw: string | undefined): BillingCycle {
  return raw === 'annual' ? 'annual' : 'monthly';
}

function parseWebhookJson(rawBody: string, providerLabel: string): Record<string, unknown> {
  try {
    const parsed = asPlainRecord(JSON.parse(rawBody));
    if (!parsed) throw new Error('Expected JSON object');
    return parsed;
  } catch {
    throw new BillingError(400, `Invalid ${providerLabel} webhook JSON payload`, 'INVALID_PAYLOAD');
  }
}

function mapStripeSubscriptionStatus(
  eventType: string,
  obj: Record<string, unknown>
): SubscriptionStatus | undefined {
  switch (eventType) {
    case 'checkout.session.completed':
      return obj.payment_status === 'paid' ? 'active' : undefined;
    case 'invoice.paid':
      return 'active';
    case 'invoice.payment_failed':
      return 'past_due';
    case 'customer.subscription.deleted':
      return 'canceled';
    case 'customer.subscription.updated': {
      const s = asString(obj.status);
      return s === 'trialing' || s === 'active' || s === 'past_due' || s === 'canceled'
        ? s
        : 'inactive';
    }
    default:
      return undefined;
  }
}

/**
 * Parses and normalizes a signature-verified Stripe webhook payload.
 * Computes credit grants strictly from server-side PLAN_CATALOG definitions.
 */
export function parseStripeWebhookPayload(rawBody: string): ParsedWebhookEvent {
  const payload = parseWebhookJson(rawBody, 'Stripe');
  const providerEventId = asString(payload.id);
  const eventType = asString(payload.type);
  if (!providerEventId || !eventType) {
    throw new BillingError(400, 'Stripe webhook missing id or type', 'INVALID_PAYLOAD');
  }
  if (!STRIPE_SUPPORTED_EVENTS.has(eventType)) {
    return { ignored: true, providerEventId, eventType, creditsToGrant: 0 };
  }

  const obj = asPlainRecord(asPlainRecord(payload.data)?.object) ?? {};
  const metadata =
    asPlainRecord(obj.metadata) ??
    asPlainRecord(asPlainRecord(obj.subscription_details)?.metadata) ??
    {};
  const organizationId = asString(metadata.organizationId) ?? asString(obj.client_reference_id);
  if (!organizationId) {
    throw new BillingError(400, 'Stripe webhook missing organizationId metadata', 'MISSING_ORG');
  }

  const planCode = asString(metadata.planCode);
  const billingCycle = parseBillingCycle(asString(metadata.billingCycle));
  const isPaidEvent =
    eventType === 'invoice.paid' ||
    (eventType === 'checkout.session.completed' && obj.payment_status === 'paid');
  const creditsToGrant = isPaidEvent ? resolvePlanCreditsOptional(planCode, billingCycle) : 0;

  const rawAmount = obj.amount_paid ?? obj.amount_total;
  const amountMinor =
    typeof rawAmount === 'number' && Number.isInteger(rawAmount) && rawAmount >= 0
      ? rawAmount
      : undefined;
  const rawCurrency = asString(obj.currency)?.toUpperCase();
  const currency =
    rawCurrency && SUPPORTED_CURRENCY_SET.has(rawCurrency)
      ? (rawCurrency as SupportedCurrency)
      : undefined;

  return {
    ignored: false,
    providerEventId,
    eventType,
    organizationId,
    workspaceId: asString(metadata.workspaceId),
    creditsToGrant,
    planCode,
    subscriptionStatus: mapStripeSubscriptionStatus(eventType, obj),
    amountMinor,
    currency,
  };
}

/**
 * Parses and normalizes a signature-verified Razorpay webhook payload.
 * Prefers server-side PLAN_CATALOG INR pricing when computing the 18% GST SAC 998314 summary.
 */
export function parseRazorpayWebhookPayload(
  rawBody: string,
  eventIdHeader?: string,
  indiaSupplierStateCode?: string
): ParsedWebhookEvent {
  const payload = parseWebhookJson(rawBody, 'Razorpay');
  const eventType = asString(payload.event);
  const bodyPayload = asPlainRecord(payload.payload);
  const entity =
    asPlainRecord(asPlainRecord(bodyPayload?.payment)?.entity) ??
    asPlainRecord(asPlainRecord(bodyPayload?.order)?.entity) ??
    asPlainRecord(asPlainRecord(bodyPayload?.subscription)?.entity) ??
    {};
  const entityId = asString(entity.id);
  const providerEventId =
    asString(eventIdHeader) ??
    asString(payload.id) ??
    (eventType && entityId ? `rzp_${eventType}_${entityId}` : undefined);

  if (!eventType || !providerEventId) {
    throw new BillingError(400, 'Razorpay webhook missing event or event id', 'INVALID_PAYLOAD');
  }

  const subscriptionStatus = Object.prototype.hasOwnProperty.call(RAZORPAY_STATUS_MAP, eventType)
    ? RAZORPAY_STATUS_MAP[eventType]
    : undefined;
  if (!subscriptionStatus) {
    return { ignored: true, providerEventId, eventType, creditsToGrant: 0 };
  }

  const notes = asPlainRecord(entity.notes) ?? {};
  const organizationId = asString(notes.organizationId);
  if (!organizationId) {
    throw new BillingError(400, 'Razorpay webhook missing organizationId note', 'MISSING_ORG');
  }

  const planCode = asString(notes.planCode);
  const billingCycle = parseBillingCycle(asString(notes.billingCycle));
  const creditsToGrant =
    subscriptionStatus === 'active' ? resolvePlanCreditsOptional(planCode, billingCycle) : 0;

  let gstSummary: IndiaGstInvoiceSummary | undefined;
  const rawBase = asString(notes.baseAmountPaise);
  const catalogPlan = getPlanDefinition(planCode);
  const basePaise = catalogPlan
    ? resolvePlanQuote(catalogPlan.code, billingCycle, 'INR').baseAmountMinor
    : rawBase && /^\d+$/.test(rawBase)
      ? Number.parseInt(rawBase, 10)
      : undefined;
  if (basePaise !== undefined) {
    gstSummary = buildIndiaGstInvoiceSummary(basePaise, asString(notes.gstin), {
      supplierStateCode: indiaSupplierStateCode,
    });
  }

  const rawAmount = entity.amount;
  const amountMinor =
    typeof rawAmount === 'number' && Number.isInteger(rawAmount) && rawAmount >= 0
      ? rawAmount
      : gstSummary?.totalPaise;

  return {
    ignored: false,
    providerEventId,
    eventType,
    organizationId,
    workspaceId: asString(notes.workspaceId),
    creditsToGrant,
    planCode,
    subscriptionStatus,
    amountMinor,
    currency: 'INR',
    gstSummary,
  };
}
