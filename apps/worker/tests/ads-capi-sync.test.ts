import { describe, expect, it, vi } from 'vitest';
import {
  MetaAdsAdapter,
} from '../src/providers/meta-ads.adapter.js';
import { GoogleAdsAdapter } from '../src/providers/google-ads.adapter.js';
import { LinkedInAdsAdapter } from '../src/providers/linkedin-ads.adapter.js';
import {
  MetaCapiAdapter,
  GoogleEnhancedConversionsAdapter,
} from '../src/providers/capi.adapter.js';
import {
  XAnalyticsAdapter,
  XAnalyticsGateError,
} from '../src/providers/x-analytics.adapter.js';
import { executeAdsDispatchJob } from '../src/queues/ads-dispatch.worker.js';
import { executeAdsSyncJob } from '../src/queues/ads-sync.worker.js';
import { executeCapiDispatchJob } from '../src/queues/capi-dispatch.worker.js';
import { OutboxPoller, type OutboxRecord } from '../src/poller/outbox-poller.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('Phase 2 Paid Ads, CAPI, Hourly Sync & Gated X Analytics', () => {
  it('launches Meta, Google, and LinkedIn campaigns with verified remote IDs and updates status truthfully', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ id: 'meta_camp_1' }))
      .mockResolvedValueOnce(jsonResponse({ results: [{ resourceName: 'customers/123456/campaigns/999' }] }))
      .mockResolvedValueOnce(jsonResponse({ id: 'li_camp_77' }));

    const meta = new MetaAdsAdapter({ fetchImpl: fetchMock });
    const google = new GoogleAdsAdapter({ fetchImpl: fetchMock });
    const linkedin = new LinkedInAdsAdapter({ fetchImpl: fetchMock });

    const metaRes = await meta.launchCampaign({
      name: 'UK Dental Leads',
      objective: 'LEAD_GENERATION',
      currency: 'GBP',
      dailyBudgetMinor: 5000,
      targetCountries: ['GB'],
      credentials: { accessToken: 'meta-tok', adAccountId: 'act_111' },
    });
    expect(metaRes).toMatchObject({ externalCampaignId: 'meta_camp_1', status: 'ACTIVE' });

    const googleRes = await google.launchCampaign({
      name: 'US SaaS Search',
      objective: 'TRAFFIC',
      currency: 'USD',
      dailyBudgetMinor: 8000,
      targetCountries: ['US'],
      credentials: { accessToken: 'g-tok', developerToken: 'dev-1', customerId: '123-456-7890' },
    });
    expect(googleRes.externalCampaignId).toBe('customers/123456/campaigns/999');

    const liRes = await linkedin.launchCampaign({
      name: 'AU B2B ABM',
      objective: 'AWARENESS',
      currency: 'AUD',
      dailyBudgetMinor: 10000,
      targetCountries: ['AU'],
      credentials: { accessToken: 'li-tok', sponsoredAccountUrn: 'urn:li:sponsoredAccount:55' },
    });
    expect(liRes.externalCampaignId).toBe('li_camp_77');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('dispatches ads.campaign.launch and marks FAILED without faking success on upstream error', async () => {
    const saveOutcome = vi.fn().mockResolvedValue(undefined);
    const metaFailFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({ error: { message: 'Ad account disabled' } }, 400)
    );
    const metaOkFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ id: 'meta_camp_2' }))
      .mockResolvedValueOnce(jsonResponse({ success: true }));

    const resFail = await executeAdsDispatchJob(
      {
        eventType: 'ads.campaign.launch',
        workspaceId: 'ws-1',
        campaignId: 'camp-1',
        platform: 'meta_ads',
      },
      {
        loadCampaign: vi.fn().mockResolvedValue({
          id: 'camp-1',
          workspaceId: 'ws-1',
          platform: 'meta_ads',
          name: 'Fail Camp',
          objective: 'SALES_CONVERSIONS',
          currency: 'GBP',
          dailyBudgetMinor: 3000,
          targetCountries: ['GB'],
          status: 'LAUNCH_QUEUED',
        }),
        resolveAdCredentials: vi.fn().mockResolvedValue({ accessToken: 'tok', adAccountId: 'act_1' }),
        saveOutcome,
        meta: new MetaAdsAdapter({ fetchImpl: metaFailFetch }),
        google: new GoogleAdsAdapter({ fetchImpl: metaOkFetch }),
        linkedin: new LinkedInAdsAdapter({ fetchImpl: metaOkFetch }),
      }
    );
    expect(resFail.status).toBe('FAILED');
    expect(saveOutcome).toHaveBeenCalledWith('ws-1', 'camp-1', expect.objectContaining({ status: 'FAILED' }));

    const resOk = await executeAdsDispatchJob(
      {
        eventType: 'ads.campaign.launch',
        workspaceId: 'ws-1',
        campaignId: 'camp-2',
        platform: 'meta_ads',
      },
      {
        loadCampaign: vi.fn().mockResolvedValue({
          id: 'camp-2',
          workspaceId: 'ws-1',
          platform: 'meta_ads',
          name: 'Pass Camp',
          objective: 'SALES_CONVERSIONS',
          currency: 'GBP',
          dailyBudgetMinor: 3000,
          targetCountries: ['GB'],
          status: 'LAUNCH_QUEUED',
        }),
        resolveAdCredentials: vi.fn().mockResolvedValue({ accessToken: 'tok', adAccountId: 'act_1' }),
        saveOutcome,
        meta: new MetaAdsAdapter({ fetchImpl: metaOkFetch }),
        google: new GoogleAdsAdapter({ fetchImpl: metaOkFetch }),
        linkedin: new LinkedInAdsAdapter({ fetchImpl: metaOkFetch }),
      }
    );
    expect(resOk.status).toBe('ACTIVE');
    expect(resOk.externalCampaignId).toBe('meta_camp_2');
  });

  it('posts ONLY SHA-256 hashed user_data to Meta CAPI and Google Enhanced Conversions and updates ConversionEvent delivery', async () => {
    const capturedUrls: string[] = [];
    const capturedBodies: string[] = [];
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      capturedUrls.push(String(url));
      capturedBodies.push(String(init?.body ?? ''));
      if (String(url).includes('facebook.com')) {
        return jsonResponse({ events_received: 1, fbtrace_id: 'fbtrace_99' });
      }
      return jsonResponse({ results: [{ conversionAction: 'ca-1' }] });
    });

    const saveStatus = vi.fn().mockResolvedValue(undefined);
    const hashedEmail = 'b4c9a289323b21a01c3e940f150eb9b8c542587f1abfd8f0e1cc1ffc5e475514';
    const res = await executeCapiDispatchJob(
      {
        workspaceId: 'ws-1',
        conversionId: 'conv-1',
        targets: ['meta_capi', 'google_enhanced_conversions'],
      },
      {
        loadConversion: vi.fn().mockResolvedValue({
          id: 'conv-1',
          workspaceId: 'ws-1',
          idempotencyKey: 'capi:order-1',
          eventName: 'Purchase',
          eventTimeUnix: 1798800000,
          valueMinor: 4900,
          currency: 'GBP',
          fbp: 'fb.1.170000.1',
          gclid: 'gclid-123',
          hashedUserData: { em: hashedEmail },
        }),
        resolveTargetCredentials: vi.fn().mockImplementation(async (_ws, provider) => {
          if (provider === 'meta_ads') return { accessToken: 'meta-tok', pixelId: 'pix-1' };
          return { accessToken: 'g-tok', developerToken: 'dev-1', customerId: '123456', conversionActionId: 'ca-1' };
        }),
        saveDeliveryOutcome: saveStatus,
        metaCapi: new MetaCapiAdapter({ fetchImpl: fetchMock }),
        googleEnhanced: new GoogleEnhancedConversionsAdapter({ fetchImpl: fetchMock }),
      }
    );

    expect(res.deliveredTargets).toEqual(['meta_capi', 'google_enhanced_conversions']);
    expect(capturedUrls[0]).toContain('graph.facebook.com/v21.0/pix-1/events');
    expect(capturedBodies[0]).toContain(hashedEmail);
    expect(capturedBodies[0]).not.toContain('email');
    expect(capturedUrls[1]).toContain('googleads.googleapis.com');
    expect(saveStatus).toHaveBeenCalledWith(
      'ws-1',
      'conv-1',
      expect.objectContaining({ status: 'sent', metaTraceId: 'fbtrace_99' })
    );
  });

  it('fails closed X_BASIC_TIER_REQUIRED on X Free tier unless BYOK or xApiTier is Basic+', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        data: {
          id: 'tw-1',
          public_metrics: { impression_count: 1200, like_count: 45, retweet_count: 9, reply_count: 4 },
        },
      })
    );
    const adapter = new XAnalyticsAdapter({ fetchImpl: fetchMock });

    await expect(
      adapter.fetchTweetMetrics({
        tweetId: 'tw-1',
        authMode: 'oauth_managed',
        metadata: { xApiTier: 'free' },
        credentials: { accessToken: 'x-tok' },
      })
    ).rejects.toThrowError(XAnalyticsGateError);
    expect(fetchMock).not.toHaveBeenCalled();

    const byokMetrics = await adapter.fetchTweetMetrics({
      tweetId: 'tw-1',
      authMode: 'byo_app_credentials',
      metadata: {},
      credentials: { accessToken: 'x-byok-tok' },
    });
    expect(byokMetrics).toMatchObject({ tweetId: 'tw-1', impressions: 1200, likes: 45 });
  });

  it('syncs hourly metrics, computes CPL/ROAS, and triggers AUTO_PAUSED_CPA pause when threshold breaches', async () => {
    const upsertDaily = vi.fn().mockResolvedValue(undefined);
    const evaluateAutoPause = vi.fn().mockResolvedValue({ paused: true });
    const pauseRemote = vi.fn().mockResolvedValue({ status: 'PAUSED' });
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        data: [
          {
            spend: '35.00',
            impressions: '2000',
            clicks: '100',
            actions: [{ action_type: 'lead', value: '1' }],
            action_values: [{ action_type: 'purchase', value: '70.00' }],
          },
        ],
      })
    );

    const summary = await executeAdsSyncJob(
      { workspaceId: 'ws-1', dateKey: '2027-01-01' },
      {
        listActiveCampaigns: vi.fn().mockResolvedValue([
          {
            id: 'camp-sync-1',
            workspaceId: 'ws-1',
            platform: 'meta_ads',
            externalCampaignId: 'meta_camp_99',
            currency: 'GBP',
            dailyBudgetMinor: 5000,
            maxCpaMinor: 2000,
            status: 'ACTIVE',
          },
        ]),
        resolveAdCredentials: vi.fn().mockResolvedValue({ accessToken: 'tok', adAccountId: 'act_1' }),
        upsertDailyMetrics: upsertDaily,
        evaluateAutoPause,
        meta: new MetaAdsAdapter({ fetchImpl: fetchMock, pauseOverride: pauseRemote }),
        google: new GoogleAdsAdapter({ fetchImpl: fetchMock }),
        linkedin: new LinkedInAdsAdapter({ fetchImpl: fetchMock }),
      }
    );

    expect(summary.synced).toBe(1);
    expect(summary.autoPaused).toBe(1);
    expect(upsertDaily).toHaveBeenCalledWith(
      expect.objectContaining({
        spendMinor: 3500,
        conversions: 1,
        cplMinor: 3500,
        roas: 2,
      })
    );
    expect(evaluateAutoPause).toHaveBeenCalled();
  });

  it('routes Phase 2 outbox events to ads-dispatch and capi-dispatch queues', async () => {
    const adsAdd = vi.fn().mockResolvedValue({ id: 'q1' });
    const capiAdd = vi.fn().mockResolvedValue({ id: 'q2' });
    const markDispatched = vi.fn().mockResolvedValue(undefined);
    const events: OutboxRecord[] = [
      {
        id: 'ob-ads-1',
        workspaceId: 'ws-1',
        eventType: 'ads.campaign.launch',
        aggregateType: 'ad_campaign',
        aggregateId: 'camp-1',
        idempotencyKey: 'ads.campaign.launch:camp-1',
        payload: { campaignId: 'camp-1', platform: 'meta_ads' },
        status: 'pending',
        attempts: 0,
      },
      {
        id: 'ob-capi-1',
        workspaceId: 'ws-1',
        eventType: 'conversion.dispatch.requested',
        aggregateType: 'conversion_event',
        aggregateId: 'conv-1',
        idempotencyKey: 'conversion.dispatch.requested:conv-1',
        payload: { conversionId: 'conv-1', targets: ['meta_capi'] },
        status: 'pending',
        attempts: 0,
      },
    ];

    const poller = new OutboxPoller({
      store: {
        findDuePending: vi.fn().mockResolvedValue(events),
        markDispatched,
        markRetryOrFailed: vi.fn(),
      },
      queues: {
        'social-publish': { add: vi.fn() },
        'omnichannel-dispatch': { add: vi.fn() },
        'ads-dispatch': { add: adsAdd },
        'capi-dispatch': { add: capiAdd },
      },
    });

    const res = await poller.pollOnce();
    expect(res.dispatched).toBe(2);
    expect(adsAdd).toHaveBeenCalledTimes(1);
    expect(capiAdd).toHaveBeenCalledTimes(1);
  });

  it('does not swallow remote CPA pause errors and fails status_update without externalCampaignId cleanly', async () => {
    const enqueuePauseFallback = vi.fn().mockRejectedValue(new Error('Outbox unavailable'));
    const pauseRemote = vi.fn().mockRejectedValue(new Error('Meta 429 rate limited'));
    const syncRes = await executeAdsSyncJob(
      { workspaceId: 'ws-1', dateKey: '2027-01-01' },
      {
        listActiveCampaigns: vi.fn().mockResolvedValue([
          {
            id: 'camp-sync-fail',
            workspaceId: 'ws-1',
            platform: 'meta_ads',
            externalCampaignId: 'meta_camp_err',
            currency: 'GBP',
            dailyBudgetMinor: 5000,
            maxCpaMinor: 2000,
            status: 'ACTIVE',
          },
        ]),
        resolveAdCredentials: vi.fn().mockResolvedValue({ accessToken: 'tok', adAccountId: 'act_1' }),
        upsertDailyMetrics: vi.fn().mockResolvedValue(undefined),
        evaluateAutoPause: vi.fn().mockResolvedValue({ paused: true }),
        enqueuePauseFallback,
        meta: new MetaAdsAdapter({
          fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(
            jsonResponse({ data: [{ spend: '40.00', impressions: '1000', clicks: '50', actions: [{ action_type: 'lead', value: '1' }] }] })
          ),
          pauseOverride: pauseRemote,
        }),
        google: new GoogleAdsAdapter(),
        linkedin: new LinkedInAdsAdapter(),
      }
    );
    expect(syncRes.autoPaused).toBe(0);
    expect(syncRes.errors).toBe(1);
    expect(enqueuePauseFallback).toHaveBeenCalledTimes(1);

    const launchSpy = vi.fn();
    const saveOutcome = vi.fn().mockResolvedValue(undefined);
    const statusErrRes = await executeAdsDispatchJob(
      {
        eventType: 'ads.campaign.status_update',
        workspaceId: 'ws-1',
        campaignId: 'camp-no-ext',
        platform: 'meta_ads',
        targetStatus: 'PAUSED',
      },
      {
        loadCampaign: vi.fn().mockResolvedValue({
          id: 'camp-no-ext',
          workspaceId: 'ws-1',
          platform: 'meta_ads',
          name: 'Unlaunched',
          objective: 'LEAD_GENERATION',
          currency: 'GBP',
          dailyBudgetMinor: 5000,
          targetCountries: ['GB'],
          status: 'ACTIVE',
        }),
        resolveAdCredentials: vi.fn().mockResolvedValue({ accessToken: 'tok', adAccountId: 'act_1' }),
        saveOutcome,
        meta: {
          platform: 'meta_ads',
          launchCampaign: launchSpy,
          updateStatus: vi.fn(),
          fetchDailyMetrics: vi.fn(),
        },
      }
    );
    expect(statusErrRes.status).toBe('FAILED');
    expect(launchSpy).not.toHaveBeenCalled();
  });

  it('supports Meta CAPI capiAccessToken/metaPixelId, Google Enhanced Conversions datetime/OAuth/conversionAction, LinkedIn PARTIAL_UPDATE, and partial CAPI errors', async () => {
    const requests: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      requests.push({
        url: String(url),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: String(init?.body ?? ''),
      });
      if (String(url).includes('oauth2.googleapis.com/token')) {
        return jsonResponse({ access_token: 'minted-google-access-token' });
      }
      if (String(url).includes('facebook.com')) {
        return jsonResponse({ events_received: 1, fbtrace_id: 'fbtrace_capi_alt' });
      }
      if (String(url).includes('googleads.googleapis.com')) {
        return jsonResponse({ error: { message: 'Temporary GAds outage' } }, 503);
      }
      return jsonResponse({});
    });

    const linkedin = new LinkedInAdsAdapter({ fetchImpl: fetchMock });
    await linkedin.updateStatus({
      externalCampaignId: 'li_1',
      status: 'PAUSED',
      credentials: { accessToken: 'li-tok', sponsoredAccountUrn: 'urn:li:sponsoredAccount:1' },
    });
    expect(requests[0]?.headers['X-RestLi-Method']).toBe('PARTIAL_UPDATE');

    const resolveTargetCredentials = vi.fn().mockImplementation(async (_ws, provider) => {
      if (provider === 'meta_ads') return { capiAccessToken: 'meta-capi-only', metaPixelId: 'pix-meta-2' };
      return {
        refreshToken: 'g-refresh-only',
        clientId: 'g-cid',
        clientSecret: 'g-csec',
        developerToken: 'g-dev',
        customerId: '123456',
        conversionAction: 'ca-alias',
      };
    });

    const saveDeliveryOutcome = vi.fn().mockResolvedValue(undefined);
    const capiRes = await executeCapiDispatchJob(
      {
        workspaceId: 'ws-1',
        conversionId: 'conv-partial',
        destinationTargets: [
          { destination: 'meta_capi', integrationId: 'int-meta', pixelId: 'pix-meta-2' },
          { destination: 'google_enhanced_conversions', integrationId: 'int-g', customerId: '123456', conversionActionId: 'ca-alias' },
        ],
      },
      {
        loadConversion: vi.fn().mockResolvedValue({
          id: 'conv-partial',
          workspaceId: 'ws-1',
          idempotencyKey: 'capi:partial-1',
          eventName: 'Purchase',
          eventTimeUnix: 1798800000,
          hashedUserData: { em: 'b4c9a289323b21a01c3e940f150eb9b8c542587f1abfd8f0e1cc1ffc5e475514' },
        }),
        resolveTargetCredentials,
        saveDeliveryOutcome,
        metaCapi: new MetaCapiAdapter({ fetchImpl: fetchMock }),
        googleEnhanced: new GoogleEnhancedConversionsAdapter({ fetchImpl: fetchMock }),
      }
    );

    expect(capiRes.status).toBe('failed');
    expect(capiRes.deliveredTargets).toEqual(['meta_capi']);
    expect(capiRes.metaTraceId).toBe('fbtrace_capi_alt');
    expect(resolveTargetCredentials).toHaveBeenCalledWith(
      'ws-1',
      'meta_ads',
      expect.objectContaining({ integrationId: 'int-meta', pixelId: 'pix-meta-2' })
    );
    const googleReq = requests.find((r) => r.url.includes('uploadClickConversions'));
    expect(googleReq?.body).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\+00:00/);
    expect(googleReq?.body).not.toMatch(/Z"/);
  });
});
