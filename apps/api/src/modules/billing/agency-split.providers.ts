import type { SupportedCurrency } from '@intellivia/shared';
import { AgencySplitError } from './agency-split.types.js';
import type { IndiaGstInvoiceSummary } from './gst-invoice.js';

const PROVIDER_TIMEOUT_MS = 15_000;

function isTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return true;
  return /timed?\s*out|aborted/i.test(err.message);
}

async function fetchJsonWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  providerLabel: string
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
  } catch (err) {
    if (isTimeoutError(err)) {
      throw new AgencySplitError(504, `${providerLabel} request timed out`, 'PROVIDER_TIMEOUT');
    }
    throw new AgencySplitError(
      502,
      `${providerLabel} request failed: ${err instanceof Error ? err.message : 'unknown error'}`,
      'PROVIDER_UNREACHABLE'
    );
  }

  let data: Record<string, unknown> = {};
  try {
    data = (await response.json()) as Record<string, unknown>;
  } catch {
    data = {};
  }

  if (!response.ok) {
    throw new AgencySplitError(
      response.status === 504 ? 504 : 502,
      `${providerLabel} returned HTTP ${response.status}`,
      response.status === 504 ? 'PROVIDER_TIMEOUT' : 'PROVIDER_ERROR'
    );
  }

  return data;
}

export async function createStripeConnectCheckout(options: {
  stripeSecretKey?: string;
  fetchImpl: typeof fetch;
  destinationAccountId: string;
  currency: SupportedCurrency;
  totalAmountMinor: number;
  platformFeeMinor: number;
  description: string;
  customerEmail?: string;
  successUrl: string;
  cancelUrl: string;
  idempotencyKey?: string;
}): Promise<{ providerReferenceId: string; checkoutUrl?: string }> {
  if (!options.stripeSecretKey?.trim()) {
    throw new AgencySplitError(503, 'Stripe Connect is not configured', 'STRIPE_UNCONFIGURED');
  }

  const form = new URLSearchParams({
    mode: 'payment',
    success_url: options.successUrl,
    cancel_url: options.cancelUrl,
    'automatic_tax[enabled]': 'true',
    'line_items[0][price_data][currency]': options.currency.toLowerCase(),
    'line_items[0][price_data][unit_amount]': String(options.totalAmountMinor),
    'line_items[0][price_data][product_data][name]': options.description,
    'line_items[0][quantity]': '1',
    'payment_intent_data[application_fee_amount]': String(options.platformFeeMinor),
    'payment_intent_data[transfer_data][destination]': options.destinationAccountId,
  });
  if (options.customerEmail) {
    form.set('customer_email', options.customerEmail);
  }

  const headers: Record<string, string> = {
    authorization: `Bearer ${options.stripeSecretKey.trim()}`,
    'content-type': 'application/x-www-form-urlencoded',
  };
  if (options.idempotencyKey) {
    headers['idempotency-key'] = options.idempotencyKey;
  }

  const data = await fetchJsonWithTimeout(
    options.fetchImpl,
    'https://api.stripe.com/v1/checkout/sessions',
    { method: 'POST', headers, body: form.toString() },
    'Stripe Connect'
  );
  if (typeof data.id !== 'string' || !data.id.trim()) {
    throw new AgencySplitError(502, 'Stripe Connect did not return a checkout session ID', 'PROVIDER_ERROR');
  }
  return {
    providerReferenceId: data.id,
    checkoutUrl: typeof data.url === 'string' ? data.url : undefined,
  };
}

export async function createRazorpayRouteOrder(options: {
  razorpayKeyId?: string;
  razorpayKeySecret?: string;
  fetchImpl: typeof fetch;
  linkedAccountId: string;
  merchantNetMinor: number;
  platformFeeMinor: number;
  description: string;
  gstSummary: IndiaGstInvoiceSummary;
  receiptId: string;
}): Promise<{ providerReferenceId: string }> {
  const keyId = options.razorpayKeyId?.trim();
  const keySecret = options.razorpayKeySecret?.trim();
  if (!keyId || !keySecret) {
    throw new AgencySplitError(503, 'Razorpay Route is not configured', 'RAZORPAY_UNCONFIGURED');
  }

  const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
  const data = await fetchJsonWithTimeout(
    options.fetchImpl,
    'https://api.razorpay.com/v1/orders',
    {
      method: 'POST',
      headers: {
        authorization: `Basic ${auth}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        amount: options.gstSummary.totalPaise,
        currency: 'INR',
        receipt: options.receiptId.slice(0, 40),
        notes: {
          description: options.description.slice(0, 200),
          sacCode: options.gstSummary.sacCode,
          platformFeePaise: String(options.platformFeeMinor),
        },
        transfers: [
          {
            account: options.linkedAccountId,
            amount: options.merchantNetMinor,
            currency: 'INR',
          },
        ],
      }),
    },
    'Razorpay Route'
  );
  if (typeof data.id !== 'string' || !data.id.trim()) {
    throw new AgencySplitError(502, 'Razorpay Route did not return an order ID', 'PROVIDER_ERROR');
  }
  return { providerReferenceId: data.id };
}
