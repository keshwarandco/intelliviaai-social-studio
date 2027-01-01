import type { CreditCategory, PaymentGatewayType } from '@intellivia/shared';
import type { CreditLedgerEntryType, CreditLedgerStatus } from '../../models/credit-ledger.model.js';

export class InsufficientCreditsError extends Error {
  public readonly statusCode = 402;
  public readonly code = 'INSUFFICIENT_CREDITS';
  public readonly organizationId: string;
  public readonly requestedAmount: number;

  constructor(organizationId: string, requestedAmount: number, message?: string) {
    super(
      message ??
        `Insufficient credits for organization ${organizationId} (required ${requestedAmount})`
    );
    this.name = 'InsufficientCreditsError';
    this.organizationId = organizationId;
    this.requestedAmount = requestedAmount;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class CreditLedgerError extends Error {
  public readonly statusCode: number;
  public readonly code?: string;
  public readonly balanceUpdated?: boolean;

  constructor(
    statusCode: number,
    message: string,
    code?: string,
    options?: { balanceUpdated?: boolean }
  ) {
    super(message);
    this.name = 'CreditLedgerError';
    this.statusCode = statusCode;
    this.code = code;
    if (options?.balanceUpdated !== undefined) {
      this.balanceUpdated = options.balanceUpdated;
    }
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface CreditLedgerEntry {
  organizationId: string;
  workspaceId?: string;
  idempotencyKey: string;
  entryType: CreditLedgerEntryType;
  category?: CreditCategory;
  amount: number;
  requestedAmount: number;
  balanceAfter?: number;
  byokBypass: boolean;
  status: CreditLedgerStatus;
  refundReason?: string;
  provider?: PaymentGatewayType;
  providerEventId?: string;
  settledAt?: Date;
  refundedAt?: Date;
}

export interface ReserveStoreInput {
  organizationId: string;
  workspaceId?: string;
  idempotencyKey: string;
  amount: number;
  category: CreditCategory;
  byokBypass: boolean;
}

export interface GrantStoreInput {
  organizationId: string;
  workspaceId?: string;
  idempotencyKey: string;
  amount: number;
  provider: PaymentGatewayType;
  providerEventId: string;
  metadata?: Record<string, string>;
}

export interface AtomicCreditStoreResult {
  entry: CreditLedgerEntry;
  balanceAfter: number;
  idempotentReplay: boolean;
}

export interface AtomicCreditStore {
  getBalance(organizationId: string): Promise<number>;
  reserve(input: ReserveStoreInput): Promise<AtomicCreditStoreResult>;
  settle(idempotencyKey: string, now: Date, organizationId?: string): Promise<void>;
  refund(idempotencyKey: string, reason: string, now: Date, organizationId?: string): Promise<void>;
  grant(input: GrantStoreInput): Promise<AtomicCreditStoreResult>;
}

export function isDuplicateKeyError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 11000;
}

export function assertReservationReplayMatches(
  existing: CreditLedgerEntry,
  input: ReserveStoreInput
): void {
  if (existing.organizationId !== input.organizationId) {
    throw new CreditLedgerError(409, 'Idempotency key belongs to another organization', 'IDEMPOTENCY_CONFLICT');
  }
  if (existing.entryType !== 'reservation') {
    throw new CreditLedgerError(409, 'Idempotency key already used for a non-reservation entry', 'IDEMPOTENCY_CONFLICT');
  }
  if (
    existing.requestedAmount !== input.amount ||
    existing.category !== input.category ||
    existing.byokBypass !== input.byokBypass
  ) {
    throw new CreditLedgerError(
      409,
      'Idempotency key already used with different reservation parameters',
      'IDEMPOTENCY_CONFLICT'
    );
  }
}

export function assertGrantReplayMatches(existing: CreditLedgerEntry, input: GrantStoreInput): void {
  if (existing.organizationId !== input.organizationId) {
    throw new CreditLedgerError(409, 'Idempotency key belongs to another organization', 'IDEMPOTENCY_CONFLICT');
  }
  if (existing.entryType !== 'top_up') {
    throw new CreditLedgerError(409, 'Idempotency key already used for a non-top-up entry', 'IDEMPOTENCY_CONFLICT');
  }
}

/**
 * In-memory atomic store for fast deterministic unit tests and local harnesses.
 * Keeps every balance check + mutation synchronous (no await inside critical sections).
 */
export class InMemoryAtomicCreditStore implements AtomicCreditStore {
  private readonly balances = new Map<string, number>();
  private readonly entries = new Map<string, CreditLedgerEntry>();

  constructor(initialBalances: Record<string, number> = {}) {
    for (const [orgId, balance] of Object.entries(initialBalances)) {
      if (!Number.isInteger(balance) || balance < 0) {
        throw new CreditLedgerError(400, `Initial balance for ${orgId} must be a non-negative integer`);
      }
      this.balances.set(orgId, balance);
    }
  }

  async getBalance(organizationId: string): Promise<number> {
    return this.balances.get(organizationId) ?? 0;
  }

  async reserve(input: ReserveStoreInput): Promise<AtomicCreditStoreResult> {
    const existing = this.entries.get(input.idempotencyKey);
    if (existing) {
      assertReservationReplayMatches(existing, input);
      return {
        entry: { ...existing },
        balanceAfter: this.balances.get(input.organizationId) ?? 0,
        idempotentReplay: true,
      };
    }

    if (!this.balances.has(input.organizationId)) {
      throw new CreditLedgerError(404, `Organization ${input.organizationId} not found`, 'ORG_NOT_FOUND');
    }

    const currentBalance = this.balances.get(input.organizationId)!;
    if (input.byokBypass) {
      const entry: CreditLedgerEntry = {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        idempotencyKey: input.idempotencyKey,
        entryType: 'reservation',
        category: input.category,
        amount: 0,
        requestedAmount: input.amount,
        balanceAfter: currentBalance,
        byokBypass: true,
        status: 'bypassed',
      };
      this.entries.set(input.idempotencyKey, entry);
      return { entry: { ...entry }, balanceAfter: currentBalance, idempotentReplay: false };
    }

    if (currentBalance < input.amount) {
      throw new InsufficientCreditsError(input.organizationId, input.amount);
    }

    const balanceAfter = currentBalance - input.amount;
    this.balances.set(input.organizationId, balanceAfter);

    const entry: CreditLedgerEntry = {
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      idempotencyKey: input.idempotencyKey,
      entryType: 'reservation',
      category: input.category,
      amount: input.amount,
      requestedAmount: input.amount,
      balanceAfter,
      byokBypass: false,
      status: 'reserved',
    };
    this.entries.set(input.idempotencyKey, entry);
    return { entry: { ...entry }, balanceAfter, idempotentReplay: false };
  }

  async settle(idempotencyKey: string, now: Date, organizationId?: string): Promise<void> {
    const existing = this.entries.get(idempotencyKey);
    if (!existing || (organizationId && existing.organizationId !== organizationId)) {
      throw new CreditLedgerError(404, 'Credit reservation not found', 'RESERVATION_NOT_FOUND');
    }
    if (existing.entryType !== 'reservation') {
      throw new CreditLedgerError(409, 'Ledger entry is not a reservation', 'INVALID_TRANSITION');
    }
    if (existing.status === 'settled' || existing.status === 'bypassed') return;
    if (existing.status === 'refunded') {
      throw new CreditLedgerError(409, 'Cannot settle a refunded credit reservation', 'INVALID_TRANSITION');
    }
    existing.status = 'settled';
    existing.settledAt = now;
  }

  async refund(idempotencyKey: string, reason: string, now: Date, organizationId?: string): Promise<void> {
    const existing = this.entries.get(idempotencyKey);
    if (!existing || (organizationId && existing.organizationId !== organizationId)) {
      throw new CreditLedgerError(404, 'Credit reservation not found', 'RESERVATION_NOT_FOUND');
    }
    if (existing.entryType !== 'reservation') {
      throw new CreditLedgerError(409, 'Ledger entry is not a reservation', 'INVALID_TRANSITION');
    }
    if (existing.status === 'refunded' || existing.status === 'bypassed') return;
    if (existing.status === 'settled') {
      throw new CreditLedgerError(409, 'Cannot refund an already settled credit reservation', 'INVALID_TRANSITION');
    }

    existing.status = 'refunded';
    existing.refundReason = reason;
    existing.refundedAt = now;
    const nextBalance = (this.balances.get(existing.organizationId) ?? 0) + existing.amount;
    this.balances.set(existing.organizationId, nextBalance);
    existing.balanceAfter = nextBalance;
  }

  async grant(input: GrantStoreInput): Promise<AtomicCreditStoreResult> {
    const existing = this.entries.get(input.idempotencyKey);
    if (existing) {
      assertGrantReplayMatches(existing, input);
      return {
        entry: { ...existing },
        balanceAfter: this.balances.get(input.organizationId) ?? 0,
        idempotentReplay: true,
      };
    }

    const currentBalance = this.balances.get(input.organizationId) ?? 0;
    const balanceAfter = currentBalance + input.amount;
    this.balances.set(input.organizationId, balanceAfter);

    const entry: CreditLedgerEntry = {
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      idempotencyKey: input.idempotencyKey,
      entryType: 'top_up',
      amount: input.amount,
      requestedAmount: input.amount,
      balanceAfter,
      byokBypass: false,
      status: 'credited',
      provider: input.provider,
      providerEventId: input.providerEventId,
    };
    this.entries.set(input.idempotencyKey, entry);
    return { entry: { ...entry }, balanceAfter, idempotentReplay: false };
  }
}
