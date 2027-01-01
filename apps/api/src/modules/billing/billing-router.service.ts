import {
  BillingSummarySchema,
  CheckoutSessionInputSchema,
  getRegulationProfile,
  type BillingSummary,
  type CheckoutSessionInput,
  type PaymentGatewayType,
  type SupportedCurrency,
  type TargetCountry,
} from '@intellivia/shared';
import { CreditLedgerService } from './credit-ledger.service.js';
import {
  BillingError,
  INDIA_GST_RATE,
  INDIA_SAAS_SAC_CODE,
  buildIndiaGstInvoiceSummary,
  type IndiaGstInvoiceSummary,
} from './gst-invoice.js';
import {
  InMemoryBillingStore,
  MongoBillingStore,
  type BillingStore,
} from './billing.store.js';
import {
  PLAN_CATALOG,
  createDefaultGatewayAdapters,
  resolvePlanQuote,
  verifyRazorpayWebhookSignature,
  verifyStripeWebhookSignature,
  type BillingCycle,
  type PaymentGatewayAdapters,
  type PlanDefinition,
  type RazorpayOrderRequest,
  type StripeCheckoutRequest,
} from './billing.providers.js';
import {
  emitBillingWebhookConversion,
  parseRazorpayWebhookPayload,
  parseStripeWebhookPayload,
  type BillingConversionRecorder,
  type ParsedWebhookEvent,
} from './billing.webhooks.js';

export {
  BillingError,
  INDIA_GST_RATE,
  INDIA_SAAS_SAC_CODE,
  InMemoryBillingStore,
  MongoBillingStore,
  PLAN_CATALOG,
  buildIndiaGstInvoiceSummary,
  createDefaultGatewayAdapters,
  verifyRazorpayWebhookSignature,
  verifyStripeWebhookSignature,
  type BillingCycle,
  type BillingStore,
  type IndiaGstInvoiceSummary,
  type PaymentGatewayAdapters,
  type PlanDefinition,
  type RazorpayOrderRequest,
  type StripeCheckoutRequest,
};

export interface CheckoutSessionResult {
  gateway: PaymentGatewayType;
  providerReferenceId: string;
  checkoutUrl?: string;
  currency: SupportedCurrency;
  baseAmountMinor: number;
  totalAmountMinor: number;
  creditsGranted: number;
  planCode: string;
  billingCycle: BillingCycle;
  taxSystem: 'stripe_tax' | 'india_gst';
  gstSummary?: IndiaGstInvoiceSummary;
}

export interface WebhookProcessResult {
  received: true;
  duplicate: boolean;
  ignored?: boolean;
  provider: PaymentGatewayType;
  providerEventId: string;
  creditsGranted: number;
}

export interface BillingRouterOptions {
  billingStore?: BillingStore;
  creditLedger?: CreditLedgerService;
  stripeSecretKey?: string;
  stripeWebhookSecret?: string;
  razorpayKeyId?: string;
  razorpayKeySecret?: string;
  razorpayWebhookSecret?: string;
  indiaSupplierStateCode?: string;
  webBaseUrl?: string;
  adapters?: Partial<PaymentGatewayAdapters>;
  conversionsService?: BillingConversionRecorder;
  now?: () => Date;
}

/**
 * Selects the regional payment gateway from the shared 7-country compliance matrix.
 * India routes to Razorpay (18% GST SAC 998314); UK/US/EU/CA/AU/NZ route to Stripe.
 */
export function selectPaymentGateway(country: TargetCountry): PaymentGatewayType {
  return getRegulationProfile(country).paymentGateway;
}

export class BillingRouterService {
  private readonly billingStore: BillingStore;
  private readonly creditLedger: CreditLedgerService;
  private readonly stripeWebhookSecret?: string;
  private readonly razorpayWebhookSecret?: string;
  private readonly indiaSupplierStateCode?: string;
  private readonly webBaseUrl: string;
  private readonly allowedOrigin: string;
  private readonly adapters: PaymentGatewayAdapters;
  private readonly conversionsService?: BillingConversionRecorder;
  private readonly now: () => Date;

  constructor(options: BillingRouterOptions = {}) {
    this.billingStore = options.billingStore ?? new MongoBillingStore();
    this.creditLedger = options.creditLedger ?? new CreditLedgerService();
    this.stripeWebhookSecret = options.stripeWebhookSecret;
    this.razorpayWebhookSecret = options.razorpayWebhookSecret;
    this.indiaSupplierStateCode = options.indiaSupplierStateCode;
    this.webBaseUrl = (options.webBaseUrl ?? 'https://app.intelliviaai.com').replace(/\/+$/, '');
    this.allowedOrigin = new URL(this.webBaseUrl).origin;
    const defaults = createDefaultGatewayAdapters({
      stripeSecretKey: options.stripeSecretKey,
      razorpayKeyId: options.razorpayKeyId,
      razorpayKeySecret: options.razorpayKeySecret,
    });
    this.adapters = {
      createStripeCheckoutSession:
        options.adapters?.createStripeCheckoutSession ?? defaults.createStripeCheckoutSession,
      createRazorpayOrder: options.adapters?.createRazorpayOrder ?? defaults.createRazorpayOrder,
    };
    this.conversionsService = options.conversionsService;
    this.now = options.now ?? (() => new Date());
  }

