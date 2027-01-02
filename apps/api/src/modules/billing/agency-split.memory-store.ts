import mongoose from 'mongoose';
import {
  AgencySplitError,
  type AgencySplitStore,
  type CreateAgencyAccountInput,
  type StoredAgencyPayoutAccount,
} from './agency-split.types.js';

function cloneAccount(doc: StoredAgencyPayoutAccount): StoredAgencyPayoutAccount {
  return { ...doc };
}

export class InMemoryAgencySplitStore implements AgencySplitStore {
  private readonly items = new Map<string, StoredAgencyPayoutAccount>();

  async createAccount(input: CreateAgencyAccountInput): Promise<StoredAgencyPayoutAccount> {
    if (input.externalAccountId) {
      const duplicate = [...this.items.values()].find(
        (item) =>
          item.workspaceId === input.workspaceId &&
          item.provider === input.provider &&
          item.externalAccountId === input.externalAccountId
      );
      if (duplicate) {
        throw new AgencySplitError(
          409,
          'External payout account is already connected to this workspace',
          'ACCOUNT_CONFLICT'
        );
      }
    }

    const now = new Date();
    const record: StoredAgencyPayoutAccount = {
      id: new mongoose.Types.ObjectId().toHexString(),
      ...input,
      createdAt: now,
      updatedAt: now,
    };
    this.items.set(record.id, record);
    return cloneAccount(record);
  }

  async findById(workspaceId: string, accountId: string): Promise<StoredAgencyPayoutAccount | null> {
    const found = this.items.get(accountId);
    if (!found || found.workspaceId !== workspaceId) return null;
    return cloneAccount(found);
  }

  async listByWorkspace(workspaceId: string): Promise<StoredAgencyPayoutAccount[]> {
    return [...this.items.values()]
      .filter((item) => item.workspaceId === workspaceId)
      .map(cloneAccount);
  }
}
