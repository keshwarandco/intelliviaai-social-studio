import { describe, expect, it } from 'vitest';
import {
  AdCampaignCreateSchema,
  ConversionEventCreateSchema,
  roleHasPermission,
} from '@intellivia/shared';
import { buildMobileShellSnapshot } from '../src/App.js';

describe('@intellivia/mobile shared contract skeleton', () => {
  it('enforces @intellivia/shared RBAC and 7-country regulation routing without native bloat', () => {
    const indiaApprover = buildMobileShellSnapshot({
      workspaceName: 'Mumbai Studio',
      country: 'IN',
      role: 'APPROVER',
    });

    expect(indiaApprover.internalPushChannel).toBe('expo_push');
    expect(indiaApprover.canApprovePosts).toBe(true);
    expect(indiaApprover.canManageBilling).toBe(false);
    expect(indiaApprover.canManageAds).toBe(false);
    expect(indiaApprover.canReadAds).toBe(true);
    expect(indiaApprover.regulationProfile.paymentGateway).toBe('razorpay');
    expect(indiaApprover.regulationProfile.requiresDltSms).toBe(true);
    expect(indiaApprover.supportedCountries).toHaveLength(7);

    const creator = buildMobileShellSnapshot({
      country: 'GB',
      role: 'CREATOR',
    });
    expect(creator.canApprovePosts).toBe(false);
    expect(creator.regulationProfile.paymentGateway).toBe('stripe');

    expect(roleHasPermission('MARKETING_MANAGER', 'ads:manage')).toBe(true);
    expect(
      AdCampaignCreateSchema.safeParse({
        platform: 'meta_ads',
        name: 'Mobile Boost',
        objective: 'SALES_CONVERSIONS',
        currency: 'GBP',
        dailyBudgetMinor: 2500,
        targetCountries: ['GB'],
      }).success
    ).toBe(true);
    expect(
      ConversionEventCreateSchema.safeParse({
        idempotencyKey: 'mob-conv-1',
        source: 'api',
        eventName: 'Lead',
        email: 'lead@example.com',
      }).success
    ).toBe(true);
  });
});
