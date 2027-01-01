import { createHmac, timingSafeEqual } from 'node:crypto';
import type { SupportedCurrency } from '@intellivia/shared';
import {
  BillingError,
  INDIA_SAAS_SAC_CODE,
  type IndiaGstInvoiceSummary,
} from './gst-invoice.js';

const HEX_SHA256_REGEX = /^[0-9a-fA-F]{64}$/;
const DEFAULT_STRIPE_TOLERANCE_SECONDS = 300;

export type BillingCycle = 'monthly' | 'annual';

export interface PlanDefinition {
  code: string;
  name: string;
  creditsPerMonth: number;
  isOneTimeCreditPack: boolean;
  /** Base prices in minor currency units (ex-tax for Stripe Tax / ex-GST paise for India). */
  monthlyAmountMinor: Record<SupportedCurrency, number>;
}

export const PLAN_CATALOG: Record<string, PlanDefinition> = {
  starter: {
    code: 'starter',
    name: 'Starter Studio',
    creditsPerMonth: 1000,
    isOneTimeCreditPack: false,
    monthlyAmountMinor: {
      GBP: 4900,
      USD: 5900,
      EUR: 5500,
      CAD: 7900,
      AUD: 8900,
      NZD: 9900,
      INR: 399900,
    },
  },
  growth: {
    code: 'growth',
    name: 'Growth Studio',
    creditsPerMonth: 3500,
    isOneTimeCreditPack: false,
    monthlyAmountMinor: {
      GBP: 12900,
      USD: 14900,
      EUR: 13900,
      CAD: 19900,
      AUD: 22900,
      NZD: 24900,
      INR: 999900,
    },
  },
  scale: {
    code: 'scale',
    name: 'Scale Agency',
    creditsPerMonth: 10000,
    isOneTimeCreditPack: false,
    monthlyAmountMinor: {
      GBP: 29900,
      USD: 34900,
      EUR: 32900,
      CAD: 46900,
      AUD: 52900,
      NZD: 56900,
      INR: 2499900,
    },
  },
  credit_pack_1000: {
    code: 'credit_pack_1000',
    name: '1,000 Credit Top-Up Pack',
    creditsPerMonth: 1000,
    isOneTimeCreditPack: true,
    monthlyAmountMinor: {
      GBP: 2500,
      USD: 2900,
      EUR: 2700,
      CAD: 3900,
      AUD: 4500,
      NZD: 4900,
      INR: 199900,
    },
  },
};

export interface StripeCheckoutRequest {
  organizationId: string;
  planCode: string;
  planName: string;
  billingCycle: BillingCycle;
  isOneTime: boolean;
  currency: SupportedCurrency;
  unitAmountMinor: number;
  credits: number;
  vatNumber?: string;
  successUrl: string;
  cancelUrl: string;
}

export interface RazorpayOrderRequest {
  organizationId: string;
  planCode: string;
  billingCycle: BillingCycle;
  credits: number;
  gstSummary: IndiaGstInvoiceSummary;
  receipt: string;
}

export interface PaymentGatewayAdapters {
  createStripeCheckoutSession(params: StripeCheckoutRequest): Promise<{ sessionId: string; url: string }>;
  createRazorpayOrder(params: RazorpayOrderRequest): Promise<{ orderId: string; url?: string }>;
}

export const ONE_TIME_PACK_CODES: string[] = Object.values(PLAN_CATALOG)
  .filter((plan) => plan.isOneTimeCreditPack)
  .map((plan) => plan.code);

/**
 * Prototype-safe lookup in PLAN_CATALOG.
 */
export function getPlanDefinition(planCode: string | undefined): PlanDefinition | undefined {
  if (!planCode || !Object.prototype.hasOwnProperty.call(PLAN_CATALOG, planCode)) {
    return undefined;
  }
  return PLAN_CATALOG[planCode];
}

export function resolvePlanQuote(
  planCode: string,
  billingCycle: BillingCycle,
  currency: SupportedCurrency
): { plan: PlanDefinition; baseAmountMinor: number; creditsGranted: number } {
  const plan = getPlanDefinition(planCode);
  if (!plan) {
    throw new BillingError(400, `Unknown billing plan: ${planCode}`, 'UNKNOWN_PLAN');
  }
  const priceMultiplier = !plan.isOneTimeCreditPack && billingCycle === 'annual' ? 10 : 1;
  const creditMultiplier = !plan.isOneTimeCreditPack && billingCycle === 'annual' ? 12 : 1;
  return {
    plan,
    baseAmountMinor: plan.monthlyAmountMinor[currency] * priceMultiplier,
    creditsGranted: plan.creditsPerMonth * creditMultiplier,
  };
}

export function resolvePlanCreditsOptional(
  planCode: string | undefined,
  billingCycle: BillingCycle
): number {
  const plan = getPlanDefinition(planCode);
  if (!plan) return 0;
  const creditMultiplier = !plan.isOneTimeCreditPack && billingCycle === 'annual' ? 12 : 1;
  return plan.creditsPerMonth * creditMultiplier;
}

function safeCompareHexDigests(expectedHex: string, candidateHex: string): boolean {
  if (!HEX_SHA256_REGEX.test(expectedHex) || !HEX_SHA256_REGEX.test(candidateHex)) {
    return false;
  }
  const expected = Buffer.from(expectedHex.toLowerCase(), 'hex');
  const candidate = Buffer.from(candidateHex.toLowerCase(), 'hex');
  if (expected.length !== candidate.length) {
    return false;
  }
  return timingSafeEqual(expected, candidate);
}

/**
 * Strictly verifies a Stripe webhook `Stripe-Signature` header (HMAC-SHA256 + timestamp tolerance).
 */
