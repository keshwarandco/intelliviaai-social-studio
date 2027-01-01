import { CreditLedgerModel, type CreditLedgerDoc } from '../../models/credit-ledger.model.js';
import { OrganizationModel } from '../../models/organization.model.js';
import { isValidObjectIdValue } from '../../plugins/tenant-plugin.js';
import {
  CreditLedgerError,
  InsufficientCreditsError,
  assertGrantReplayMatches,
  assertReservationReplayMatches,
  isDuplicateKeyError,
  type AtomicCreditStore,
  type AtomicCreditStoreResult,
  type CreditLedgerEntry,
  type GrantStoreInput,
  type ReserveStoreInput,
} from './credit-ledger.store.js';

type MappableCreditLedgerDoc = Omit<CreditLedgerDoc, 'metadata'> & {
  metadata?: Map<string, string> | Record<string, string>;
};

function mapMongoEntry(doc: MappableCreditLedgerDoc): CreditLedgerEntry {
  return {
    organizationId: doc.organizationId.toHexString(),
    workspaceId: doc.workspaceId?.toHexString(),
    idempotencyKey: doc.idempotencyKey,
    entryType: doc.entryType,
    category: doc.category,
    amount: doc.amount,
    requestedAmount: doc.requestedAmount ?? doc.amount,
    balanceAfter: doc.balanceAfter,
    byokBypass: doc.byokBypass,
    status: doc.status,
    refundReason: doc.refundReason,
    provider: doc.provider,
    providerEventId: doc.providerEventId,
    settledAt: doc.settledAt,
    refundedAt: doc.refundedAt,
  };
}

/**
 * MongoDB atomic credit store backed by single-document conditional
 * `OrganizationModel.findOneAndUpdate({ _id, creditBalance: { $gte: amount } })`
 * and unique `CreditLedger.idempotencyKey`.
 */
export class MongoAtomicCreditStore implements AtomicCreditStore {
  private assertObjectId(value: string, label: string): void {
    if (!isValidObjectIdValue(value)) {
      throw new CreditLedgerError(400, `Invalid ${label}`, 'INVALID_ID');
    }
  }

  private async readBalance(organizationId: string): Promise<number> {
    this.assertObjectId(organizationId, 'organizationId');
    const org = await OrganizationModel.findById(organizationId).select('creditBalance').lean();
    if (!org) {
      throw new CreditLedgerError(404, 'Organization not found', 'ORG_NOT_FOUND');
    }
    return org.creditBalance;
  }

  async getBalance(organizationId: string): Promise<number> {
    return this.readBalance(organizationId);
  }

  async reserve(input: ReserveStoreInput): Promise<AtomicCreditStoreResult> {
    this.assertObjectId(input.organizationId, 'organizationId');
    if (input.workspaceId !== undefined) {
      this.assertObjectId(input.workspaceId, 'workspaceId');
    }

    const existing = await CreditLedgerModel.findOne({ idempotencyKey: input.idempotencyKey }).lean();
    if (existing) {
      const mapped = mapMongoEntry(existing);
      assertReservationReplayMatches(mapped, input);
      const balanceAfter = await this.readBalance(input.organizationId);
      return { entry: mapped, balanceAfter, idempotentReplay: true };
    }

    if (input.byokBypass) {
      const currentBalance = await this.readBalance(input.organizationId);
      try {
        const created = await CreditLedgerModel.create({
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
        });
        return { entry: mapMongoEntry(created), balanceAfter: currentBalance, idempotentReplay: false };
      } catch (err) {
        if (isDuplicateKeyError(err)) {
          const raced = await CreditLedgerModel.findOne({ idempotencyKey: input.idempotencyKey }).lean();
          if (raced) {
            const mapped = mapMongoEntry(raced);
            assertReservationReplayMatches(mapped, input);
            return { entry: mapped, balanceAfter: currentBalance, idempotentReplay: true };
          }
        }
        throw err;
      }
    }

    const updatedOrg = await OrganizationModel.findOneAndUpdate(
      { _id: input.organizationId, creditBalance: { $gte: input.amount } },
      { $inc: { creditBalance: -input.amount } },
      { new: true }
    ).lean();

    if (!updatedOrg) {
      const raced = await CreditLedgerModel.findOne({ idempotencyKey: input.idempotencyKey }).lean();
      if (raced) {
        const mapped = mapMongoEntry(raced);
        assertReservationReplayMatches(mapped, input);
        const balanceAfter = await this.readBalance(input.organizationId);
        return { entry: mapped, balanceAfter, idempotentReplay: true };
      }
      const orgExists = await OrganizationModel.exists({ _id: input.organizationId });
      if (!orgExists) {
        throw new CreditLedgerError(404, 'Organization not found', 'ORG_NOT_FOUND');
      }
      throw new InsufficientCreditsError(input.organizationId, input.amount);
    }

    try {
      const created = await CreditLedgerModel.create({
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        idempotencyKey: input.idempotencyKey,
        entryType: 'reservation',
        category: input.category,
        amount: input.amount,
        requestedAmount: input.amount,
        balanceAfter: updatedOrg.creditBalance,
        byokBypass: false,
        status: 'reserved',
      });
      return {
        entry: mapMongoEntry(created),
        balanceAfter: updatedOrg.creditBalance,
        idempotentReplay: false,
      };
    } catch (err) {
      const compensated = await OrganizationModel.findOneAndUpdate(
        { _id: input.organizationId },
        { $inc: { creditBalance: input.amount } },
        { new: true }
      ).lean();

      if (isDuplicateKeyError(err)) {
        const raced = await CreditLedgerModel.findOne({ idempotencyKey: input.idempotencyKey }).lean();
        if (raced) {
          const mapped = mapMongoEntry(raced);
          assertReservationReplayMatches(mapped, input);
          return {
            entry: mapped,
            balanceAfter: compensated?.creditBalance ?? mapped.balanceAfter ?? updatedOrg.creditBalance,
            idempotentReplay: true,
          };
        }
      }
      throw err;
    }
  }

