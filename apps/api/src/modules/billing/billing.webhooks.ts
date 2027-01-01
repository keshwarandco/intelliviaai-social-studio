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

export interface BillingConversionAttribution {
  email?: string;
  phone?: string;
  fbp?: string;
  fbc?: string;
  gclid?: string;
  eventSourceUrl?: string;
}

export interface BillingConversionRecorder {
  recordAndQueueConversion(
    ctx: { workspaceId: string; organizationId: string },
    input: Record<string, unknown>
  ): Promise<unknown>;
}

export interface ParsedWebhookEvent {
  ignored: boolean;
  providerEventId: string;
  topUpIdempotencyKey?: string;
  eventType: string;
  organizationId?: string;
  workspaceId?: string;
  creditsToGrant: number;
  billingCycle: BillingCycle;
  purchasedPlanCode?: string;
  isOneTimePack: boolean;
  planCode?: string;
  subscriptionStatus?: SubscriptionStatus;
  amountMinor?: number;
  currency?: SupportedCurrency;
  gstSummary?: IndiaGstInvoiceSummary;
  metadata?: Record<string, string>;
  qualifyingConversion?: boolean;
  conversionAttribution?: BillingConversionAttribution;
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

/**
 * Selects the first Stripe metadata map containing a non-empty organizationId across
 * session/invoice metadata, subscription_details, parent.subscription_details, and line items.
 */
function extractStripeTenantMetadata(obj: Record<string, unknown>): Record<string, unknown> {
  const linesData = asPlainRecord(obj.lines)?.data;
  const firstLine = Array.isArray(linesData) ? asPlainRecord(linesData[0]) : undefined;
  const candidates = [
    asPlainRecord(obj.metadata),
    asPlainRecord(asPlainRecord(obj.subscription_details)?.metadata),
    asPlainRecord(asPlainRecord(asPlainRecord(obj.parent)?.subscription_details)?.metadata),
    asPlainRecord(firstLine?.metadata),
  ];

  for (const candidate of candidates) {
    if (candidate && asString(candidate.organizationId)) {
      return candidate;
    }
  }
  for (const candidate of candidates) {
    if (candidate && Object.keys(candidate).length > 0) {
      return candidate;
    }
  }
  return {};
}

function mapStripeSubscriptionStatus(
  eventType: string,
  obj: Record<string, unknown>
): SubscriptionStatus | undefined {
  switch (eventType) {
    case 'checkout.session.completed':
      return obj.mode === 'subscription' && obj.payment_status === 'paid' ? 'active' : undefined;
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
 * Grants subscription credits strictly on `invoice.paid` and one-time credit packs
 * strictly on `checkout.session.completed` (`mode === 'payment'`, `payment_status === 'paid'`).
 */
export function parseStripeWebhookPayload(rawBody: string): ParsedWebhookEvent {
  const payload = parseWebhookJson(rawBody, 'Stripe');
  const providerEventId = asString(payload.id);
  const eventType = asString(payload.type);
  if (!providerEventId || !eventType) {
    throw new BillingError(400, 'Stripe webhook missing id or type', 'INVALID_PAYLOAD');
  }
  if (!STRIPE_SUPPORTED_EVENTS.has(eventType)) {
    return {
      ignored: true,
      providerEventId,
      eventType,
      creditsToGrant: 0,
      billingCycle: 'monthly',
      isOneTimePack: false,
    };
  }

  const obj = asPlainRecord(asPlainRecord(payload.data)?.object) ?? {};
  const metadata = extractStripeTenantMetadata(obj);
  const organizationId = asString(metadata.organizationId) ?? asString(obj.client_reference_id);
  if (!organizationId) {
    throw new BillingError(400, 'Stripe webhook missing organizationId metadata', 'MISSING_ORG');
  }

  const purchasedPlanCode = asString(metadata.planCode);
  const planDef = getPlanDefinition(purchasedPlanCode);
  const isOneTimePack = Boolean(planDef?.isOneTimeCreditPack);
  const billingCycle = parseBillingCycle(asString(metadata.billingCycle));

  const isCreditGrantingEvent =
    eventType === 'invoice.paid' ||
    (eventType === 'checkout.session.completed' &&
      obj.mode === 'payment' &&
      obj.payment_status === 'paid');
  const creditsToGrant = isCreditGrantingEvent
    ? resolvePlanCreditsOptional(purchasedPlanCode, billingCycle)
    : 0;

  let topUpIdempotencyKey: string | undefined;
  if (isCreditGrantingEvent) {
    const objId = asString(obj.id);
    const paymentIntentId = asString(obj.payment_intent);
    if (eventType === 'invoice.paid') {
      topUpIdempotencyKey = objId
        ? `billing:stripe:invoice:${objId}`
        : paymentIntentId
          ? `billing:stripe:pi:${paymentIntentId}`
          : `billing:stripe:${providerEventId}`;
    } else {
      topUpIdempotencyKey = paymentIntentId
        ? `billing:stripe:pi:${paymentIntentId}`
        : objId
          ? `billing:stripe:session:${objId}`
          : `billing:stripe:${providerEventId}`;
    }
  }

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

  const customerDetails = asPlainRecord(obj.customer_details);
  const qualifyingConversion =
    (eventType === 'checkout.session.completed' && obj.payment_status === 'paid') ||
    eventType === 'invoice.paid';

  return {
    ignored: false,
    providerEventId,
    topUpIdempotencyKey,
    eventType,
    organizationId,
    workspaceId: asString(metadata.workspaceId),
    creditsToGrant,
    billingCycle,
    purchasedPlanCode,
    isOneTimePack,
    planCode: isOneTimePack ? undefined : purchasedPlanCode,
    subscriptionStatus: isOneTimePack ? undefined : mapStripeSubscriptionStatus(eventType, obj),
    amountMinor,
    currency,
    metadata: isOneTimePack && purchasedPlanCode ? { purchasedPlanCode } : undefined,
    qualifyingConversion,
    conversionAttribution: qualifyingConversion
      ? {
          email: asString(customerDetails?.email) ?? asString(obj.customer_email),
          phone: asString(customerDetails?.phone) ?? asString(obj.customer_phone),
          fbp: asString(metadata.fbp),
          fbc: asString(metadata.fbc),
          gclid: asString(metadata.gclid),
          eventSourceUrl: asString(metadata.eventSourceUrl),
        }
      : undefined,
  };
}

/**
 * Parses and normalizes a signature-verified Razorpay webhook payload.
 * Grants credits strictly on `payment.captured` / `subscription.charged` using canonical
 * shared order_id/payment_id idempotency so `order.paid` + `payment.captured` never double-credit.
 */
export function parseRazorpayWebhookPayload(
  rawBody: string,
  eventIdHeader?: string,
  indiaSupplierStateCode?: string
): ParsedWebhookEvent {
  const payload = parseWebhookJson(rawBody, 'Razorpay');
  const eventType = asString(payload.event);
  const bodyPayload = asPlainRecord(payload.payload);
  const paymentEntity = asPlainRecord(asPlainRecord(bodyPayload?.payment)?.entity);
  const orderEntity = asPlainRecord(asPlainRecord(bodyPayload?.order)?.entity);
  const subscriptionEntity = asPlainRecord(asPlainRecord(bodyPayload?.subscription)?.entity);
  const entity = paymentEntity ?? orderEntity ?? subscriptionEntity ?? {};
  const entityId = asString(entity.id);
  const providerEventId =
    asString(eventIdHeader) ??
    asString(payload.id) ??
    (eventType && entityId ? `rzp_${eventType}_${entityId}` : undefined);

  if (!eventType || !providerEventId) {
    throw new BillingError(400, 'Razorpay webhook missing event or event id', 'INVALID_PAYLOAD');
  }

  const mappedSubscriptionStatus = Object.prototype.hasOwnProperty.call(RAZORPAY_STATUS_MAP, eventType)
    ? RAZORPAY_STATUS_MAP[eventType]
    : undefined;
  if (!mappedSubscriptionStatus) {
    return {
      ignored: true,
      providerEventId,
      eventType,
      creditsToGrant: 0,
      billingCycle: 'monthly',
      isOneTimePack: false,
    };
  }

  const noteCandidates = [
    asPlainRecord(paymentEntity?.notes),
    asPlainRecord(orderEntity?.notes),
    asPlainRecord(subscriptionEntity?.notes),
  ];
  const notes =
    noteCandidates.find((c) => c && asString(c.organizationId)) ??
    noteCandidates.find((c) => c && Object.keys(c).length > 0) ??
    {};
  const organizationId = asString(notes.organizationId);
  if (!organizationId) {
    throw new BillingError(400, 'Razorpay webhook missing organizationId note', 'MISSING_ORG');
  }

  const purchasedPlanCode = asString(notes.planCode);
  const catalogPlan = getPlanDefinition(purchasedPlanCode);
  const isOneTimePack = Boolean(catalogPlan?.isOneTimeCreditPack);
  const billingCycle = parseBillingCycle(asString(notes.billingCycle));

  const isCreditGrantingEvent =
    eventType === 'payment.captured' || eventType === 'subscription.charged';
  const creditsToGrant = isCreditGrantingEvent
    ? resolvePlanCreditsOptional(purchasedPlanCode, billingCycle)
    : 0;

  const orderId = asString(paymentEntity?.order_id) ?? asString(orderEntity?.id);
  const paymentId = asString(paymentEntity?.id);
  const topUpIdempotencyKey = orderId
    ? `billing:razorpay:order:${orderId}`
    : paymentId
      ? `billing:razorpay:payment:${paymentId}`
      : `billing:razorpay:${providerEventId}`;

  // Prefer authoritative catalog pricing when planCode is recognized; fall back to note only if absent.
  let gstSummary: IndiaGstInvoiceSummary | undefined;
  const rawBase = asString(notes.baseAmountPaise);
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

  const rawCurrency = asString(entity.currency)?.toUpperCase();
  const currency =
    rawCurrency && SUPPORTED_CURRENCY_SET.has(rawCurrency)
      ? (rawCurrency as SupportedCurrency)
      : undefined;
  const rawAmount = entity.amount;
  const amountMinor =
    typeof rawAmount === 'number' && Number.isInteger(rawAmount) && rawAmount >= 0
      ? rawAmount
      : undefined;

  const qualifyingConversion =
    eventType === 'payment.captured' ||
    eventType === 'order.paid' ||
    eventType === 'subscription.charged';

  return {
    ignored: false,
    providerEventId,
    topUpIdempotencyKey,
    eventType,
    organizationId,
    workspaceId: asString(notes.workspaceId),
    creditsToGrant,
    billingCycle,
    purchasedPlanCode,
    isOneTimePack,
    planCode: isOneTimePack ? undefined : purchasedPlanCode,
    subscriptionStatus: isOneTimePack ? undefined : mappedSubscriptionStatus,
    amountMinor,
    currency,
    gstSummary,
    metadata: isOneTimePack && purchasedPlanCode ? { purchasedPlanCode } : undefined,
    qualifyingConversion,
    conversionAttribution: qualifyingConversion
      ? {
          email: asString(paymentEntity?.email),
          phone: asString(paymentEntity?.contact),
          fbp: asString(notes.fbp),
          fbc: asString(notes.fbc),
          gclid: asString(notes.gclid),
          eventSourceUrl: asString(notes.eventSourceUrl),
        }
      : undefined,
  };
}

/**
 * Best-effort CAPI conversion emission on qualifying paid checkout webhooks carrying `workspaceId`.
 * Never throws so unconfigured or failing conversion pipelines cannot break billing webhooks.
 */
export async function emitBillingWebhookConversion(options: {
  provider: 'stripe' | 'razorpay';
  parsed: ParsedWebhookEvent;
  conversionsService?: BillingConversionRecorder;
}): Promise<boolean> {
  const { provider, parsed, conversionsService } = options;
  if (!conversionsService || !parsed.qualifyingConversion || !parsed.workspaceId || !parsed.organizationId) {
    return false;
  }
  try {
    const attr = parsed.conversionAttribution ?? {};
    await conversionsService.recordAndQueueConversion(
      { workspaceId: parsed.workspaceId, organizationId: parsed.organizationId },
      {
        idempotencyKey: `capi:${parsed.topUpIdempotencyKey ?? `billing:${provider}:${parsed.providerEventId}`}`,
        source: 'checkout_payment',
        eventName: 'Purchase',
        ...(parsed.amountMinor !== undefined ? { valueMinor: parsed.amountMinor } : {}),
        ...(parsed.currency ? { currency: parsed.currency } : {}),
        ...(attr.email ? { email: attr.email } : {}),
        ...(attr.phone ? { phone: attr.phone } : {}),
        ...(attr.fbp ? { fbp: attr.fbp } : {}),
        ...(attr.fbc ? { fbc: attr.fbc } : {}),
        ...(attr.gclid ? { gclid: attr.gclid } : {}),
        ...(attr.eventSourceUrl ? { eventSourceUrl: attr.eventSourceUrl } : {}),
      }
    );
    return true;
  } catch {
    return false;
  }
}
