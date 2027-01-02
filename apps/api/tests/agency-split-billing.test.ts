import mongoose from 'mongoose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApiApp } from '../src/app.js';
import { AgencyPayoutAccountModel } from '../src/models/agency-payout-account.model.js';
import { INDIA_SAAS_SAC_CODE } from '../src/modules/billing/gst-invoice.js';
import {
  AgencySplitService,
  InMemoryAgencySplitStore,
} from '../src/modules/billing/agency-split.service.js';
import { signAccessToken } from '../src/plugins/auth-guard.js';
import { MissingTenantScopeError } from '../src/plugins/tenant-plugin.js';
import { createCompositionTestDeps, TEST_JWT_SECRET } from './helpers/composition-deps.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('Phase 4 Agency Pass-Through & Split Billing (Stripe Connect + Razorpay Route)', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it('attaches fail-closed tenantPlugin on AgencyPayoutAccountModel', async () => {
    const wsPath = AgencyPayoutAccountModel.schema.path('workspaceId');
    expect(wsPath).toBeDefined();
    expect(wsPath.options.required).toBe(true);
    expect(wsPath.options.index).toBe(true);
    expect(wsPath.options.immutable).toBe(true);

    await expect(AgencyPayoutAccountModel.find({})).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(AgencyPayoutAccountModel.findOne({ provider: 'stripe_connect' })).rejects.toBeInstanceOf(
      MissingTenantScopeError
    );
    await expect(AgencyPayoutAccountModel.countDocuments({})).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(AgencyPayoutAccountModel.updateOne({}, { status: 'ACTIVE' })).rejects.toBeInstanceOf(
      MissingTenantScopeError
    );
    await expect(AgencyPayoutAccountModel.deleteOne({})).rejects.toBeInstanceOf(MissingTenantScopeError);
  });

  it('enforces RBAC, exact integer split conservation, Stripe Connect + Razorpay Route checkout, and 502/504 error wrapping', async () => {
    const calls: Array<{ url: string; method: string; body: string; headers: Headers }> = [];
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const body = typeof init?.body === 'string' ? init.body : '';
      calls.push({ url, method: init?.method ?? 'GET', body, headers: new Headers(init?.headers) });

      if (url === 'https://api.stripe.com/v1/checkout/sessions') {
        if (calls.filter((c) => c.url.includes('stripe.com')).length === 2) {
          throw Object.assign(new Error('Request timed out'), { name: 'TimeoutError' });
        }
        return jsonResponse({
          id: 'cs_connect_test_1',
          url: 'https://checkout.stripe.com/c/pay/cs_connect_test_1',
        });
      }
      if (url === 'https://api.razorpay.com/v1/orders') {
        if (calls.filter((c) => c.url.includes('razorpay.com')).length === 2) {
          return jsonResponse({ error: { description: 'Gateway error' } }, 503);
        }
        return jsonResponse({ id: 'order_route_test_1', status: 'created' });
      }
      return jsonResponse({ error: 'Unhandled URL' }, 404);
    });

    const store = new InMemoryAgencySplitStore();
    const agencyService = new AgencySplitService({
      store,
      stripeSecretKey: 'sk_test_connect_123',
      razorpayKeyId: 'rzp_test_id',
      razorpayKeySecret: 'rzp_test_secret',
      fetchImpl: fetchMock,
    });

    const { deps, orgId, workspaceId, userId } = createCompositionTestDeps();
    const analystId = new mongoose.Types.ObjectId().toHexString();
    const app = await buildApiApp({
      ...deps,
      agencySplitService: agencyService,
      resolveMembership: async ({ userId: uid, workspaceId: wid }) => {
        if (wid !== workspaceId) return null;
        return {
          organizationId: orgId,
          workspaceId,
          userId: uid,
          role: uid === analystId ? 'ANALYST_READONLY' : 'ORG_OWNER',
          dataRegion: 'uk-eu',
          status: 'active',
          organizationStatus: 'active',
          workspaceStatus: 'active',
        };
      },
    });
    cleanups.push(() => app.close());

    const ownerToken = await signAccessToken(
      { userId, organizationId: orgId, defaultWorkspaceId: workspaceId },
      TEST_JWT_SECRET
    );
    const analystToken = await signAccessToken(
      { userId: analystId, organizationId: orgId, defaultWorkspaceId: workspaceId },
      TEST_JWT_SECRET
    );

    // RBAC: ANALYST_READONLY denied billing:manage -> 403
    const deniedCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/billing/agency-accounts',
      headers: { authorization: `Bearer ${analystToken}`, 'x-workspace-id': workspaceId },
      payload: {
        provider: 'stripe_connect',
        displayName: 'London Dental Agency',
        contactEmail: 'billing@agency.co.uk',
        currency: 'GBP',
        externalAccountId: 'acct_1234567890',
      },
    });
    expect(deniedCreate.statusCode).toBe(403);

    // Pending KYC account created without externalAccountId fails closed on checkout
    const pendingRes = await app.inject({
      method: 'POST',
      url: '/api/v1/billing/agency-accounts',
      headers: { authorization: `Bearer ${ownerToken}`, 'x-workspace-id': workspaceId },
      payload: {
        provider: 'stripe_connect',
        displayName: 'Pending Account',
        contactEmail: 'pending@agency.co.uk',
        currency: 'GBP',
      },
    });
    expect(pendingRes.statusCode).toBe(201);
    expect(pendingRes.json().account.status).toBe('PENDING_KYC');

    const pendingCheckout = await app.inject({
      method: 'POST',
      url: '/api/v1/billing/agency-split-checkout',
      headers: { authorization: `Bearer ${ownerToken}`, 'x-workspace-id': workspaceId },
      payload: {
        connectedAccountId: pendingRes.json().account.id,
        currency: 'GBP',
        totalAmountMinor: 999,
        platformFeeBps: 333,
        description: 'Client Retainer',
      },
    });
    expect(pendingCheckout.statusCode).toBe(409);

    // Active Stripe Connect GBP account with odd minor-unit conservation (999 @ 333 bps -> 33 + 966 = 999)
    const stripeAccRes = await app.inject({
      method: 'POST',
      url: '/api/v1/billing/agency-accounts',
      headers: { authorization: `Bearer ${ownerToken}`, 'x-workspace-id': workspaceId },
      payload: {
        provider: 'stripe_connect',
        displayName: 'Active UK Agency',
        contactEmail: 'uk@agency.co.uk',
        currency: 'GBP',
        externalAccountId: 'acct_uk_active_01',
      },
    });
    expect(stripeAccRes.statusCode).toBe(201);
    const stripeAcc = stripeAccRes.json().account;
    expect(stripeAcc.status).toBe('ACTIVE');

    const stripeCheckout = await app.inject({
      method: 'POST',
      url: '/api/v1/billing/agency-split-checkout',
      headers: { authorization: `Bearer ${ownerToken}`, 'x-workspace-id': workspaceId },
      payload: {
        connectedAccountId: stripeAcc.id,
        currency: 'GBP',
        totalAmountMinor: 999,
        platformFeeBps: 333,
        description: 'Client Growth Retainer',
        customerEmail: 'client@clinic.co.uk',
      },
    });
    expect(stripeCheckout.statusCode).toBe(200);
    expect(stripeCheckout.json().checkout).toMatchObject({
      provider: 'stripe_connect',
      providerReferenceId: 'cs_connect_test_1',
      totalAmountMinor: 999,
      platformFeeMinor: 33,
      merchantNetMinor: 966,
      taxSystem: 'stripe_tax',
    });

    const stripeForm = new URLSearchParams(calls[0]!.body);
    expect(stripeForm.get('payment_intent_data[application_fee_amount]')).toBe('33');
    expect(stripeForm.get('payment_intent_data[transfer_data][destination]')).toBe('acct_uk_active_01');
    expect(stripeForm.get('automatic_tax[enabled]')).toBe('true');

    // Stripe Timeout wraps cleanly as 504
    const stripeTimeout = await app.inject({
      method: 'POST',
      url: '/api/v1/billing/agency-split-checkout',
      headers: { authorization: `Bearer ${ownerToken}`, 'x-workspace-id': workspaceId },
      payload: {
        connectedAccountId: stripeAcc.id,
        currency: 'GBP',
        totalAmountMinor: 1000,
        platformFeeBps: 500,
        description: 'Timeout test',
      },
    });
    expect(stripeTimeout.statusCode).toBe(504);

    // Active India Razorpay Route account with 18% GST SAC 998314 & exact merchantNetMinor transfer
    const rzpAccRes = await app.inject({
      method: 'POST',
      url: '/api/v1/billing/agency-accounts',
      headers: { authorization: `Bearer ${ownerToken}`, 'x-workspace-id': workspaceId },
      payload: {
        provider: 'razorpay_route',
        displayName: 'Mumbai Agency Pvt Ltd',
        contactEmail: 'billing@agency.in',
        currency: 'INR',
        externalAccountId: 'acc_rzp_mumbai_01',
        gstin: '27AAPFU0939F1ZV',
      },
    });
    expect(rzpAccRes.statusCode).toBe(201);
    const rzpAcc = rzpAccRes.json().account;

    const rzpCheckout = await app.inject({
      method: 'POST',
      url: '/api/v1/billing/agency-split-checkout',
      headers: { authorization: `Bearer ${ownerToken}`, 'x-workspace-id': workspaceId },
      payload: {
        connectedAccountId: rzpAcc.id,
        currency: 'INR',
        totalAmountMinor: 999,
        platformFeeBps: 333,
        description: 'India Retainer Split',
        gstin: '27AAPFU0939F1ZV',
      },
    });
    expect(rzpCheckout.statusCode).toBe(200);
    expect(rzpCheckout.json().checkout).toMatchObject({
      provider: 'razorpay_route',
      providerReferenceId: 'order_route_test_1',
      currency: 'INR',
      totalAmountMinor: 999,
      platformFeeMinor: 33,
      merchantNetMinor: 966,
      taxSystem: 'india_gst',
      gstSummary: expect.objectContaining({
        sacCode: INDIA_SAAS_SAC_CODE,
        gstAmountPaise: 180,
        totalPaise: 1179,
      }),
    });

    const rzpPayload = JSON.parse(calls.find((c) => c.url.includes('razorpay.com'))!.body) as {
      transfers: Array<{ account: string; amount: number; currency: string }>;
    };
    expect(rzpPayload.transfers[0]).toEqual({
      account: 'acc_rzp_mumbai_01',
      amount: 966,
      currency: 'INR',
    });

    // Razorpay 503 wraps cleanly as 502
    const rzp502 = await app.inject({
      method: 'POST',
      url: '/api/v1/billing/agency-split-checkout',
      headers: { authorization: `Bearer ${ownerToken}`, 'x-workspace-id': workspaceId },
      payload: {
        connectedAccountId: rzpAcc.id,
        currency: 'INR',
        totalAmountMinor: 1000,
        platformFeeBps: 500,
        description: 'Gateway 503 test',
      },
    });
    expect(rzp502.statusCode).toBe(502);

    // Unconfigured secrets fail closed with 503
    const unconfigured = new AgencySplitService({ store, fetchImpl: fetchMock });
    await expect(
      unconfigured.createSplitCheckout(workspaceId, {
        connectedAccountId: stripeAcc.id,
        currency: 'GBP',
        totalAmountMinor: 1000,
        platformFeeBps: 500,
        description: 'No key',
      })
    ).rejects.toMatchObject({ statusCode: 503 });

    // ANALYST_READONLY can list (billing:read)
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/billing/agency-accounts',
      headers: { authorization: `Bearer ${analystToken}`, 'x-workspace-id': workspaceId },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().accounts).toHaveLength(3);
  });
});
