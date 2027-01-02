import {
  AgencyPayoutAccountModel,
  type AgencyPayoutAccountDoc,
} from '../../models/agency-payout-account.model.js';
import { isValidObjectIdValue } from '../../plugins/tenant-plugin.js';
import {
  AgencySplitError,
  type AgencySplitStore,
  type CreateAgencyAccountInput,
  type StoredAgencyPayoutAccount,
} from './agency-split.types.js';

type LeanAgencyAccount = AgencyPayoutAccountDoc & { _id: { toHexString(): string } };

function mapDoc(doc: LeanAgencyAccount): StoredAgencyPayoutAccount {
  return {
    id: doc._id.toHexString(),
    workspaceId: doc.workspaceId.toHexString(),
    organizationId: doc.organizationId.toHexString(),
    provider: doc.provider,
    displayName: doc.displayName,
    contactEmail: doc.contactEmail,
    currency: doc.currency,
    externalAccountId: doc.externalAccountId,
    defaultPlatformFeeBps: doc.defaultPlatformFeeBps,
    gstin: doc.gstin,
    dataRegion: doc.dataRegion,
    status: doc.status,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function isDuplicateKeyError(err: unknown): boolean {
  return Boolean(
    err && typeof err === 'object' && 'code' in err && (err as { code?: unknown }).code === 11000
  );
}

export class MongoAgencySplitStore implements AgencySplitStore {
  async createAccount(input: CreateAgencyAccountInput): Promise<StoredAgencyPayoutAccount> {
    if (!isValidObjectIdValue(input.workspaceId) || !isValidObjectIdValue(input.organizationId)) {
      throw new AgencySplitError(400, 'Invalid workspace or organization ID', 'VALIDATION_ERROR');
    }
    try {
      const created = await AgencyPayoutAccountModel.create(input);
      return mapDoc(created.toObject() as LeanAgencyAccount);
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new AgencySplitError(
          409,
          'External payout account is already connected to this workspace',
          'ACCOUNT_CONFLICT'
        );
      }
      throw err;
    }
  }

  async findById(workspaceId: string, accountId: string): Promise<StoredAgencyPayoutAccount | null> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(accountId)) return null;
    const doc = await AgencyPayoutAccountModel.findOne({ workspaceId, _id: accountId }).lean();
    return doc ? mapDoc(doc as LeanAgencyAccount) : null;
  }

  async listByWorkspace(workspaceId: string): Promise<StoredAgencyPayoutAccount[]> {
    if (!isValidObjectIdValue(workspaceId)) return [];
    const docs = await AgencyPayoutAccountModel.find({ workspaceId }).sort({ createdAt: -1 }).lean();
    return docs.map((doc) => mapDoc(doc as LeanAgencyAccount));
  }
}
