import { describe, expect, it } from 'vitest';
import {
  AdCampaignCreateSchema,
  AttributionQuerySchema,
  ConversionEventCreateSchema,
  CustomDomainCreateSchema,
  FunnelCreateSchema,
  InboxNoteSchema,
  InboxReplySchema,
  JourneyCreateSchema,
  SeoArticleCreateSchema,
  hasJourneyCycle,
  roleHasPermission,
  splitLinearAttributionMinor,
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
    expect(indiaApprover.canReplyInbox).toBe(false);
    expect(indiaApprover.canManageFunnels).toBe(false);
    expect(indiaApprover.regulationProfile.paymentGateway).toBe('razorpay');
    expect(indiaApprover.regulationProfile.requiresDltSms).toBe(true);
    expect(indiaApprover.supportedCountries).toHaveLength(7);

    const creator = buildMobileShellSnapshot({
      country: 'GB',
      role: 'CREATOR',
    });
    expect(creator.canApprovePosts).toBe(false);
    expect(creator.canReplyInbox).toBe(false);
    expect(creator.regulationProfile.paymentGateway).toBe('stripe');

    const inboxAgent = buildMobileShellSnapshot({
      country: 'GB',
      role: 'INBOX_AGENT',
    });
    expect(inboxAgent.canReadInbox).toBe(true);
    expect(inboxAgent.canReplyInbox).toBe(true);
    expect(inboxAgent.canManageFunnels).toBe(false);
    expect(inboxAgent.canReadAnalytics).toBe(false);

    const analyst = buildMobileShellSnapshot({
      country: 'US',
      role: 'ANALYST_READONLY',
    });
    expect(analyst.canReadInbox).toBe(true);
    expect(analyst.canReplyInbox).toBe(false);
    expect(analyst.canManageFunnels).toBe(false);
    expect(analyst.canReadAnalytics).toBe(true);

    const manager = buildMobileShellSnapshot({
      country: 'EU',
      role: 'MARKETING_MANAGER',
    });
    expect(manager.canReplyInbox).toBe(true);
    expect(manager.canManageJourneys).toBe(true);
    expect(manager.canManageFunnels).toBe(true);
    expect(manager.canManageSeo).toBe(true);
    expect(manager.inboxChannels).toContain('whatsapp');
    expect(manager.attributionModels).toEqual(['first_touch', 'last_touch', 'linear']);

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

  it('validates Phase 3 Inbox, Journeys, Funnels, CNAMEs, SEO & Attribution shared contracts', () => {
    expect(
      InboxReplySchema.safeParse({
        body: 'Thanks for reaching out!',
        channel: 'whatsapp',
        isAiGenerated: true,
      }).success
    ).toBe(true);
    expect(InboxNoteSchema.safeParse({ body: 'Internal escalation', isInternal: true }).success).toBe(true);

    expect(
      JourneyCreateSchema.safeParse({
        name: 'Welcome',
        trigger: 'form.submitted',
        nodes: [
          { id: 'n1', type: 'trigger', config: {} },
          { id: 'n2', type: 'send_message', config: { channel: 'email' } },
        ],
        edges: [{ source: 'n1', target: 'n2' }],
      }).success
    ).toBe(true);
    expect(hasJourneyCycle([{ id: 'a' }, { id: 'b' }], [{ source: 'a', target: 'b' }, { source: 'b', target: 'a' }])).toBe(
      true
    );

    expect(
      FunnelCreateSchema.safeParse({
        name: 'Spring Offer',
        slug: 'spring-offer',
        blocks: [{ id: 'b1', type: 'hero', props: {} }],
      }).success
    ).toBe(true);
    expect(
      CustomDomainCreateSchema.safeParse({
        hostname: 'offers.clinic.co.uk',
        purpose: 'funnel',
        provider: 'cloudflare_saas',
      }).success
    ).toBe(true);
    expect(
      CustomDomainCreateSchema.safeParse({
        hostname: 'evil.intelliviaai.com',
        purpose: 'funnel',
        provider: 'cloudflare_saas',
      }).success
    ).toBe(false);

    expect(
      SeoArticleCreateSchema.safeParse({
        title: 'Implant Guide',
        slug: 'implant-guide',
        targetKeyword: 'dental implants',
        contentMarkdown: '# Guide',
      }).success
    ).toBe(true);
    expect(AttributionQuerySchema.safeParse({ model: 'linear' }).success).toBe(true);
    expect(splitLinearAttributionMinor(100, 3)).toEqual([34, 33, 33]);
  });
});
