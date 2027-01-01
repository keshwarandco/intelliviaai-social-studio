import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import mongoose from 'mongoose';
import { getRegulationProfile } from '@intellivia/shared';
import { CreditLedgerModel } from '../src/models/credit-ledger.model.js';
import { BillingEventModel } from '../src/models/billing-event.model.js';
import { OrganizationModel } from '../src/models/organization.model.js';
import {
  CreditLedgerError,
  CreditLedgerService,
  InMemoryAtomicCreditStore,
  InsufficientCreditsError,
  MongoAtomicCreditStore,
} from '../src/modules/billing/credit-ledger.service.js';
import {
  BillingError,
  BillingRouterService,
  InMemoryBillingStore,
  buildIndiaGstInvoiceSummary,
  createDefaultGatewayAdapters,
  selectPaymentGateway,
  verifyRazorpayWebhookSignature,
  verifyStripeWebhookSignature,
} from '../src/modules/billing/billing-router.service.js';
import { registerBillingRoutes } from '../src/modules/billing/billing.routes.js';
import { configureAuthGuard, signAccessToken } from '../src/plugins/auth-guard.js';
import { createInMemoryAuthStore, TEST_JWT_SECRET } from './helpers/auth-test-app.js';

const STRIPE_WEBHOOK_SECRET = 'whsec_test_stripe_secret_key_for_hmac';
const RAZORPAY_WEBHOOK_SECRET = 'rzp_whsec_test_secret_key_for_hmac';

function signStripeHeader(rawBody: string, secret: string, timestamp: number): string {
  const sig = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  return `t=${timestamp},v1=${sig}`;
}

function signRazorpayHeader(rawBody: string, secret: string): string {
  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

describe('CreditLedger atomic reservations & dual billing router', () => {
  it('allows only one winner on concurrent spend and refunds cleanly on preflight failure', async () => {
    const ledger = new CreditLedgerService(new InMemoryAtomicCreditStore({ org1: 100 }));
    const [r1, r2] = await Promise.allSettled([
      ledger.reserveCredits({
        organizationId: 'org1',
        workspaceId: 'ws1',
        idempotencyKey: 'job-1',
        amount: 80,
        category: 'ai_image',
      }),
      ledger.reserveCredits({
        organizationId: 'org1',
        workspaceId: 'ws1',
        idempotencyKey: 'job-2',
        amount: 80,
        category: 'ai_image',
      }),
    ]);

    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
    const rejected = [r1, r2].filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(InsufficientCreditsError);
    expect(((rejected[0] as PromiseRejectedResult).reason as InsufficientCreditsError).statusCode).toBe(402);
    expect(await ledger.getBalance('org1')).toBe(20);

    const winnerKey =
      r1.status === 'fulfilled' ? r1.value.idempotencyKey : (r2 as PromiseFulfilledResult<{ idempotencyKey: string }>).value.idempotencyKey;

    await ledger.refundReservation(winnerKey, 'CompliancePreflight blocked quiet hours');
    await ledger.refundReservation(winnerKey, 'duplicate refund call'); // idempotent
    expect(await ledger.getBalance('org1')).toBe(100);
  });

  it('pools credits at organizationId level across workspaces and deduplicates concurrent refunds & replays', async () => {
    const ledger = new CreditLedgerService(new InMemoryAtomicCreditStore({ org1: 100 }));

    // ws1 and ws2 draw from the same org1 pool
    const first = await ledger.reserveCredits({
      organizationId: 'org1',
      workspaceId: 'ws1',
      idempotencyKey: 'shared-1',
      amount: 60,
      category: 'ai_copy',
    });
    expect(first.balanceAfter).toBe(40);
    expect(first.idempotentReplay).toBe(false);

    // Same idempotencyKey replay does not double-charge
    const replay = await ledger.reserveCredits({
      organizationId: 'org1',
      workspaceId: 'ws1',
      idempotencyKey: 'shared-1',
      amount: 60,
      category: 'ai_copy',
    });
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.balanceAfter).toBe(40);
    expect(await ledger.getBalance('org1')).toBe(40);

    // Reusing key across org or with mismatched amount throws 409
    await expect(
      ledger.reserveCredits({
        organizationId: 'org2',
        workspaceId: 'ws2',
        idempotencyKey: 'shared-1',
        amount: 60,
        category: 'ai_copy',
      })
    ).rejects.toMatchObject({ statusCode: 409 });
    await expect(
      ledger.reserveCredits({
        organizationId: 'org1',
        workspaceId: 'ws1',
        idempotencyKey: 'shared-1',
        amount: 20,
        category: 'ai_copy',
      })
    ).rejects.toMatchObject({ statusCode: 409 });

    // ws2 spends remaining 40
    await ledger.reserveCredits({
      organizationId: 'org1',
      workspaceId: 'ws2',
      idempotencyKey: 'shared-2',
      amount: 40,
      category: 'email_send',
    });
    expect(await ledger.getBalance('org1')).toBe(0);

    // Concurrent duplicate refunds must only credit back once
    await Promise.all([
      ledger.refundReservation('shared-1', 'provider timeout'),
      ledger.refundReservation('shared-1', 'retry refund'),
      ledger.refundReservation('shared-1', 'retry refund 2'),
    ]);
    expect(await ledger.getBalance('org1')).toBe(60);

    // Cannot settle after refund
    await expect(ledger.settleReservation('shared-1')).rejects.toBeInstanceOf(CreditLedgerError);
    await expect(ledger.settleReservation('shared-1')).rejects.toMatchObject({ statusCode: 409 });

    // Settle is idempotent and prevents later refund
    await ledger.settleReservation('shared-2');
    await ledger.settleReservation('shared-2');
    await expect(ledger.refundReservation('shared-2', 'too late')).rejects.toMatchObject({ statusCode: 409 });
    expect(await ledger.getBalance('org1')).toBe(60);
  });

  it('deducts zero credits on byokBypass === true even at zero balance and never mints credits on refund', async () => {
    const ledger = new CreditLedgerService(new InMemoryAtomicCreditStore({ orgByok: 0 }));

    const result = await ledger.reserveCredits({
      organizationId: 'orgByok',
      workspaceId: 'ws1',
      idempotencyKey: 'byok-job-1',
      amount: 50,
      category: 'ai_video',
      byokBypass: true,
    });
    expect(result.byokBypass).toBe(true);
    expect(result.reservedAmount).toBe(0);
    expect(result.requestedAmount).toBe(50);
    expect(result.status).toBe('bypassed');
    expect(result.balanceAfter).toBe(0);

    await ledger.refundReservation('byok-job-1', 'preflight blocked');
    await ledger.settleReservation('byok-job-1');
    expect(await ledger.getBalance('orgByok')).toBe(0);
  });

  it('routes India to Razorpay + 18% GST SAC 998314 and UK/US/EU/CA/AU/NZ to Stripe', () => {
    expect(selectPaymentGateway('IN')).toBe('razorpay');
    for (const c of ['GB', 'US', 'EU', 'CA', 'AU', 'NZ'] as const) {
      expect(selectPaymentGateway(c)).toBe('stripe');
    }

    const gst = buildIndiaGstInvoiceSummary(100000, '07ABCDE1234F1Z5'); // ₹1,000 base
    expect(gst.gstAmountPaise).toBe(18000);
    expect(gst.totalPaise).toBe(118000);
    expect(gst.sacCode).toBe('998314');
    expect(gst.igstPaise).toBe(18000);
    expect(gst.cgstPaise).toBe(0);
    expect(gst.sgstPaise).toBe(0);
    expect(gst.supplyType).toBe('inter_state');
    expect(gst.placeOfSupplyStateCode).toBe('07');

    // Intra-state CGST/SGST split sums exactly to gstAmountPaise
    const intra = buildIndiaGstInvoiceSummary(99999, '07ABCDE1234F1Z5', { supplierStateCode: '07' });
    expect(intra.gstAmountPaise).toBe(Math.round(99999 * 0.18));
    expect(intra.cgstPaise + intra.sgstPaise).toBe(intra.gstAmountPaise);
    expect(intra.igstPaise).toBe(0);
    expect(intra.supplyType).toBe('intra_state');

    // Reject invalid GSTIN and negative/fractional paise
    expect(() => buildIndiaGstInvoiceSummary(100000, 'INVALID-GST')).toThrow(BillingError);
    expect(() => buildIndiaGstInvoiceSummary(-1)).toThrow(BillingError);
    expect(() => buildIndiaGstInvoiceSummary(100.5)).toThrow(BillingError);
  });
});