  async settle(idempotencyKey: string, now: Date, organizationId?: string): Promise<void> {
    if (organizationId !== undefined) {
      this.assertObjectId(organizationId, 'organizationId');
    }
    const baseFilter: Record<string, unknown> = { idempotencyKey };
    if (organizationId) baseFilter.organizationId = organizationId;

    const settled = await CreditLedgerModel.findOneAndUpdate(
      { ...baseFilter, entryType: 'reservation', status: 'reserved' },
      { $set: { status: 'settled', settledAt: now } },
      { new: true }
    ).lean();
    if (settled) return;

    const existing = await CreditLedgerModel.findOne(baseFilter).lean();
    if (!existing) {
      throw new CreditLedgerError(404, 'Credit reservation not found', 'RESERVATION_NOT_FOUND');
    }
    if (existing.entryType !== 'reservation') {
      throw new CreditLedgerError(409, 'Ledger entry is not a reservation', 'INVALID_TRANSITION');
    }
    if (existing.status === 'settled' || existing.status === 'bypassed') return;
    throw new CreditLedgerError(409, 'Cannot settle a refunded credit reservation', 'INVALID_TRANSITION');
  }

  async refund(idempotencyKey: string, reason: string, now: Date, organizationId?: string): Promise<void> {
    if (organizationId !== undefined) {
      this.assertObjectId(organizationId, 'organizationId');
    }
    const baseFilter: Record<string, unknown> = { idempotencyKey };
    if (organizationId) baseFilter.organizationId = organizationId;

    const refunded = await CreditLedgerModel.findOneAndUpdate(
      { ...baseFilter, entryType: 'reservation', status: 'reserved', byokBypass: false },
      { $set: { status: 'refunded', refundedAt: now, refundReason: reason } },
      { new: true }
    ).lean();

    if (!refunded) {
      const existing = await CreditLedgerModel.findOne(baseFilter).lean();
      if (!existing) {
        throw new CreditLedgerError(404, 'Credit reservation not found', 'RESERVATION_NOT_FOUND');
      }
      if (existing.entryType !== 'reservation') {
        throw new CreditLedgerError(409, 'Ledger entry is not a reservation', 'INVALID_TRANSITION');
      }
      if (existing.status === 'refunded' || existing.status === 'bypassed') return;
      throw new CreditLedgerError(409, 'Cannot refund an already settled credit reservation', 'INVALID_TRANSITION');
    }

    try {
      const updatedOrg = await OrganizationModel.findOneAndUpdate(
        { _id: refunded.organizationId },
        { $inc: { creditBalance: refunded.amount } },
        { new: true }
      ).lean();
      if (updatedOrg) {
        await CreditLedgerModel.updateOne(
          { idempotencyKey, organizationId: refunded.organizationId },
          { $set: { balanceAfter: updatedOrg.creditBalance } }
        );
      }
    } catch (err) {
      await CreditLedgerModel.updateOne(
        { idempotencyKey, organizationId: refunded.organizationId, status: 'refunded' },
        { $set: { status: 'reserved' }, $unset: { refundedAt: 1, refundReason: 1 } }
      );
      throw err;
    }
  }

  async grant(input: GrantStoreInput): Promise<AtomicCreditStoreResult> {
    this.assertObjectId(input.organizationId, 'organizationId');
    if (input.workspaceId !== undefined) {
      this.assertObjectId(input.workspaceId, 'workspaceId');
    }

    const orgExists = await OrganizationModel.exists({ _id: input.organizationId });
    if (!orgExists) {
      throw new CreditLedgerError(404, 'Organization not found', 'ORG_NOT_FOUND');
    }

    let createdDoc: CreditLedgerDoc;
    try {
      createdDoc = await CreditLedgerModel.create({
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        idempotencyKey: input.idempotencyKey,
        entryType: 'top_up',
        amount: input.amount,
        requestedAmount: input.amount,
        byokBypass: false,
        status: 'credited',
        provider: input.provider,
        providerEventId: input.providerEventId,
        metadata: input.metadata,
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        const existing = await CreditLedgerModel.findOne({ idempotencyKey: input.idempotencyKey }).lean();
        if (existing) {
          const mapped = mapMongoEntry(existing);
          assertGrantReplayMatches(mapped, input);
          const balanceAfter = await this.readBalance(input.organizationId);
          return { entry: mapped, balanceAfter, idempotentReplay: true };
        }
      }
      throw err;
    }

    try {
      const updatedOrg = await OrganizationModel.findOneAndUpdate(
        { _id: input.organizationId },
        { $inc: { creditBalance: input.amount } },
        { new: true }
      ).lean();
      if (!updatedOrg) {
        throw new CreditLedgerError(404, 'Organization not found', 'ORG_NOT_FOUND');
      }
      await CreditLedgerModel.updateOne(
        { idempotencyKey: input.idempotencyKey, organizationId: input.organizationId },
        { $set: { balanceAfter: updatedOrg.creditBalance } }
      );
      return {
        entry: { ...mapMongoEntry(createdDoc), balanceAfter: updatedOrg.creditBalance },
        balanceAfter: updatedOrg.creditBalance,
        idempotentReplay: false,
      };
    } catch (err) {
      await CreditLedgerModel.deleteOne({
        idempotencyKey: input.idempotencyKey,
        organizationId: input.organizationId,
        entryType: 'top_up',
      });
      throw err;
    }
  }
}
