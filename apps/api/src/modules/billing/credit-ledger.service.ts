import {
  CreditReservationInputSchema,
  type CreditCategory,
  type PaymentGatewayType,
} from '@intellivia/shared';
import {
  CreditLedgerError,
  InMemoryAtomicCreditStore,
  InsufficientCreditsError,
  type AtomicCreditStore,
  type CreditLedgerEntry,
} from './credit-ledger.store.js';
import { MongoAtomicCreditStore } from './credit-ledger.mongo-store.js';

export {
  CreditLedgerError,
  InMemoryAtomicCreditStore,
  InsufficientCreditsError,
  MongoAtomicCreditStore,
  type AtomicCreditStore,
  type CreditLedgerEntry,
};

export interface ReservationParams {
  organizationId: string;
  workspaceId: string;
  idempotencyKey: string;
  amount: number;
  category: CreditCategory;
  byokBypass?: boolean;
}

export interface ReservationResult {
  idempotencyKey: string;
  organizationId: string;
  workspaceId?: string;
  category: CreditCategory;
  status: 'pending' | 'reserved' | 'settled' | 'refunded' | 'bypassed';
  reservedAmount: number;
  requestedAmount: number;
  balanceAfter: number;
  byokBypass: boolean;
  idempotentReplay: boolean;
}

export interface GrantCreditsParams {
  organizationId: string;
  workspaceId?: string;
  idempotencyKey: string;
  amount: number;
  provider: PaymentGatewayType;
  providerEventId: string;
  metadata?: Record<string, string>;
}

export interface GrantCreditsResult {
  idempotencyKey: string;
  organizationId: string;
  creditsGranted: number;
  balanceAfter: number;
  idempotentReplay: boolean;
}

export class CreditLedgerService {
  private readonly store: AtomicCreditStore;
  private readonly now: () => Date;

  constructor(store: AtomicCreditStore = new MongoAtomicCreditStore(), now: () => Date = () => new Date()) {
    this.store = store;
    this.now = now;
  }

  async getBalance(organizationId: string): Promise<number> {
    const normalizedOrgId = organizationId.trim();
    if (!normalizedOrgId) {
      throw new CreditLedgerError(400, 'organizationId is required', 'INVALID_ID');
    }
    return this.store.getBalance(normalizedOrgId);
  }

  async reserveCredits(params: ReservationParams): Promise<ReservationResult> {
    const parsed = CreditReservationInputSchema.parse(params);
    const result = await this.store.reserve({
      organizationId: parsed.organizationId,
      workspaceId: parsed.workspaceId,
      idempotencyKey: parsed.idempotencyKey,
      amount: parsed.amount,
      category: parsed.category,
      byokBypass: parsed.byokBypass,
    });

    return {
      idempotencyKey: result.entry.idempotencyKey,
      organizationId: result.entry.organizationId,
      workspaceId: result.entry.workspaceId,
      category: result.entry.category ?? parsed.category,
      status:
        result.entry.status === 'credited' ? 'settled' : result.entry.status,
      reservedAmount: result.entry.amount,
      requestedAmount: result.entry.requestedAmount,
      balanceAfter: result.balanceAfter,
      byokBypass: result.entry.byokBypass,
      idempotentReplay: result.idempotentReplay,
    };
  }

  async settleReservation(idempotencyKey: string, organizationId?: string): Promise<void> {
    const key = idempotencyKey.trim();
    if (!key) {
      throw new CreditLedgerError(400, 'idempotencyKey is required', 'INVALID_KEY');
    }
    await this.store.settle(key, this.now(), organizationId?.trim() || undefined);
  }

  async refundReservation(
    idempotencyKey: string,
    reason: string,
    organizationId?: string
  ): Promise<void> {
    const key = idempotencyKey.trim();
    if (!key) {
      throw new CreditLedgerError(400, 'idempotencyKey is required', 'INVALID_KEY');
    }
    const sanitizedReason = (reason.trim() || 'Reservation refunded').slice(0, 500);
    await this.store.refund(key, sanitizedReason, this.now(), organizationId?.trim() || undefined);
  }

  async grantCredits(params: GrantCreditsParams): Promise<GrantCreditsResult> {
    const organizationId = params.organizationId.trim();
    const idempotencyKey = params.idempotencyKey.trim();
    const providerEventId = params.providerEventId.trim();
    if (!organizationId || !idempotencyKey || !providerEventId) {
      throw new CreditLedgerError(400, 'organizationId, idempotencyKey, and providerEventId are required');
    }
    if (!Number.isInteger(params.amount) || params.amount <= 0) {
      throw new CreditLedgerError(400, 'Credit grant amount must be a positive integer');
    }

    const result = await this.store.grant({
      organizationId,
      workspaceId: params.workspaceId?.trim() || undefined,
      idempotencyKey,
      amount: params.amount,
      provider: params.provider,
      providerEventId,
      metadata: params.metadata,
    });

    return {
      idempotencyKey: result.entry.idempotencyKey,
      organizationId: result.entry.organizationId,
      creditsGranted: result.idempotentReplay ? 0 : result.entry.amount,
      balanceAfter: result.balanceAfter,
      idempotentReplay: result.idempotentReplay,
    };
  }
}

export async function reserveCredits(
  params: ReservationParams,
  store?: AtomicCreditStore
): Promise<ReservationResult> {
  return new CreditLedgerService(store).reserveCredits(params);
}

export async function settleReservation(
  idempotencyKey: string,
  organizationId?: string,
  store?: AtomicCreditStore
): Promise<void> {
  return new CreditLedgerService(store).settleReservation(idempotencyKey, organizationId);
}

export async function refundReservation(
  idempotencyKey: string,
  reason: string,
  organizationId?: string,
  store?: AtomicCreditStore
): Promise<void> {
  return new CreditLedgerService(store).refundReservation(idempotencyKey, reason, organizationId);
}
