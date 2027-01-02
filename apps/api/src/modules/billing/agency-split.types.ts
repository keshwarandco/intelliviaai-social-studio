import type { AgencyPayoutProvider, DataRegion, SupportedCurrency } from '@intellivia/shared';
import type { AgencyPayoutAccountStatus } from '../../models/agency-payout-account.model.js';
import type { IndiaGstInvoiceSummary } from './gst-invoice.js';

export class AgencySplitError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, message: string, code = 'AGENCY_SPLIT_ERROR') {
    super(message);
    this.name = 'AgencySplitError';
    this.statusCode = statusCode;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface StoredAgencyPayoutAccount {
  id: string;
  workspaceId: string;
  organizationId: string;
  provider: AgencyPayoutProvider;
  displayName: string;
  contactEmail: string;
  currency: SupportedCurrency;
  externalAccountId?: string;
  defaultPlatformFeeBps: number;
  gstin?: string;
  dataRegion?: DataRegion;
  status: AgencyPayoutAccountStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface PublicAgencyPayoutAccount {
  id: string;
  workspaceId: string;
  organizationId: string;
  provider: AgencyPayoutProvider;
  displayName: string;
  contactEmail: string;
  currency: SupportedCurrency;
  externalAccountId?: string;
  defaultPlatformFeeBps: number;
  gstin?: string;
  dataRegion?: DataRegion;
  status: AgencyPayoutAccountStatus;
  createdAt: string;
  updatedAt: string;
}

export function toPublicAgencyAccount(doc: StoredAgencyPayoutAccount): PublicAgencyPayoutAccount {
  return {
    id: doc.id,
    workspaceId: doc.workspaceId,
    organizationId: doc.organizationId,
    provider: doc.provider,
    displayName: doc.displayName,
    contactEmail: doc.contactEmail,
    currency: doc.currency,
    ...(doc.externalAccountId ? { externalAccountId: doc.externalAccountId } : {}),
    defaultPlatformFeeBps: doc.defaultPlatformFeeBps,
    ...(doc.gstin ? { gstin: doc.gstin } : {}),
    ...(doc.dataRegion ? { dataRegion: doc.dataRegion } : {}),
    status: doc.status,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

export interface CreateAgencyAccountInput {
  workspaceId: string;
  organizationId: string;
  provider: AgencyPayoutProvider;
  displayName: string;
  contactEmail: string;
  currency: SupportedCurrency;
  externalAccountId?: string;
  defaultPlatformFeeBps: number;
  gstin?: string;
  dataRegion?: DataRegion;
  status: AgencyPayoutAccountStatus;
}

export interface AgencySplitStore {
  createAccount(input: CreateAgencyAccountInput): Promise<StoredAgencyPayoutAccount>;
  findById(workspaceId: string, accountId: string): Promise<StoredAgencyPayoutAccount | null>;
  listByWorkspace(workspaceId: string): Promise<StoredAgencyPayoutAccount[]>;
}

export interface AgencySplitCheckoutSummary {
  provider: AgencyPayoutProvider;
  providerReferenceId: string;
  checkoutUrl?: string;
  currency: SupportedCurrency;
  totalAmountMinor: number;
  platformFeeMinor: number;
  merchantNetMinor: number;
  taxSystem: 'stripe_tax' | 'india_gst';
  gstSummary?: IndiaGstInvoiceSummary;
}