  private resolveRedirectUrl(candidate: string | undefined, status: 'success' | 'canceled'): string {
    if (!candidate) {
      return `${this.webBaseUrl}/billing?status=${status}`;
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(candidate);
    } catch {
      throw new BillingError(400, `Invalid ${status} redirect URL`, 'INVALID_REDIRECT_URL');
    }
    if (parsedUrl.origin !== this.allowedOrigin) {
      throw new BillingError(
        400,
        `Checkout redirect URL must match application origin ${this.allowedOrigin}`,
        'EXTERNAL_REDIRECT_URL'
      );
    }
    return parsedUrl.toString();
  }

  async getBillingSummary(organizationId: string): Promise<BillingSummary> {
    const org = await this.billingStore.findOrganization(organizationId);
    if (!org) {
      throw new BillingError(404, 'Organization not found', 'ORG_NOT_FOUND');
    }
    const [creditBalance, latestEvent] = await Promise.all([
      this.creditLedger.getBalance(organizationId),
      this.billingStore.findLatestSubscriptionEvent(organizationId),
    ]);

    return BillingSummarySchema.parse({
      organizationId: org.id,
      gateway: selectPaymentGateway(org.billingCountry),
      currency: org.primaryCurrency,
      creditBalance,
      planCode: latestEvent?.planCode ?? 'free',
      subscriptionStatus: latestEvent?.subscriptionStatus ?? 'inactive',
    });
  }

  async createCheckoutSession(input: CheckoutSessionInput): Promise<CheckoutSessionResult> {
    const parsed = CheckoutSessionInputSchema.parse(input);
    const org = await this.billingStore.findOrganization(parsed.organizationId);
    if (!org) {
      throw new BillingError(404, 'Organization not found', 'ORG_NOT_FOUND');
    }
    if (org.status !== 'active') {
      throw new BillingError(403, 'Organization is not active', 'ORG_INACTIVE');
    }
    if (parsed.country !== org.billingCountry) {
      throw new BillingError(
        400,
        `Checkout country ${parsed.country} does not match organization billing country ${org.billingCountry}`,
        'BILLING_COUNTRY_MISMATCH'
      );
    }

    const successUrl = this.resolveRedirectUrl(parsed.successUrl, 'success');
    const cancelUrl = this.resolveRedirectUrl(parsed.cancelUrl, 'canceled');
    const profile = getRegulationProfile(org.billingCountry);
    const gateway = selectPaymentGateway(org.billingCountry);
    const { plan, baseAmountMinor, creditsGranted } = resolvePlanQuote(
      parsed.planCode,
      parsed.billingCycle,
      profile.currency
    );

    if (gateway === 'razorpay') {
      const gstSummary = buildIndiaGstInvoiceSummary(baseAmountMinor, parsed.gstin, {
        supplierStateCode: this.indiaSupplierStateCode,
      });
      const receipt = `iv_${parsed.organizationId.slice(-8)}_${Date.now().toString(36)}`.slice(0, 40);
      const order = await this.adapters.createRazorpayOrder({
        organizationId: parsed.organizationId,
        planCode: plan.code,
        billingCycle: parsed.billingCycle,
        credits: creditsGranted,
        gstSummary,
        receipt,
      });
      return {
        gateway: 'razorpay',
        providerReferenceId: order.orderId,
        checkoutUrl: order.url,
        currency: 'INR',
        baseAmountMinor,
        totalAmountMinor: gstSummary.totalPaise,
        creditsGranted,
        planCode: plan.code,
        billingCycle: parsed.billingCycle,
        taxSystem: 'india_gst',
        gstSummary,
      };
    }

    const session = await this.adapters.createStripeCheckoutSession({
      organizationId: parsed.organizationId,
      planCode: plan.code,
      planName: plan.name,
      billingCycle: parsed.billingCycle,
      isOneTime: plan.isOneTimeCreditPack,
      currency: profile.currency,
      unitAmountMinor: baseAmountMinor,
      credits: creditsGranted,
      vatNumber: parsed.vatNumber,
      successUrl,
      cancelUrl,
    });
    return {
      gateway: 'stripe',
      providerReferenceId: session.sessionId,
      checkoutUrl: session.url,
      currency: profile.currency,
      baseAmountMinor,
      totalAmountMinor: baseAmountMinor,
      creditsGranted,
      planCode: plan.code,
      billingCycle: parsed.billingCycle,
      taxSystem: 'stripe_tax',
    };
  }

