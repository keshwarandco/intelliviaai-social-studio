import {
  AgencyConnectedAccountCreateSchema,
  AgencySplitCheckoutSchema,
  splitAgencyFeeMinor,
} from '@intellivia/shared';
import { InMemoryAgencySplitStore } from './agency-split.memory-store.js';
import {
  createRazorpayRouteOrder,
  createStripeConnectCheckout,
} from './agency-split.providers.js';
import { MongoAgencySplitStore } from './agency-split.store.js';
import {
  AgencySplitError,
  toPublicAgencyAccount,
  type AgencySplitCheckoutSummary,
  type AgencySplitStore,
  type PublicAgencyPayoutAccount,
} from './agency-split.types.js';
import { buildIndiaGstInvoiceSummary } from './gst-invoice.js';

export { AgencySplitError, InMemoryAgencySplitStore, MongoAgencySplitStore };
export type { AgencySplitCheckoutSummary, AgencySplitStore, PublicAgencyPayoutAccount };

export interface AgencySplitServiceOptions {
  store?: AgencySplitStore;
  stripeSecretKey?: string;
  razorpayKeyId?: string;
  razorpayKeySecret?: string;
  webBaseUrl?: string;
  fetchImpl?: typeof fetch;
}

/**
 * Orchestrates agency payout connected accounts (`stripe_connect` / `razorpay_route`)
 * and integer-precise split checkouts respecting Stripe Tax and India 18% GST SAC 998314.
 */
export class AgencySplitService {
  private readonly store: AgencySplitStore;
  private readonly stripeSecretKey?: string;
  private readonly razorpayKeyId?: string;
  private readonly razorpayKeySecret?: string;
  private readonly webBaseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: AgencySplitServiceOptions = {}) {
    this.store = options.store ?? new MongoAgencySplitStore();
    this.stripeSecretKey = options.stripeSecretKey;
    this.razorpayKeyId = options.razorpayKeyId;
    this.razorpayKeySecret = options.razorpayKeySecret;
    this.webBaseUrl = (options.webBaseUrl ?? 'https://app.intelliviaai.com').replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async createConnectedAccount(
    ctx: { workspaceId: string; organizationId: string },
    rawInput: unknown
  ): Promise<PublicAgencyPayoutAccount> {
    const parsed = AgencyConnectedAccountCreateSchema.parse(rawInput);
    const created = await this.store.createAccount({
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      provider: parsed.provider,
      displayName: parsed.displayName,
      contactEmail: parsed.contactEmail,
      currency: parsed.currency,
      externalAccountId: parsed.externalAccountId,
      defaultPlatformFeeBps: parsed.defaultPlatformFeeBps,
      gstin: parsed.gstin,
      dataRegion: parsed.dataRegion,
      status: parsed.externalAccountId ? 'ACTIVE' : 'PENDING_KYC',
    });
    return toPublicAgencyAccount(created);
  }

  async listConnectedAccounts(workspaceId: string): Promise<PublicAgencyPayoutAccount[]> {
    const accounts = await this.store.listByWorkspace(workspaceId);
    return accounts.map(toPublicAgencyAccount);
  }

  async createSplitCheckout(
    workspaceId: string,
    rawInput: unknown
  ): Promise<AgencySplitCheckoutSummary> {
    const parsed = AgencySplitCheckoutSchema.parse(rawInput);
    const account = await this.store.findById(workspaceId, parsed.connectedAccountId);
    if (!account) {
      throw new AgencySplitError(404, 'Agency payout account not found', 'ACCOUNT_NOT_FOUND');
    }
    if (account.status !== 'ACTIVE' || !account.externalAccountId) {
      throw new AgencySplitError(
        409,
        `Agency payout account must be ACTIVE with externalAccountId before checkout (current status: ${account.status})`,
        'ACCOUNT_NOT_ACTIVE'
      );
    }
    if (account.currency !== parsed.currency) {
      throw new AgencySplitError(
        400,
        `Checkout currency ${parsed.currency} does not match connected account currency ${account.currency}`,
        'CURRENCY_MISMATCH'
      );
    }

    const { platformFeeMinor, merchantNetMinor } = splitAgencyFeeMinor(
      parsed.totalAmountMinor,
      parsed.platformFeeBps
    );

    if (account.provider === 'stripe_connect') {
      const stripe = await createStripeConnectCheckout({
        stripeSecretKey: this.stripeSecretKey,
        fetchImpl: this.fetchImpl,
        destinationAccountId: account.externalAccountId,
        currency: parsed.currency,
        totalAmountMinor: parsed.totalAmountMinor,
        platformFeeMinor,
        description: parsed.description,
        customerEmail: parsed.customerEmail,
        successUrl: parsed.successUrl ?? `${this.webBaseUrl}/billing?split=success`,
        cancelUrl: parsed.cancelUrl ?? `${this.webBaseUrl}/billing?split=cancelled`,
        idempotencyKey: parsed.idempotencyKey,
      });

      return {
        provider: 'stripe_connect',
        providerReferenceId: stripe.providerReferenceId,
        ...(stripe.checkoutUrl ? { checkoutUrl: stripe.checkoutUrl } : {}),
        currency: parsed.currency,
        totalAmountMinor: parsed.totalAmountMinor,
        platformFeeMinor,
        merchantNetMinor,
        taxSystem: 'stripe_tax',
      };
    }

    const gstSummary = buildIndiaGstInvoiceSummary(
      parsed.totalAmountMinor,
      parsed.gstin ?? account.gstin
    );
    const rzp = await createRazorpayRouteOrder({
      razorpayKeyId: this.razorpayKeyId,
      razorpayKeySecret: this.razorpayKeySecret,
      fetchImpl: this.fetchImpl,
      linkedAccountId: account.externalAccountId,
      merchantNetMinor,
      platformFeeMinor,
      description: parsed.description,
      gstSummary,
      receiptId: parsed.idempotencyKey ?? `${workspaceId}-${Date.now()}`,
    });

    return {
      provider: 'razorpay_route',
      providerReferenceId: rzp.providerReferenceId,
      currency: 'INR',
      totalAmountMinor: parsed.totalAmountMinor,
      platformFeeMinor,
      merchantNetMinor,
      taxSystem: 'india_gst',
      gstSummary,
    };
  }
}
