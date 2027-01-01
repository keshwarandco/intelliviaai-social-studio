import { describe, expect, it } from 'vitest';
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
    expect(indiaApprover.regulationProfile.paymentGateway).toBe('razorpay');
    expect(indiaApprover.regulationProfile.requiresDltSms).toBe(true);
    expect(indiaApprover.supportedCountries).toHaveLength(7);

    const creator = buildMobileShellSnapshot({
      country: 'GB',
      role: 'CREATOR',
    });
    expect(creator.canApprovePosts).toBe(false);
    expect(creator.regulationProfile.paymentGateway).toBe('stripe');
  });
});
