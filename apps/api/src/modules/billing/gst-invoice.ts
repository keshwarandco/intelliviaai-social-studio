export const INDIA_GST_RATE = 0.18;
export const INDIA_GST_PERCENT = 18;
export const INDIA_SAAS_SAC_CODE = '998314' as const;
export const INDIA_GST_TAX_LABEL = '18% GST (SAC 998314)' as const;

const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
const STATE_CODE_REGEX = /^[0-9]{2}$/;

export class BillingError extends Error {
  public readonly statusCode: number;
  public readonly code?: string;

  constructor(statusCode: number, message: string, code?: string) {
    super(message);
    this.name = 'BillingError';
    this.statusCode = statusCode;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface IndiaGstInvoiceOptions {
  /** Two-digit GST supplier state code (e.g. '07' for Delhi, '27' for Maharashtra). */
  supplierStateCode?: string;
}

export interface IndiaGstInvoiceSummary {
  baseAmountPaise: number;
  gstRate: number;
  gstPercent: number;
  gstAmountPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
  currency: 'INR';
  sacCode: typeof INDIA_SAAS_SAC_CODE;
  taxLabel: typeof INDIA_GST_TAX_LABEL;
  supplyType: 'intra_state' | 'inter_state';
  placeOfSupplyStateCode?: string;
  gstin?: string;
}

/**
 * Computes an India 18% GST SaaS invoice summary (SAC 998314) using integer paise math.
 * Splits into CGST + SGST when supplierStateCode matches the customer GSTIN state code;
 * otherwise applies IGST.
 */
export function buildIndiaGstInvoiceSummary(
  amountInrPaise: number,
  gstin?: string,
  options?: IndiaGstInvoiceOptions
): IndiaGstInvoiceSummary {
  if (!Number.isInteger(amountInrPaise) || amountInrPaise < 0) {
    throw new BillingError(400, 'amountInrPaise must be a non-negative integer', 'INVALID_AMOUNT');
  }

  let normalizedGstin: string | undefined;
  let placeOfSupplyStateCode: string | undefined;
  if (gstin !== undefined) {
    const trimmed = gstin.trim().toUpperCase();
    if (trimmed.length > 0) {
      if (!GSTIN_REGEX.test(trimmed)) {
        throw new BillingError(400, 'Invalid GSTIN format', 'INVALID_GSTIN');
      }
      normalizedGstin = trimmed;
      placeOfSupplyStateCode = trimmed.slice(0, 2);
    }
  }

  const supplierStateCode = options?.supplierStateCode?.trim();
  if (supplierStateCode !== undefined && supplierStateCode.length > 0 && !STATE_CODE_REGEX.test(supplierStateCode)) {
    throw new BillingError(400, 'Invalid GST supplier state code', 'INVALID_SUPPLIER_STATE');
  }

  const gstAmountPaise = Math.round((amountInrPaise * INDIA_GST_PERCENT) / 100);
  const totalPaise = amountInrPaise + gstAmountPaise;

  const isIntraState =
    Boolean(supplierStateCode) &&
    Boolean(placeOfSupplyStateCode) &&
    supplierStateCode === placeOfSupplyStateCode;

  const cgstPaise = isIntraState ? Math.floor(gstAmountPaise / 2) : 0;
  const sgstPaise = isIntraState ? gstAmountPaise - cgstPaise : 0;
  const igstPaise = isIntraState ? 0 : gstAmountPaise;

  return {
    baseAmountPaise: amountInrPaise,
    gstRate: INDIA_GST_RATE,
    gstPercent: INDIA_GST_PERCENT,
    gstAmountPaise,
    cgstPaise,
    sgstPaise,
    igstPaise,
    totalPaise,
    currency: 'INR',
    sacCode: INDIA_SAAS_SAC_CODE,
    taxLabel: INDIA_GST_TAX_LABEL,
    supplyType: isIntraState ? 'intra_state' : 'inter_state',
    ...(placeOfSupplyStateCode ? { placeOfSupplyStateCode } : {}),
    ...(normalizedGstin ? { gstin: normalizedGstin } : {}),
  };
}