describe('CreditLedger & BillingEvent Mongoose schemas and Mongo atomic store', () => {
  it('enforces unique idempotencyKey/providerEventId, requires organizationId, and allows missing workspaceId', () => {
    const orgId = new mongoose.Types.ObjectId();

    const ledgerTopUp = new CreditLedgerModel({
      organizationId: orgId,
      idempotencyKey: 'billing:stripe:evt_123',
      entryType: 'top_up',
      amount: 500,
      byokBypass: false,
      status: 'credited',
      provider: 'stripe',
      providerEventId: 'evt_123',
    });
    expect(ledgerTopUp.validateSync()).toBeUndefined();

    const missingOrgLedger = new CreditLedgerModel({
      idempotencyKey: 'bad-ledger',
      entryType: 'top_up',
      amount: 100,
      status: 'credited',
    });
    expect(missingOrgLedger.validateSync()?.errors.organizationId).toBeDefined();

    const idempotencyPath = CreditLedgerModel.schema.path('idempotencyKey') as {
      options?: { unique?: boolean };
    };
    expect(idempotencyPath.options?.unique).toBe(true);

    const billingEvent = new BillingEventModel({
      organizationId: orgId,
      provider: 'razorpay',
      providerEventId: 'rzp_evt_123',
      eventType: 'payment.captured',
      status: 'processed',
      creditsGranted: 500,
      sacCode: '998314',
      gstAmountPaise: 18000,
      totalPaise: 118000,
    });
    expect(billingEvent.validateSync()).toBeUndefined();

    const missingOrgEvent = new BillingEventModel({
      provider: 'stripe',
      providerEventId: 'evt_missing_org',
      eventType: 'invoice.paid',
    });
    expect(missingOrgEvent.validateSync()?.errors.organizationId).toBeDefined();

    const providerEventIdPath = BillingEventModel.schema.path('providerEventId') as {
      options?: { unique?: boolean };
    };
    expect(providerEventIdPath.options?.unique).toBe(true);
  });

  it('uses insert-first pending lock + conditional $inc on reserve and never reverts post-$inc failures', async () => {
    const orgId = new mongoose.Types.ObjectId().toHexString();
    const wsId = new mongoose.Types.ObjectId().toHexString();
    const store = new MongoAtomicCreditStore();
    const callOrder: string[] = [];

    const ledgerCreateSpy = vi
      .spyOn(CreditLedgerModel, 'create')
      .mockImplementation(async (doc: unknown) => {
        callOrder.push('ledger.create');
        const payload = doc as Record<string, unknown>;
        return {
          organizationId: new mongoose.Types.ObjectId(orgId),
          workspaceId: new mongoose.Types.ObjectId(wsId),
          idempotencyKey: payload.idempotencyKey,
          entryType: payload.entryType,
          category: payload.category,
          amount: payload.amount,
          requestedAmount: payload.requestedAmount,
          byokBypass: payload.byokBypass,
          status: payload.status,
        } as never;
      });
    const ledgerUpdateSpy = vi
      .spyOn(CreditLedgerModel, 'updateOne')
      .mockResolvedValue({ acknowledged: true, modifiedCount: 1 } as never);
    const ledgerDeleteSpy = vi
      .spyOn(CreditLedgerModel, 'deleteOne')
      .mockResolvedValue({ acknowledged: true, deletedCount: 1 } as never);
    const findOneLedgerSpy = vi
      .spyOn(CreditLedgerModel, 'findOne')
      .mockReturnValue({ lean: async () => null } as unknown as ReturnType<typeof CreditLedgerModel.findOne>);
    const findOneAndUpdateLedgerSpy = vi.spyOn(CreditLedgerModel, 'findOneAndUpdate');
    const orgFindByIdSpy = vi
      .spyOn(OrganizationModel, 'findById')
      .mockReturnValue({
        select: () => ({ lean: async () => ({ creditBalance: 20 }) }),
      } as unknown as ReturnType<typeof OrganizationModel.findById>);
    const orgUpdateSpy = vi
      .spyOn(OrganizationModel, 'findOneAndUpdate')
      .mockImplementation(() => {
        callOrder.push('org.findOneAndUpdate');
        return {
          lean: async () => ({ _id: new mongoose.Types.ObjectId(orgId), creditBalance: 20 }),
        } as unknown as ReturnType<typeof OrganizationModel.findOneAndUpdate>;
      });
    const orgExistsSpy = vi
      .spyOn(OrganizationModel, 'exists')
      .mockResolvedValue({ _id: new mongoose.Types.ObjectId(orgId) } as never);

    try {
      const service = new CreditLedgerService(store);
      const res = await service.reserveCredits({
        organizationId: orgId,
        workspaceId: wsId,
        idempotencyKey: 'mongo-job-1',
        amount: 80,
        category: 'ai_image',
      });
      expect(callOrder).toEqual(['ledger.create', 'org.findOneAndUpdate']);
      expect(ledgerCreateSpy).toHaveBeenCalledWith(
        expect.objectContaining({ idempotencyKey: 'mongo-job-1', status: 'pending' })
      );
      expect(orgUpdateSpy).toHaveBeenCalledWith(
        { _id: orgId, creditBalance: { $gte: 80 } },
        { $inc: { creditBalance: -80 } },
        { new: true }
      );
      expect(ledgerUpdateSpy).toHaveBeenCalledWith(
        { idempotencyKey: 'mongo-job-1', organizationId: orgId, status: 'pending' },
        { $set: { status: 'reserved', balanceAfter: 20 } }
      );
      expect(res.status).toBe('reserved');
      expect(res.balanceAfter).toBe(20);

      // (a) Transient attempt-1 finalize failure recovers on attempt 2 -> reserved cleanly
      orgUpdateSpy.mockClear();
      ledgerDeleteSpy.mockClear();
      ledgerUpdateSpy.mockClear();
      ledgerUpdateSpy
        .mockRejectedValueOnce(new Error('transient finalize timeout'))
        .mockResolvedValueOnce({ acknowledged: true, modifiedCount: 1 } as never);
      const recoveredReserve = await service.reserveCredits({
        organizationId: orgId,
        workspaceId: wsId,
        idempotencyKey: 'mongo-job-retry-ok',
        amount: 10,
        category: 'ai_image',
      });
      expect(recoveredReserve.status).toBe('reserved');
      expect(recoveredReserve.balanceAfter).toBe(20);
      expect(ledgerUpdateSpy).toHaveBeenCalledTimes(2);
      expect(orgUpdateSpy).toHaveBeenCalledTimes(1); // no compensating refund
      expect(ledgerDeleteSpy).not.toHaveBeenCalled();

      // Subsequent settle/refund on finalized reservation succeeds cleanly
      findOneAndUpdateLedgerSpy.mockReturnValueOnce({
        lean: async () => ({
          organizationId: new mongoose.Types.ObjectId(orgId),
          idempotencyKey: 'mongo-job-retry-ok',
          entryType: 'reservation',
          amount: 10,
          status: 'settled',
        }),
      } as unknown as ReturnType<typeof CreditLedgerModel.findOneAndUpdate>);
      await expect(service.settleReservation('mongo-job-retry-ok', orgId)).resolves.toBeUndefined();

      // (b) Exhausting all 3 finalize retries logs structured error and throws 503 RESERVATION_FINALIZE_FAILED
      orgUpdateSpy.mockClear();
      ledgerDeleteSpy.mockClear();
      ledgerUpdateSpy.mockClear();
      ledgerUpdateSpy
        .mockRejectedValueOnce(new Error('mongo down 1'))
        .mockRejectedValueOnce(new Error('mongo down 2'))
        .mockRejectedValueOnce(new Error('mongo down 3'));
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      await expect(
        service.reserveCredits({
          organizationId: orgId,
          workspaceId: wsId,
          idempotencyKey: 'mongo-job-finalize-fail',
          amount: 10,
          category: 'ai_image',
        })
      ).rejects.toMatchObject({
        name: 'CreditLedgerError',
        statusCode: 503,
        code: 'RESERVATION_FINALIZE_FAILED',
        balanceUpdated: true,
      });
      expect(ledgerUpdateSpy).toHaveBeenCalledTimes(3);
      expect(orgUpdateSpy).toHaveBeenCalledTimes(1); // never blindly refund debited credits
      expect(ledgerDeleteSpy).not.toHaveBeenCalled(); // never delete pending lock row
      expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
      const loggedPayload = JSON.parse(String(consoleErrorSpy.mock.calls[0][0]));
      expect(loggedPayload).toMatchObject({
        event: 'credit_reservation_finalize_failed',
        organizationId: orgId,
        idempotencyKey: 'mongo-job-finalize-fail',
        amount: 10,
        attempts: 3,
      });
      consoleErrorSpy.mockRestore();

      // Insufficient balance deletes pending row and throws 402
      orgUpdateSpy.mockReturnValueOnce({
        lean: async () => null,
      } as unknown as ReturnType<typeof OrganizationModel.findOneAndUpdate>);
      ledgerDeleteSpy.mockClear();
      await expect(
        service.reserveCredits({
          organizationId: orgId,
          workspaceId: wsId,
          idempotencyKey: 'mongo-job-insufficient',
          amount: 80,
          category: 'ai_image',
        })
      ).rejects.toBeInstanceOf(InsufficientCreditsError);
      expect(ledgerDeleteSpy).toHaveBeenCalledWith({
        idempotencyKey: 'mongo-job-insufficient',
        status: 'pending',
      });

      // Duplicate key 11000 on insert-first returns replay without touching org balance
      const dupErr = Object.assign(new Error('dup key'), { code: 11000 });
      orgUpdateSpy.mockClear();
      ledgerCreateSpy.mockRejectedValueOnce(dupErr);
      findOneLedgerSpy.mockReturnValueOnce({
        lean: async () => ({
          organizationId: new mongoose.Types.ObjectId(orgId),
          workspaceId: new mongoose.Types.ObjectId(wsId),
          idempotencyKey: 'mongo-job-race',
          entryType: 'reservation',
          category: 'ai_image',
          amount: 30,
          requestedAmount: 30,
          balanceAfter: 70,
          byokBypass: false,
          status: 'reserved',
        }),
      } as unknown as ReturnType<typeof CreditLedgerModel.findOne>);
      const raceResult = await service.reserveCredits({
        organizationId: orgId,
        workspaceId: wsId,
        idempotencyKey: 'mongo-job-race',
        amount: 30,
        category: 'ai_image',
      });
      expect(raceResult.idempotentReplay).toBe(true);
      expect(orgUpdateSpy).not.toHaveBeenCalled();
      expect(orgFindByIdSpy).toHaveBeenCalled();

      // Duplicate key 11000 while existing row is still 'pending' throws 409 without touching org balance
      orgUpdateSpy.mockClear();
      ledgerCreateSpy.mockRejectedValueOnce(dupErr);
      findOneLedgerSpy.mockReturnValueOnce({
        lean: async () => ({
          organizationId: new mongoose.Types.ObjectId(orgId),
          workspaceId: new mongoose.Types.ObjectId(wsId),
          idempotencyKey: 'mongo-job-inflight',
          entryType: 'reservation',
          category: 'ai_image',
          amount: 30,
          requestedAmount: 30,
          byokBypass: false,
          status: 'pending',
        }),
      } as unknown as ReturnType<typeof CreditLedgerModel.findOne>);
      await expect(
        service.reserveCredits({
          organizationId: orgId,
          workspaceId: wsId,
          idempotencyKey: 'mongo-job-inflight',
          amount: 30,
          category: 'ai_image',
        })
      ).rejects.toMatchObject({ statusCode: 409, code: 'RESERVATION_IN_PROGRESS' });
      expect(orgUpdateSpy).not.toHaveBeenCalled();

      // Post-$inc balanceAfter backfill throw in refund MUST NOT revert status to 'reserved'
      findOneAndUpdateLedgerSpy.mockReturnValueOnce({
        lean: async () => ({
          organizationId: new mongoose.Types.ObjectId(orgId),
          idempotencyKey: 'mongo-job-refund-ok',
          entryType: 'reservation',
          amount: 50,
          status: 'refunded',
        }),
      } as unknown as ReturnType<typeof CreditLedgerModel.findOneAndUpdate>);
      orgUpdateSpy.mockReturnValueOnce({
        lean: async () => ({ _id: new mongoose.Types.ObjectId(orgId), creditBalance: 70 }),
      } as unknown as ReturnType<typeof OrganizationModel.findOneAndUpdate>);
      ledgerUpdateSpy.mockClear();
      ledgerUpdateSpy.mockRejectedValueOnce(new Error('backfill failed'));
      await expect(
        service.refundReservation('mongo-job-refund-ok', 'quiet hours', orgId)
      ).resolves.toBeUndefined();
      // Only the best-effort balanceAfter update was attempted; no rollback to 'reserved'
      expect(ledgerUpdateSpy).toHaveBeenCalledTimes(1);
      expect(ledgerUpdateSpy).toHaveBeenCalledWith(
        { idempotencyKey: 'mongo-job-refund-ok', organizationId: new mongoose.Types.ObjectId(orgId) },
        { $set: { balanceAfter: 70 } }
      );

      // Post-$inc balanceAfter backfill throw in grant MUST NOT delete top_up row
      ledgerDeleteSpy.mockClear();
      ledgerUpdateSpy.mockClear();
      orgUpdateSpy.mockReturnValueOnce({
        lean: async () => ({ _id: new mongoose.Types.ObjectId(orgId), creditBalance: 1070 }),
      } as unknown as ReturnType<typeof OrganizationModel.findOneAndUpdate>);
      ledgerUpdateSpy.mockRejectedValueOnce(new Error('backfill failed'));
      const granted = await service.grantCredits({
        organizationId: orgId,
        idempotencyKey: 'billing:stripe:invoice:in_backfill',
        amount: 1000,
        provider: 'stripe',
        providerEventId: 'evt_backfill',
      });
      expect(granted.creditsGranted).toBe(1000);
      expect(granted.balanceAfter).toBe(1070);
      expect(ledgerDeleteSpy).not.toHaveBeenCalled();
      expect(orgExistsSpy).toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe('Webhook signature verification & billing HTTP routes', () => {
  const appsToClose: Array<{ close: () => Promise<void> }> = [];

  afterEach(async () => {
    while (appsToClose.length > 0) {
      await appsToClose.pop()?.close();
    }
  });

  async function buildBillingTestApp() {
    const authStore = createInMemoryAuthStore();
    const orgUkId = new mongoose.Types.ObjectId().toHexString();
    const orgInId = new mongoose.Types.ObjectId().toHexString();
    const wsUkId = new mongoose.Types.ObjectId().toHexString();
    const wsInId = new mongoose.Types.ObjectId().toHexString();
    const ownerUkId = new mongoose.Types.ObjectId().toHexString();
    const adminUkId = new mongoose.Types.ObjectId().toHexString();
    const creatorUkId = new mongoose.Types.ObjectId().toHexString();
    const analystUkId = new mongoose.Types.ObjectId().toHexString();
    const ownerInId = new mongoose.Types.ObjectId().toHexString();

    const uk = getRegulationProfile('GB');
    const india = getRegulationProfile('IN');

    authStore.seedOrganization({
      id: orgUkId,
      name: 'UK Org',
      slug: 'uk-org',
      dataRegion: uk.dataRegion,
      billingCountry: 'GB',
      primaryCurrency: uk.currency,
      creditBalance: 250,
      status: 'active',
      ownerUserId: ownerUkId,
    });
    authStore.seedWorkspace({
      id: wsUkId,
      organizationId: orgUkId,
      name: 'UK Studio',
      slug: 'uk-studio',
      country: 'GB',
      currency: uk.currency,
      timezone: uk.defaultTimezone,
      locale: uk.defaultLocale,
      dataRegion: uk.dataRegion,
      status: 'active',
    });
    authStore.seedMembership({ organizationId: orgUkId, workspaceId: wsUkId, userId: ownerUkId, role: 'ORG_OWNER', status: 'active' });
    authStore.seedMembership({ organizationId: orgUkId, workspaceId: wsUkId, userId: adminUkId, role: 'WORKSPACE_ADMIN', status: 'active' });
    authStore.seedMembership({ organizationId: orgUkId, workspaceId: wsUkId, userId: creatorUkId, role: 'CREATOR', status: 'active' });
    authStore.seedMembership({ organizationId: orgUkId, workspaceId: wsUkId, userId: analystUkId, role: 'ANALYST_READONLY', status: 'active' });

    authStore.seedOrganization({
      id: orgInId,
      name: 'India Org',
      slug: 'india-org',
      dataRegion: india.dataRegion,
      billingCountry: 'IN',
      primaryCurrency: india.currency,
      creditBalance: 100,
      status: 'active',
      ownerUserId: ownerInId,
    });
    authStore.seedWorkspace({
      id: wsInId,
      organizationId: orgInId,
      name: 'India Studio',
      slug: 'india-studio',
      country: 'IN',
      currency: india.currency,
      timezone: india.defaultTimezone,
      locale: india.defaultLocale,
      dataRegion: india.dataRegion,
      status: 'active',
    });
    authStore.seedMembership({ organizationId: orgInId, workspaceId: wsInId, userId: ownerInId, role: 'ORG_OWNER', status: 'active' });

    const creditStore = new InMemoryAtomicCreditStore({
      [orgUkId]: 250,
      [orgInId]: 100,
    });
    const creditLedger = new CreditLedgerService(creditStore);
    const billingStore = new InMemoryBillingStore({
      [orgUkId]: { billingCountry: 'GB', primaryCurrency: 'GBP', status: 'active' },
      [orgInId]: { billingCountry: 'IN', primaryCurrency: 'INR', status: 'active' },
    });

    const stripeCheckoutSpy = vi.fn(async () => ({
      sessionId: 'cs_test_123',
      url: 'https://checkout.stripe.com/c/pay/cs_test_123',
    }));
    const razorpayOrderSpy = vi.fn(async () => ({
      orderId: 'order_test_123',
      url: 'https://checkout.razorpay.com/v1/checkout/order_test_123',
    }));

    const billingService = new BillingRouterService({
      billingStore,
      creditLedger,
      stripeWebhookSecret: STRIPE_WEBHOOK_SECRET,
      razorpayWebhookSecret: RAZORPAY_WEBHOOK_SECRET,
      adapters: {
        createStripeCheckoutSession: stripeCheckoutSpy,
        createRazorpayOrder: razorpayOrderSpy,
      },
    });

    const app = Fastify({ logger: false });
    await app.register(cookie);
    configureAuthGuard(app, {
      jwtSecret: TEST_JWT_SECRET,
      resolveMembership: (input) => authStore.resolveMembership(input),
    });
    registerBillingRoutes(app, { billingService });
    await app.ready();
    appsToClose.push(app);

    const ownerUkToken = await signAccessToken({ userId: ownerUkId, organizationId: orgUkId, defaultWorkspaceId: wsUkId }, TEST_JWT_SECRET);
    const adminUkToken = await signAccessToken({ userId: adminUkId, organizationId: orgUkId, defaultWorkspaceId: wsUkId }, TEST_JWT_SECRET);
    const creatorUkToken = await signAccessToken({ userId: creatorUkId, organizationId: orgUkId, defaultWorkspaceId: wsUkId }, TEST_JWT_SECRET);
    const analystUkToken = await signAccessToken({ userId: analystUkId, organizationId: orgUkId, defaultWorkspaceId: wsUkId }, TEST_JWT_SECRET);
    const ownerInToken = await signAccessToken({ userId: ownerInId, organizationId: orgInId, defaultWorkspaceId: wsInId }, TEST_JWT_SECRET);

    return {
      app,
      orgUkId,
      orgInId,
      wsUkId,
      wsInId,
      ownerUkToken,
      adminUkToken,
      creatorUkToken,
      analystUkToken,
      ownerInToken,
      creditLedger,
      billingStore,
      stripeCheckoutSpy,
      razorpayOrderSpy,
    };
  }

  it('verifies Stripe and Razorpay HMAC signatures strictly with timingSafeEqual and replay protection', () => {
    const body = '{  "id": "evt_1", "type": "invoice.paid" }';
    const now = 1_700_000_000;
    const validStripe = signStripeHeader(body, STRIPE_WEBHOOK_SECRET, now);

    expect(
      verifyStripeWebhookSignature({
        rawBody: body,
        signatureHeader: validStripe,
        secret: STRIPE_WEBHOOK_SECRET,
        nowEpochSeconds: now + 30,
      })
    ).toBe(true);
    // Expired timestamp rejected
    expect(
      verifyStripeWebhookSignature({
        rawBody: body,
        signatureHeader: validStripe,
        secret: STRIPE_WEBHOOK_SECRET,
        nowEpochSeconds: now + 301,
      })
    ).toBe(false);
    // Tampered body rejected
    expect(
      verifyStripeWebhookSignature({
        rawBody: '{"id":"evt_1","type":"invoice.paid"}',
        signatureHeader: validStripe,
        secret: STRIPE_WEBHOOK_SECRET,
        nowEpochSeconds: now,
      })
    ).toBe(false);

    const validRazorpay = signRazorpayHeader(body, RAZORPAY_WEBHOOK_SECRET);
    expect(
      verifyRazorpayWebhookSignature({
        rawBody: body,
        signatureHeader: validRazorpay,
        secret: RAZORPAY_WEBHOOK_SECRET,
      })
    ).toBe(true);
    expect(
      verifyRazorpayWebhookSignature({
        rawBody: body,
        signatureHeader: 'a'.repeat(64),
        secret: RAZORPAY_WEBHOOK_SECRET,
      })
    ).toBe(false);
  });

  it('enforces RBAC on summary/checkout, prevents cross-org checkout, and handles Stripe/Razorpay webhooks idempotently', async () => {
    const {
      app,
      orgUkId,
      orgInId,
      wsUkId,
      wsInId,
      ownerUkToken,
      adminUkToken,
      creatorUkToken,
      analystUkToken,
      ownerInToken,
      creditLedger,
      billingStore,
      stripeCheckoutSpy,
      razorpayOrderSpy,
    } = await buildBillingTestApp();

    // Unauthenticated -> 401
    expect((await app.inject({ method: 'GET', url: '/api/v1/billing/summary' })).statusCode).toBe(401);

    // CREATOR lacks billing:read -> 403
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/billing/summary',
          headers: { authorization: `Bearer ${creatorUkToken}`, 'x-workspace-id': wsUkId },
        })
      ).statusCode
    ).toBe(403);

    // ANALYST_READONLY can read summary -> 200
    const summaryRes = await app.inject({
      method: 'GET',
      url: '/api/v1/billing/summary',
      headers: { authorization: `Bearer ${analystUkToken}`, 'x-workspace-id': wsUkId },
    });
    expect(summaryRes.statusCode).toBe(200);
    expect(summaryRes.json()).toEqual({
      organizationId: orgUkId,
      gateway: 'stripe',
      currency: 'GBP',
      creditBalance: 250,
      planCode: 'free',
      subscriptionStatus: 'inactive',
    });

    // WORKSPACE_ADMIN lacks billing:manage -> 403 on checkout
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/billing/checkout',
          headers: { authorization: `Bearer ${adminUkToken}`, 'x-workspace-id': wsUkId },
          payload: { organizationId: orgUkId, country: 'GB', planCode: 'starter' },
        })
      ).statusCode
    ).toBe(403);

    // ORG_OWNER trying to checkout for another org -> 403
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/billing/checkout',
          headers: { authorization: `Bearer ${ownerUkToken}`, 'x-workspace-id': wsUkId },
          payload: { organizationId: orgInId, country: 'IN', planCode: 'starter' },
        })
      ).statusCode
    ).toBe(403);

    // Unknown / prototype-key planCode rejected with 400
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/billing/checkout',
          headers: { authorization: `Bearer ${ownerUkToken}`, 'x-workspace-id': wsUkId },
          payload: { organizationId: orgUkId, country: 'GB', planCode: 'constructor' },
        })
      ).statusCode
    ).toBe(400);

    // Mismatched checkout country vs org.billingCountry rejected with 400 (prevents GST dodge)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/billing/checkout',
          headers: { authorization: `Bearer ${ownerInToken}`, 'x-workspace-id': wsInId },
          payload: { organizationId: orgInId, country: 'US', planCode: 'starter' },
        })
      ).statusCode
    ).toBe(400);

    // External redirect URLs rejected with 400 (prevents open redirect)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/billing/checkout',
          headers: { authorization: `Bearer ${ownerUkToken}`, 'x-workspace-id': wsUkId },
          payload: {
            organizationId: orgUkId,
            country: 'GB',
            planCode: 'starter',
            successUrl: 'https://evil.example/steal',
          },
        })
      ).statusCode
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/billing/checkout',
          headers: { authorization: `Bearer ${ownerUkToken}`, 'x-workspace-id': wsUkId },
          payload: {
            organizationId: orgUkId,
            country: 'GB',
            planCode: 'starter',
            cancelUrl: 'https://app.intelliviaai.com.evil.example/cancel',
          },
        })
      ).statusCode
    ).toBe(400);

    // UK checkout -> Stripe with same-origin redirect URLs accepted
    const ukCheckout = await app.inject({
      method: 'POST',
      url: '/api/v1/billing/checkout',
      headers: { authorization: `Bearer ${ownerUkToken}`, 'x-workspace-id': wsUkId },
      payload: {
        organizationId: orgUkId,
        country: 'GB',
        planCode: 'starter',
        billingCycle: 'monthly',
        successUrl: 'https://app.intelliviaai.com/settings/billing?ok=1',
        cancelUrl: 'https://app.intelliviaai.com/settings/billing?cancel=1',
      },
    });
    expect(ukCheckout.statusCode).toBe(201);
    expect(ukCheckout.json().gateway).toBe('stripe');
    expect(ukCheckout.json().currency).toBe('GBP');
    expect(stripeCheckoutSpy).toHaveBeenCalledTimes(1);

    // India checkout -> Razorpay + 18% GST SAC 998314
    const inCheckout = await app.inject({
      method: 'POST',
      url: '/api/v1/billing/checkout',
      headers: { authorization: `Bearer ${ownerInToken}`, 'x-workspace-id': wsInId },
      payload: {
        organizationId: orgInId,
        country: 'IN',
        planCode: 'starter',
        billingCycle: 'monthly',
        gstin: '07ABCDE1234F1Z5',
      },
    });
    expect(inCheckout.statusCode).toBe(201);
    expect(inCheckout.json().gateway).toBe('razorpay');
    expect(inCheckout.json().gstSummary.sacCode).toBe('998314');
    expect(inCheckout.json().gstSummary.gstAmountPaise).toBe(
      Math.round(inCheckout.json().baseAmountMinor * 0.18)
    );
    expect(razorpayOrderSpy).toHaveBeenCalledTimes(1);

    // Stripe subscription checkout.session.completed (mode: 'subscription') MUST NOT grant credits
    const nowSec = Math.floor(Date.now() / 1000);
    const stripeSubSessionRaw = `{  "id": "evt_stripe_sub_cs_1",  "type": "checkout.session.completed", "data": { "object": { "id": "cs_sub_1", "mode": "subscription", "payment_status": "paid", "currency": "gbp", "amount_total": 4900, "metadata": { "organizationId": "${orgUkId}", "planCode": "growth", "billingCycle": "monthly" } } } }`;
    const badStripeRes = await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/stripe',
      headers: { 'content-type': 'application/json', 'stripe-signature': `t=${nowSec},v1=${'0'.repeat(64)}` },
      payload: stripeSubSessionRaw,
    });
    expect(badStripeRes.statusCode).toBe(401);

    const subSessionRes = await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/stripe',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': signStripeHeader(stripeSubSessionRaw, STRIPE_WEBHOOK_SECRET, nowSec),
      },
      payload: stripeSubSessionRaw,
    });
    expect(subSessionRes.statusCode).toBe(200);
    expect(subSessionRes.json().creditsGranted).toBe(0);
    expect(await creditLedger.getBalance(orgUkId)).toBe(250);

    // Matching Stripe invoice.paid with empty {} obj.metadata + populated subscription_details.metadata grants growth credits ONCE
    const stripeInvRaw = JSON.stringify({
      id: 'evt_stripe_inv_1',
      type: 'invoice.paid',
      data: {
        object: {
          id: 'in_growth_001',
          currency: 'gbp',
          amount_paid: 12900,
          metadata: {},
          subscription_details: {
            metadata: { organizationId: orgUkId, planCode: 'growth', billingCycle: 'monthly' },
          },
        },
      },
    });
    const stripeInvSig = signStripeHeader(stripeInvRaw, STRIPE_WEBHOOK_SECRET, nowSec);
    const invOk1 = await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/stripe',
      headers: { 'content-type': 'application/json', 'stripe-signature': stripeInvSig },
      payload: stripeInvRaw,
    });
    expect(invOk1.statusCode).toBe(200);
    expect(invOk1.json().duplicate).toBe(false);
    expect(invOk1.json().creditsGranted).toBe(3500);
    const ukAfterSub = await creditLedger.getBalance(orgUkId);
    expect(ukAfterSub).toBe(250 + 3500);

    // Duplicate Stripe invoice.paid event AND Basil parent.subscription_details.metadata event sharing invoice id -> zero extra credits
    const invDup = await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/stripe',
      headers: { 'content-type': 'application/json', 'stripe-signature': stripeInvSig },
      payload: stripeInvRaw,
    });
    expect(invDup.statusCode).toBe(200);
    expect(invDup.json().duplicate).toBe(true);
    expect(invDup.json().creditsGranted).toBe(0);

    const basilInvRaw = JSON.stringify({
      id: 'evt_stripe_inv_1_basil_redelivery',
      type: 'invoice.paid',
      data: {
        object: {
          id: 'in_growth_001',
          currency: 'gbp',
          amount_paid: 12900,
          metadata: {},
          parent: {
            subscription_details: {
              metadata: { organizationId: orgUkId, planCode: 'growth', billingCycle: 'monthly' },
            },
          },
        },
      },
    });
    const basilRes = await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/stripe',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': signStripeHeader(basilInvRaw, STRIPE_WEBHOOK_SECRET, nowSec),
      },
      payload: basilInvRaw,
    });
    expect(basilRes.statusCode).toBe(200);
    expect(basilRes.json().duplicate).toBe(true);
    expect(basilRes.json().creditsGranted).toBe(0);
    expect(await creditLedger.getBalance(orgUkId)).toBe(ukAfterSub);

    // One-time credit_pack_1000 checkout.session.completed (mode: 'payment') grants 1000 and preserves active 'growth' subscription
    const packRaw = JSON.stringify({
      id: 'evt_stripe_pack_1',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_pack_1',
          mode: 'payment',
          payment_status: 'paid',
          payment_intent: 'pi_pack_1',
          currency: 'gbp',
          amount_total: 2500,
          metadata: { organizationId: orgUkId, planCode: 'credit_pack_1000', billingCycle: 'monthly' },
        },
      },
    });
    const packRes = await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/stripe',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': signStripeHeader(packRaw, STRIPE_WEBHOOK_SECRET, nowSec),
      },
      payload: packRaw,
    });
    expect(packRes.statusCode).toBe(200);
    expect(packRes.json().creditsGranted).toBe(1000);
    const ukAfterPack = await creditLedger.getBalance(orgUkId);
    expect(ukAfterPack).toBe(ukAfterSub + 1000);

    const ukSummaryAfterPack = await app.inject({
      method: 'GET',
      url: '/api/v1/billing/summary',
      headers: { authorization: `Bearer ${analystUkToken}`, 'x-workspace-id': wsUkId },
    });
    expect(ukSummaryAfterPack.statusCode).toBe(200);
    expect(ukSummaryAfterPack.json().planCode).toBe('growth');
    expect(ukSummaryAfterPack.json().subscriptionStatus).toBe('active');

    // Currency mismatch and underpaid webhook rejected with 400 and never persisted
    const badCurrencyRaw = JSON.stringify({
      id: 'evt_stripe_bad_currency',
      type: 'invoice.paid',
      data: {
        object: {
          id: 'in_bad_curr',
          currency: 'usd',
          amount_paid: 5900,
          metadata: { organizationId: orgUkId, planCode: 'starter', billingCycle: 'monthly' },
        },
      },
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/webhooks/stripe',
          headers: {
            'content-type': 'application/json',
            'stripe-signature': signStripeHeader(badCurrencyRaw, STRIPE_WEBHOOK_SECRET, nowSec),
          },
          payload: badCurrencyRaw,
        })
      ).statusCode
    ).toBe(400);
    expect(await billingStore.findEventByProviderEventId('evt_stripe_bad_currency')).toBeNull();

    const underpaidRaw = JSON.stringify({
      id: 'evt_stripe_underpaid',
      type: 'invoice.paid',
      data: {
        object: {
          id: 'in_underpaid',
          currency: 'gbp',
          amount_paid: 100,
          metadata: { organizationId: orgUkId, planCode: 'starter', billingCycle: 'monthly' },
        },
      },
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/webhooks/stripe',
          headers: {
            'content-type': 'application/json',
            'stripe-signature': signStripeHeader(underpaidRaw, STRIPE_WEBHOOK_SECRET, nowSec),
          },
          payload: underpaidRaw,
        })
      ).statusCode
    ).toBe(400);
    expect(await billingStore.findEventByProviderEventId('evt_stripe_underpaid')).toBeNull();
    expect(await creditLedger.getBalance(orgUkId)).toBe(ukAfterPack);

    // Unpaid Stripe checkout.session.completed -> zero credits granted
    const unpaidRaw = JSON.stringify({
      id: 'evt_stripe_unpaid_1',
      type: 'checkout.session.completed',
      data: {
        object: {
          mode: 'payment',
          payment_status: 'unpaid',
          metadata: { organizationId: orgUkId, planCode: 'credit_pack_1000', billingCycle: 'monthly' },
        },
      },
    });
    const unpaidRes = await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/stripe',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': signStripeHeader(unpaidRaw, STRIPE_WEBHOOK_SECRET, nowSec),
      },
      payload: unpaidRaw,
    });
    expect(unpaidRes.statusCode).toBe(200);
    expect(unpaidRes.json().creditsGranted).toBe(0);
    expect(await creditLedger.getBalance(orgUkId)).toBe(ukAfterPack);

    // Razorpay payment.captured + order.paid sharing order_id grant credits strictly ONCE (with tampered baseAmountPaise note)
    const rzpRaw = `{  "event": "payment.captured", "payload": { "payment": { "entity": { "id": "pay_001", "order_id": "order_rzp_001", "amount": 471882, "currency": "INR", "notes": { "organizationId": "${orgInId}", "planCode": "starter", "billingCycle": "monthly", "gstin": "07ABCDE1234F1Z5", "baseAmountPaise": "1" } } } } }`;
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/webhooks/razorpay',
          headers: {
            'content-type': 'application/json',
            'x-razorpay-signature': 'f'.repeat(64),
            'x-razorpay-event-id': 'rzp_evt_1',
          },
          payload: rzpRaw,
        })
      ).statusCode
    ).toBe(401);

    const rzpSig = signRazorpayHeader(rzpRaw, RAZORPAY_WEBHOOK_SECRET);
    const rzpOk1 = await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/razorpay',
      headers: {
        'content-type': 'application/json',
        'x-razorpay-signature': rzpSig,
        'x-razorpay-event-id': 'rzp_evt_1',
      },
      payload: rzpRaw,
    });
    expect(rzpOk1.statusCode).toBe(200);
    expect(rzpOk1.json().duplicate).toBe(false);
    expect(rzpOk1.json().creditsGranted).toBe(1000);
    const inAfterFirst = await creditLedger.getBalance(orgInId);
    expect(inAfterFirst).toBe(100 + 1000);
    const savedRzpEvent = await billingStore.findEventByProviderEventId('rzp_evt_1');
    expect(savedRzpEvent?.sacCode).toBe('998314');
    expect(savedRzpEvent?.gstAmountPaise).toBe(Math.round(399900 * 0.18));
    expect(savedRzpEvent?.totalPaise).toBe(471882);
    expect(savedRzpEvent?.workspaceId).toBeUndefined();

    // Matching Razorpay order.paid event grants 0 extra credits
    const rzpOrderPaidRaw = JSON.stringify({
      event: 'order.paid',
      payload: {
        order: {
          entity: {
            id: 'order_rzp_001',
            amount: 471882,
            currency: 'INR',
            notes: { organizationId: orgInId, planCode: 'starter', billingCycle: 'monthly' },
          },
        },
        payment: { entity: { id: 'pay_001', order_id: 'order_rzp_001', amount: 471882, currency: 'INR', notes: {} } },
      },
    });
    const rzpOrderPaidRes = await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/razorpay',
      headers: {
        'content-type': 'application/json',
        'x-razorpay-signature': signRazorpayHeader(rzpOrderPaidRaw, RAZORPAY_WEBHOOK_SECRET),
        'x-razorpay-event-id': 'rzp_evt_order_paid_1',
      },
      payload: rzpOrderPaidRaw,
    });
    expect(rzpOrderPaidRes.statusCode).toBe(200);
    expect(rzpOrderPaidRes.json().creditsGranted).toBe(0);
    expect(await creditLedger.getBalance(orgInId)).toBe(inAfterFirst);

    // Duplicate Razorpay webhook -> zero extra credits
    const rzpOk2 = await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/razorpay',
      headers: {
        'content-type': 'application/json',
        'x-razorpay-signature': rzpSig,
        'x-razorpay-event-id': 'rzp_evt_1',
      },
      payload: rzpRaw,
    });
    expect(rzpOk2.statusCode).toBe(200);
    expect(rzpOk2.json().duplicate).toBe(true);
    expect(await creditLedger.getBalance(orgInId)).toBe(inAfterFirst);

    // Razorpay currency mismatch rejected with 400
    const rzpBadCurrRaw = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_bad_curr',
            amount: 471882,
            currency: 'USD',
            notes: { organizationId: orgInId, planCode: 'starter', billingCycle: 'monthly' },
          },
        },
      },
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/webhooks/razorpay',
          headers: {
            'content-type': 'application/json',
            'x-razorpay-signature': signRazorpayHeader(rzpBadCurrRaw, RAZORPAY_WEBHOOK_SECRET),
            'x-razorpay-event-id': 'rzp_evt_bad_curr',
          },
          payload: rzpBadCurrRaw,
        })
      ).statusCode
    ).toBe(400);

    // Failed payment updates subscriptionStatus to past_due and grants 0 credits
    const failedRaw = JSON.stringify({
      event: 'payment.failed',
      payload: {
        payment: {
          entity: {
            id: 'pay_fail_1',
            notes: { organizationId: orgInId, planCode: 'starter' },
          },
        },
      },
    });
    const failedRes = await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/razorpay',
      headers: {
        'content-type': 'application/json',
        'x-razorpay-signature': signRazorpayHeader(failedRaw, RAZORPAY_WEBHOOK_SECRET),
        'x-razorpay-event-id': 'rzp_evt_fail_1',
      },
      payload: failedRaw,
    });
    expect(failedRes.statusCode).toBe(200);
    expect(failedRes.json().creditsGranted).toBe(0);
    expect(await creditLedger.getBalance(orgInId)).toBe(inAfterFirst);

    // Buying a one-time credit pack on India org MUST NOT revive 'past_due' back to 'active'
    const rzpPackRaw = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_pack_in_1',
            order_id: 'order_pack_in_1',
            amount: 235882,
            currency: 'INR',
            notes: { organizationId: orgInId, planCode: 'credit_pack_1000', billingCycle: 'monthly' },
          },
        },
      },
    });
    const rzpPackRes = await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/razorpay',
      headers: {
        'content-type': 'application/json',
        'x-razorpay-signature': signRazorpayHeader(rzpPackRaw, RAZORPAY_WEBHOOK_SECRET),
        'x-razorpay-event-id': 'rzp_evt_pack_in_1',
      },
      payload: rzpPackRaw,
    });
    expect(rzpPackRes.statusCode).toBe(200);
    expect(rzpPackRes.json().creditsGranted).toBe(1000);

    const updatedInSummary = await app.inject({
      method: 'GET',
      url: '/api/v1/billing/summary',
      headers: { authorization: `Bearer ${ownerInToken}`, 'x-workspace-id': wsInId },
    });
    expect(updatedInSummary.statusCode).toBe(200);
    expect(updatedInSummary.json().planCode).toBe('starter');
    expect(updatedInSummary.json().subscriptionStatus).toBe('past_due');
    expect(updatedInSummary.json().creditBalance).toBe(inAfterFirst + 1000);

    // Rollback on pre-mutation grantCredits failure allows retry to succeed
    const origGrant = creditLedger.grantCredits.bind(creditLedger);
    const grantSpy = vi.spyOn(creditLedger, 'grantCredits').mockRejectedValueOnce(new Error('DB transient'));
    const retryRaw = JSON.stringify({
      id: 'evt_stripe_retry_1',
      type: 'invoice.paid',
      data: {
        object: {
          id: 'in_retry_1',
          currency: 'gbp',
          amount_paid: 4900,
          metadata: { organizationId: orgUkId, planCode: 'starter', billingCycle: 'monthly' },
        },
      },
    });
    const retrySig = signStripeHeader(retryRaw, STRIPE_WEBHOOK_SECRET, nowSec);
    const failedAttempt = await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/stripe',
      headers: { 'content-type': 'application/json', 'stripe-signature': retrySig },
      payload: retryRaw,
    });
    expect(failedAttempt.statusCode).toBe(500);
    expect(await billingStore.findEventByProviderEventId('evt_stripe_retry_1')).toBeNull();

    grantSpy.mockImplementation(origGrant);
    const recovered = await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/stripe',
      headers: { 'content-type': 'application/json', 'stripe-signature': retrySig },
      payload: retryRaw,
    });
    expect(recovered.statusCode).toBe(200);
    expect(recovered.json().duplicate).toBe(false);
    expect(recovered.json().creditsGranted).toBe(1000);
    expect(await creditLedger.getBalance(orgUkId)).toBe(ukAfterPack + 1000);
  });

  it('sends subscription_data[metadata] on Stripe subscriptions and returns 503 when webhook secrets are unset', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'cs_live_1', url: 'https://checkout.stripe.com/c/pay/cs_live_1' }),
    } as Response);

    try {
      const adapters = createDefaultGatewayAdapters({ stripeSecretKey: 'sk_test_123' });
      await adapters.createStripeCheckoutSession({
        organizationId: 'org-sub-1',
        planCode: 'growth',
        planName: 'Growth Studio',
        billingCycle: 'monthly',
        isOneTime: false,
        currency: 'GBP',
        unitAmountMinor: 12900,
        credits: 3500,
        vatNumber: 'GB123456789',
        successUrl: 'https://app.intelliviaai.com/settings/billing?status=success',
        cancelUrl: 'https://app.intelliviaai.com/settings/billing?status=canceled',
      });
      const subBody = new URLSearchParams(String(fetchSpy.mock.calls[0][1]?.body));
      expect(subBody.get('mode')).toBe('subscription');
      expect(subBody.get('subscription_data[metadata][organizationId]')).toBe('org-sub-1');
      expect(subBody.get('subscription_data[metadata][planCode]')).toBe('growth');
      expect(subBody.get('subscription_data[metadata][billingCycle]')).toBe('monthly');
      expect(subBody.get('subscription_data[metadata][vatNumber]')).toBe('GB123456789');

      await adapters.createStripeCheckoutSession({
        organizationId: 'org-sub-1',
        planCode: 'credit_pack_1000',
        planName: '1,000 Credit Top-Up Pack',
        billingCycle: 'monthly',
        isOneTime: true,
        currency: 'GBP',
        unitAmountMinor: 2500,
        credits: 1000,
        successUrl: 'https://app.intelliviaai.com/settings/billing?status=success',
        cancelUrl: 'https://app.intelliviaai.com/settings/billing?status=canceled',
      });
      const packBody = new URLSearchParams(String(fetchSpy.mock.calls[1][1]?.body));
      expect(packBody.get('mode')).toBe('payment');
      expect(packBody.get('subscription_data[metadata][organizationId]')).toBeNull();
    } finally {
      fetchSpy.mockRestore();
    }

    const unconfiguredApp = Fastify({ logger: false });
    await unconfiguredApp.register(cookie);
    configureAuthGuard(unconfiguredApp, { jwtSecret: TEST_JWT_SECRET });
    registerBillingRoutes(unconfiguredApp, {
      billingService: new BillingRouterService({
        billingStore: new InMemoryBillingStore(),
        creditLedger: new CreditLedgerService(new InMemoryAtomicCreditStore()),
      }),
    });
    await unconfiguredApp.ready();
    appsToClose.push(unconfiguredApp);

    expect(
      (
        await unconfiguredApp.inject({
          method: 'POST',
          url: '/api/v1/webhooks/stripe',
          headers: { 'content-type': 'application/json' },
          payload: '{}',
        })
      ).statusCode
    ).toBe(503);
    expect(
      (
        await unconfiguredApp.inject({
          method: 'POST',
          url: '/api/v1/webhooks/razorpay',
          headers: { 'content-type': 'application/json' },
          payload: '{}',
        })
      ).statusCode
    ).toBe(503);
  });
});
