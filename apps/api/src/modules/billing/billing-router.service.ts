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
import type { SubscriptionStatus } from '../../models/billing-event.model.js';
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
  parseRazorpayWebhookPayload,
  parseStripeWebhookPayload,
} from './billing.webhooks.js';

export {
  BillingError,
  INDIA_GST_RATE,
  INDIA_SAAS_SAC_CODE,
  InMemoryBillingStore,
  MongoBillingStore,
  PLAN_CATALOG,
  buildIndiaGstInvoiceSummary,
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
  private readonly adapters: PaymentGatewayAdapters;
  private readonly now: () => Date;

  constructor(options: BillingRouterOptions = {}) {
    this.billingStore = options.billingStore ?? new MongoBillingStore();
    this.creditLedger = options.creditLedger ?? new CreditLedgerService();
    this.stripeWebhookSecret = options.stripeWebhookSecret;
    this.razorpayWebhookSecret = options.razorpayWebhookSecret;
    this.indiaSupplierStateCode = options.indiaSupplierStateCode;
    this.webBaseUrl = (options.webBaseUrl ?? 'https://app.intelliviaai.com').replace(/\/+$/, '');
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
    this.now = options.now ?? (() => new Date());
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

    const profile = getRegulationProfile(parsed.country);
    const gateway = selectPaymentGateway(parsed.country);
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
      successUrl: parsed.successUrl ?? `${this.webBaseUrl}/settings/billing?status=success`,
      cancelUrl: parsed.cancelUrl ?? `${this.webBaseUrl}/settings/billing?status=canceled`,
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

  private async persistAndGrant(params: {
    provider: PaymentGatewayType;
    providerEventId: string;
    eventType: string;
    organizationId: string;
    workspaceId?: string;
    creditsToGrant: number;
    planCode?: string;
    subscriptionStatus?: SubscriptionStatus;
    amountMinor?: number;
    currency?: SupportedCurrency;
    gstSummary?: IndiaGstInvoiceSummary;
  }): Promise<WebhookProcessResult> {
    const org = await this.billingStore.findOrganization(params.organizationId);
    if (!org) {
      throw new BillingError(404, 'Organization not found for billing event', 'ORG_NOT_FOUND');
    }

    const recorded = await this.billingStore.recordEventOnce({
      organizationId: params.organizationId,
      workspaceId: params.workspaceId,
      provider: params.provider,
      providerEventId: params.providerEventId,
      eventType: params.eventType,
      status: 'processed',
      amountMinor: params.amountMinor,
      currency: params.currency,
      creditsGranted: params.creditsToGrant,
      planCode: params.planCode,
      subscriptionStatus: params.subscriptionStatus,
      gstin: params.gstSummary?.gstin,
      sacCode: params.gstSummary?.sacCode,
      gstAmountPaise: params.gstSummary?.gstAmountPaise,
      totalPaise: params.gstSummary?.totalPaise,
      processedAt: this.now(),
    });

    if (!recorded.inserted) {
      return {
        received: true,
        duplicate: true,
        provider: params.provider,
        providerEventId: params.providerEventId,
        creditsGranted: 0,
      };
    }

    if (params.creditsToGrant > 0) {
      try {
        const grant = await this.creditLedger.grantCredits({
          organizationId: params.organizationId,
          workspaceId: params.workspaceId,
          idempotencyKey: `billing:${params.provider}:${params.providerEventId}`,
          amount: params.creditsToGrant,
          provider: params.provider,
          providerEventId: params.providerEventId,
        });
        return {
          received: true,
          duplicate: grant.idempotentReplay,
          provider: params.provider,
          providerEventId: params.providerEventId,
          creditsGranted: grant.creditsGranted,
        };
      } catch (err) {
        await this.billingStore.deleteEventByProviderEventId(params.providerEventId);
        throw err;
      }
    }

    return {
      received: true,
      duplicate: false,
      provider: params.provider,
      providerEventId: params.providerEventId,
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

    const parsed = parseStripeWebhookPayload(rawBody);
    if (parsed.ignored || !parsed.organizationId) {
      return {
        received: true,
        duplicate: false,
        ignored: true,
        provider: 'stripe',
        providerEventId: parsed.providerEventId,
        creditsGranted: 0,
      };
    }

    return this.persistAndGrant({
      provider: 'stripe',
      providerEventId: parsed.providerEventId,
      eventType: parsed.eventType,
      organizationId: parsed.organizationId,
      workspaceId: parsed.workspaceId,
      creditsToGrant: parsed.creditsToGrant,
      planCode: parsed.planCode,
      subscriptionStatus: parsed.subscriptionStatus,
      amountMinor: parsed.amountMinor,
      currency: parsed.currency,
    });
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

    const parsed = parseRazorpayWebhookPayload(rawBody, eventIdHeader, this.indiaSupplierStateCode);
    if (parsed.ignored || !parsed.organizationId) {
      return {
        received: true,
        duplicate: false,
        ignored: true,
        provider: 'razorpay',
        providerEventId: parsed.providerEventId,
        creditsGranted: 0,
      };
    }

    return this.persistAndGrant({
      provider: 'razorpay',
      providerEventId: parsed.providerEventId,
      eventType: parsed.eventType,
      organizationId: parsed.organizationId,
      workspaceId: parsed.workspaceId,
      creditsToGrant: parsed.creditsToGrant,
      planCode: parsed.planCode,
      subscriptionStatus: parsed.subscriptionStatus,
      amountMinor: parsed.amountMinor,
      currency: parsed.currency,
      gstSummary: parsed.gstSummary,
    });
  }
}