export function verifyStripeWebhookSignature(params: {
  rawBody: string;
  signatureHeader: string | undefined;
  secret: string | undefined;
  toleranceSeconds?: number;
  nowEpochSeconds?: number;
}): boolean {
  if (!params.secret || !params.signatureHeader) {
    return false;
  }

  let timestampRaw: string | undefined;
  const v1Signatures: string[] = [];
  for (const part of params.signatureHeader.split(',')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex === -1) continue;
    const key = part.slice(0, eqIndex).trim();
    const value = part.slice(eqIndex + 1).trim();
    if (key === 't') {
      timestampRaw = value;
    } else if (key === 'v1' && value.length > 0) {
      v1Signatures.push(value);
    }
  }

  if (!timestampRaw || !/^\d+$/.test(timestampRaw) || v1Signatures.length === 0) {
    return false;
  }

  const timestamp = Number.parseInt(timestampRaw, 10);
  const nowEpoch = params.nowEpochSeconds ?? Math.floor(Date.now() / 1000);
  const tolerance = params.toleranceSeconds ?? DEFAULT_STRIPE_TOLERANCE_SECONDS;
  if (Math.abs(nowEpoch - timestamp) > tolerance) {
    return false;
  }

  const expectedHex = createHmac('sha256', params.secret)
    .update(`${timestampRaw}.${params.rawBody}`)
    .digest('hex');

  return v1Signatures.some((candidate) => safeCompareHexDigests(expectedHex, candidate));
}

/**
 * Strictly verifies a Razorpay webhook `X-Razorpay-Signature` header via HMAC-SHA256.
 */
export function verifyRazorpayWebhookSignature(params: {
  rawBody: string;
  signatureHeader: string | undefined;
  secret: string | undefined;
}): boolean {
  if (!params.secret || !params.signatureHeader) {
    return false;
  }
  const expectedHex = createHmac('sha256', params.secret)
    .update(params.rawBody)
    .digest('hex');
  return safeCompareHexDigests(expectedHex, params.signatureHeader.trim());
}

/**
 * Default Node 20 fetch-based Stripe and Razorpay REST adapters.
 * Fail closed with 503 if credentials are not configured.
 */
export function createDefaultGatewayAdapters(opts: {
  stripeSecretKey?: string;
  razorpayKeyId?: string;
  razorpayKeySecret?: string;
}): PaymentGatewayAdapters {
  return {
    async createStripeCheckoutSession(params) {
      if (!opts.stripeSecretKey) {
        throw new BillingError(503, 'Stripe API credentials are not configured', 'GATEWAY_UNCONFIGURED');
      }
      const body = new URLSearchParams({
        mode: params.isOneTime ? 'payment' : 'subscription',
        success_url: params.successUrl,
        cancel_url: params.cancelUrl,
        client_reference_id: params.organizationId,
        'automatic_tax[enabled]': 'true',
        'line_items[0][quantity]': '1',
        'line_items[0][price_data][currency]': params.currency.toLowerCase(),
        'line_items[0][price_data][unit_amount]': String(params.unitAmountMinor),
        'line_items[0][price_data][product_data][name]': params.planName,
        'metadata[organizationId]': params.organizationId,
        'metadata[planCode]': params.planCode,
        'metadata[billingCycle]': params.billingCycle,
      });
      if (!params.isOneTime) {
        body.set(
          'line_items[0][price_data][recurring][interval]',
          params.billingCycle === 'annual' ? 'year' : 'month'
        );
        body.set('subscription_data[metadata][organizationId]', params.organizationId);
        body.set('subscription_data[metadata][planCode]', params.planCode);
        body.set('subscription_data[metadata][billingCycle]', params.billingCycle);
        if (params.vatNumber) {
          body.set('subscription_data[metadata][vatNumber]', params.vatNumber);
        }
      }
      if (params.vatNumber) {
        body.set('metadata[vatNumber]', params.vatNumber);
      }

      const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${opts.stripeSecretKey}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        throw new BillingError(502, `Stripe checkout session creation failed (${res.status})`, 'GATEWAY_ERROR');
      }
      const json = (await res.json()) as { id?: string; url?: string };
      if (!json.id || !json.url) {
        throw new BillingError(502, 'Stripe returned an incomplete checkout session response', 'GATEWAY_ERROR');
      }
      return { sessionId: json.id, url: json.url };
    },

    async createRazorpayOrder(params) {
      if (!opts.razorpayKeyId || !opts.razorpayKeySecret) {
        throw new BillingError(503, 'Razorpay API credentials are not configured', 'GATEWAY_UNCONFIGURED');
      }
      const authHeader = Buffer.from(`${opts.razorpayKeyId}:${opts.razorpayKeySecret}`).toString('base64');
      const res = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${authHeader}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: params.gstSummary.totalPaise,
          currency: 'INR',
          receipt: params.receipt,
          notes: {
            organizationId: params.organizationId,
            planCode: params.planCode,
            billingCycle: params.billingCycle,
            sacCode: INDIA_SAAS_SAC_CODE,
            baseAmountPaise: String(params.gstSummary.baseAmountPaise),
            gstAmountPaise: String(params.gstSummary.gstAmountPaise),
            ...(params.gstSummary.gstin ? { gstin: params.gstSummary.gstin } : {}),
          },
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        throw new BillingError(502, `Razorpay order creation failed (${res.status})`, 'GATEWAY_ERROR');
      }
      const json = (await res.json()) as { id?: string };
      if (!json.id) {
        throw new BillingError(502, 'Razorpay returned an incomplete order response', 'GATEWAY_ERROR');
      }
      return { orderId: json.id };
    },
  };
}