  private async persistAndGrant(
    provider: PaymentGatewayType,
    parsed: ParsedWebhookEvent
  ): Promise<WebhookProcessResult> {
    if (parsed.ignored || !parsed.organizationId) {
      return {
        received: true,
        duplicate: false,
        ignored: true,
        provider,
        providerEventId: parsed.providerEventId,
        creditsGranted: 0,
      };
    }

    const org = await this.billingStore.findOrganization(parsed.organizationId);
    if (!org) {
      throw new BillingError(404, 'Organization not found for billing event', 'ORG_NOT_FOUND');
    }

    if (parsed.creditsToGrant > 0) {
      const expectedCurrency: SupportedCurrency = provider === 'razorpay' ? 'INR' : org.primaryCurrency;
      if (parsed.currency !== expectedCurrency) {
        throw new BillingError(
          400,
          `Webhook currency ${parsed.currency ?? 'missing'} does not match expected ${expectedCurrency}`,
          'WEBHOOK_CURRENCY_MISMATCH'
        );
      }
      if (parsed.purchasedPlanCode) {
        const expectedBaseMinor = resolvePlanQuote(
          parsed.purchasedPlanCode,
          parsed.billingCycle,
          expectedCurrency
        ).baseAmountMinor;
        if (parsed.amountMinor === undefined || parsed.amountMinor < expectedBaseMinor) {
          throw new BillingError(
            400,
            `Webhook amount ${parsed.amountMinor ?? 'missing'} is below required base amount ${expectedBaseMinor}`,
            'WEBHOOK_AMOUNT_MISMATCH'
          );
        }
      }
    }

    const recorded = await this.billingStore.recordEventOnce({
      organizationId: parsed.organizationId,
      workspaceId: parsed.workspaceId,
      provider,
      providerEventId: parsed.providerEventId,
      eventType: parsed.eventType,
      status: 'processed',
      amountMinor: parsed.amountMinor,
      currency: parsed.currency,
      creditsGranted: parsed.creditsToGrant,
      planCode: parsed.planCode,
      subscriptionStatus: parsed.subscriptionStatus,
      gstin: parsed.gstSummary?.gstin,
      sacCode: parsed.gstSummary?.sacCode,
      gstAmountPaise: parsed.gstSummary?.gstAmountPaise,
      totalPaise: parsed.gstSummary?.totalPaise,
      metadata: parsed.metadata,
      processedAt: this.now(),
    });

    if (!recorded.inserted) {
      return {
        received: true,
        duplicate: true,
        provider,
        providerEventId: parsed.providerEventId,
        creditsGranted: 0,
      };
    }

    if (parsed.creditsToGrant > 0) {
      const grantKey =
        parsed.topUpIdempotencyKey ?? `billing:${provider}:${parsed.providerEventId}`;
      try {
        const grant = await this.creditLedger.grantCredits({
          organizationId: parsed.organizationId,
          workspaceId: parsed.workspaceId,
          idempotencyKey: grantKey,
          amount: parsed.creditsToGrant,
          provider,
          providerEventId: parsed.providerEventId,
        });
        if (!grant.idempotentReplay) {
          await emitBillingWebhookConversion({
            provider,
            parsed,
            conversionsService: this.conversionsService,
          });
        }
        return {
          received: true,
          duplicate: grant.idempotentReplay,
          provider,
          providerEventId: parsed.providerEventId,
          creditsGranted: grant.creditsGranted,
        };
      } catch (err) {
        const balanceUpdated =
          typeof err === 'object' &&
          err !== null &&
          (err as { balanceUpdated?: unknown }).balanceUpdated === true;
        if (!balanceUpdated) {
          await this.billingStore.deleteEventByProviderEventId(parsed.providerEventId);
        }
        throw err;
      }
    }

    await emitBillingWebhookConversion({
      provider,
      parsed,
      conversionsService: this.conversionsService,
    });

    return {
      received: true,
      duplicate: false,
      provider,
      providerEventId: parsed.providerEventId,
      creditsGranted: 0,
    };
  }

  async handleStripeWebhook(
    rawBody: string,
    signatureHeader: string | undefined
  ): Promise<WebhookProcessResult> {
    if (!this.stripeWebhookSecret) {
      throw new BillingError(503, 'Stripe webhook secret is not configured', 'WEBHOOK_UNCONFIGURED');
    }
    const valid = verifyStripeWebhookSignature({
      rawBody,
      signatureHeader,
      secret: this.stripeWebhookSecret,
      nowEpochSeconds: Math.floor(this.now().getTime() / 1000),
    });
    if (!valid) {
      throw new BillingError(401, 'Invalid Stripe webhook signature', 'INVALID_SIGNATURE');
    }
    return this.persistAndGrant('stripe', parseStripeWebhookPayload(rawBody));
  }

  async handleRazorpayWebhook(
    rawBody: string,
    signatureHeader: string | undefined,
    eventIdHeader?: string
  ): Promise<WebhookProcessResult> {
    if (!this.razorpayWebhookSecret) {
      throw new BillingError(503, 'Razorpay webhook secret is not configured', 'WEBHOOK_UNCONFIGURED');
    }
    const valid = verifyRazorpayWebhookSignature({
      rawBody,
      signatureHeader,
      secret: this.razorpayWebhookSecret,
    });
    if (!valid) {
      throw new BillingError(401, 'Invalid Razorpay webhook signature', 'INVALID_SIGNATURE');
    }
    return this.persistAndGrant(
      'razorpay',
      parseRazorpayWebhookPayload(rawBody, eventIdHeader, this.indiaSupplierStateCode)
    );
  }
}
