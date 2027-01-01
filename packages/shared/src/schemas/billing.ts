import { z } from 'zod';
import { SupportedCurrencySchema, TargetCountrySchema } from '../constants/markets.js';
import { httpUrlSchema } from './common.js';

export const PAYMENT_GATEWAYS = ['stripe', 'razorpay'] as const;
export type PaymentGatewayType = (typeof PAYMENT_GATEWAYS)[number];
export const PaymentGatewaySchema = z.enum(PAYMENT_GATEWAYS);

export const CREDIT_CATEGORIES = [
  'ai_copy',
  'ai_image',
  'ai_video',
  'email_send',
  'sms_send',
  'whatsapp_send',
  'rcs_send',
] as const;
export type CreditCategory = (typeof CREDIT_CATEGORIES)[number];
export const CreditCategorySchema = z.enum(CREDIT_CATEGORIES);

export const CreditReservationInputSchema = z.object({
  organizationId: z.string().trim().min(1),
  workspaceId: z.string().trim().min(1),
  idempotencyKey: z.string().trim().min(1),
  amount: z.number().int().positive(),
  category: CreditCategorySchema,
  byokBypass: z.boolean().default(false),
});
export type CreditReservationInput = z.infer<typeof CreditReservationInputSchema>;

export const CheckoutSessionInputSchema = z.object({
  organizationId: z.string().trim().min(1),
  country: TargetCountrySchema,
  planCode: z.string().trim().min(1),
  billingCycle: z.enum(['monthly', 'annual']).default('monthly'),
  gstin: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/, 'Invalid GSTIN format')
    .optional(),
  vatNumber: z.string().trim().max(40).optional(),
  successUrl: httpUrlSchema.optional(),
  cancelUrl: httpUrlSchema.optional(),
});
export type CheckoutSessionInput = z.infer<typeof CheckoutSessionInputSchema>;

export const BillingSummarySchema = z.object({
  organizationId: z.string().min(1),
  gateway: PaymentGatewaySchema,
  currency: SupportedCurrencySchema,
  creditBalance: z.number().int().nonnegative(),
  planCode: z.string(),
  subscriptionStatus: z.enum(['trialing', 'active', 'past_due', 'canceled', 'inactive']),
});
export type BillingSummary = z.infer<typeof BillingSummarySchema>;
