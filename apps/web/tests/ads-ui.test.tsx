// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import AdsPage from '../src/app/(dashboard)/ads/page';
import StudioPage from '../src/app/(dashboard)/studio/page';
import CalendarPage from '../src/app/(dashboard)/calendar/page';
import { WorkspaceProvider } from '../src/lib/workspace-context';
import { apiClient } from '../src/lib/api-client';
import { WorkspaceSwitcher } from '../src/components/workspace-switcher/workspace-switcher';
import { buildValidatedMetadata, INTEGRATION_PROVIDER_OPTIONS } from '../src/lib/provider-credentials';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe('Phase 2 Web UI — Paid Ads (/ads), Runway Video Studio, Multi-Ratio Pack & Calendar Boost', () => {
  it('exposes Phase 2 ad/social providers and xApiTier metadata cleanly', () => {
    expect(INTEGRATION_PROVIDER_OPTIONS).toEqual(
      expect.arrayContaining(['meta_ads', 'google_ads', 'linkedin_ads', 'tiktok', 'pinterest'])
    );
    expect(buildValidatedMetadata('x_twitter', { xApiTier: 'basic' })).toEqual({ xApiTier: 'basic' });
  });

  it('enforces ANALYST_READONLY read-only /ads view vs MARKETING_MANAGER launch & pause controls and cancels stale workspace fetches', async () => {
    apiClient.setSession('tok-ads', 'ws-gb');
    vi.spyOn(apiClient, 'getBillingSummary').mockRejectedValue(new Error('skip billing in ads test'));

    const signals: AbortSignal[] = [];
    let resolveFirstFetch!: (val: { campaigns: never[] }) => void;

    vi.spyOn(apiClient, 'listWorkspaces').mockResolvedValue({
      workspaces: [
        {
          organizationId: 'org-1',
          workspaceId: 'ws-gb',
          name: 'UK Studio',
          slug: 'uk-studio',
          country: 'GB',
          currency: 'GBP',
          timezone: 'Europe/London',
          locale: 'en-GB',
          dataRegion: 'uk-eu',
          role: 'ANALYST_READONLY',
        },
        {
          organizationId: 'org-1',
          workspaceId: 'ws-us',
          name: 'US Agency',
          slug: 'us-agency',
          country: 'US',
          currency: 'USD',
          timezone: 'America/New_York',
          locale: 'en-US',
          dataRegion: 'us-ca',
          role: 'MARKETING_MANAGER',
        },
      ],
    });

    vi.spyOn(apiClient, 'listCampaigns').mockImplementation((opts) => {
      if (opts?.signal) signals.push(opts.signal);
      if (signals.length === 1) {
        return new Promise((resolve) => {
          resolveFirstFetch = resolve as (val: { campaigns: never[] }) => void;
        });
      }
      return Promise.resolve({
        campaigns: [
          {
            id: 'camp-us-1',
            workspaceId: 'ws-us',
            platform: 'meta_ads',
            name: 'US Search Winners',
            objective: 'SALES_CONVERSIONS',
            currency: 'USD',
            dailyBudgetMinor: 10000,
            status: 'ACTIVE',
            targetCountries: ['US'],
            latestMetrics: {
              spendMinor: 4000,
              impressions: 2500,
              clicks: 90,
              conversions: 4,
              revenueMinor: 16000,
              cpcMinor: 44,
              cpmMinor: 1600,
              ctrPercent: 3.6,
              cplMinor: 1000,
              roas: 4,
            },
            createdAt: '2027-01-01T00:00:00.000Z',
            updatedAt: '2027-01-01T00:00:00.000Z',
          },
        ],
      });
    });

    vi.spyOn(apiClient, 'listConversions').mockResolvedValue({ conversions: [] });
    vi.spyOn(apiClient, 'createCampaign').mockResolvedValue({
      campaign: {
        id: 'camp-us-new',
        workspaceId: 'ws-us',
        platform: 'google_ads',
        name: 'Q2 Dental PMax',
        objective: 'LEAD_GENERATION',
        currency: 'USD',
        dailyBudgetMinor: 5000,
        status: 'LAUNCH_QUEUED',
        targetCountries: ['US'],
        latestMetrics: {
          spendMinor: 0,
          impressions: 0,
          clicks: 0,
          conversions: 0,
          revenueMinor: 0,
          cpcMinor: 0,
          cpmMinor: 0,
          ctrPercent: 0,
          cplMinor: 0,
          roas: 0,
        },
        createdAt: '2027-01-01T00:00:00.000Z',
        updatedAt: '2027-01-01T00:00:00.000Z',
      },
    });
    const toggleSpy = vi.spyOn(apiClient, 'toggleCampaignStatus').mockResolvedValue({
      campaign: {
        id: 'camp-us-1',
        workspaceId: 'ws-us',
        platform: 'meta_ads',
        name: 'US Search Winners',
        objective: 'SALES_CONVERSIONS',
        currency: 'USD',
        dailyBudgetMinor: 10000,
        status: 'PAUSED',
        targetCountries: ['US'],
        latestMetrics: {
          spendMinor: 4000,
          impressions: 2500,
          clicks: 90,
          conversions: 4,
          revenueMinor: 16000,
          cpcMinor: 44,
          cpmMinor: 1600,
          ctrPercent: 3.6,
          cplMinor: 1000,
          roas: 4,
        },
        createdAt: '2027-01-01T00:00:00.000Z',
        updatedAt: '2027-01-01T00:00:00.000Z',
      },
    });

    render(
      <WorkspaceProvider>
        <WorkspaceSwitcher />
        <AdsPage />
      </WorkspaceProvider>
    );

    await waitFor(() => expect(apiClient.listCampaigns).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('button', { name: /Launch Ad Campaign/i })).toBeNull();

    // Switch workspace before first response settles -> aborts stale signal and allows manager controls
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: /Active Workspace/i })).toBeInTheDocument()
    );
    fireEvent.change(screen.getByRole('combobox', { name: /Active Workspace/i }), {
      target: { value: 'ws-us' },
    });

    await waitFor(() => expect(screen.getByText('US Search Winners')).toBeInTheDocument());
    expect(signals[0]?.aborted).toBe(true);
    resolveFirstFetch?.({ campaigns: [] });

    const pauseBtn = screen.getByRole('button', { name: /Pause Campaign/i });
    fireEvent.click(pauseBtn);
    await waitFor(() => expect(toggleSpy).toHaveBeenCalledWith('camp-us-1', 'PAUSED'));
  });

  it('supports Runway seedance2_5 video generation and Multi-Ratio Pack tabs in /studio + Boost Post in /calendar', async () => {
    apiClient.setSession('tok-studio', 'ws-gb');
    vi.spyOn(apiClient, 'getBillingSummary').mockRejectedValue(new Error('skip billing in ads test'));

    vi.spyOn(apiClient, 'listWorkspaces').mockResolvedValue({
      workspaces: [
        {
          organizationId: 'org-1',
          workspaceId: 'ws-gb',
          name: 'UK Studio',
          slug: 'uk-studio',
          country: 'GB',
          currency: 'GBP',
          timezone: 'Europe/London',
          locale: 'en-GB',
          dataRegion: 'uk-eu',
          role: 'MARKETING_MANAGER',
        },
      ],
    });
    const genVideoSpy = vi.spyOn(apiClient, 'generateVideo').mockResolvedValue({
      taskId: 'rw-task-1',
      status: 'queued',
      provider: 'runway',
      model: 'seedance2_5',
      isAiGenerated: true,
      byokBypass: false,
      creditsUsed: 15,
    });
    const genPackSpy = vi.spyOn(apiClient, 'generateCreativePack').mockResolvedValue({
      cards: [
        { format: '1:1', url: 'https://app.intelliviaai.com/api/og/creative?format=1%3A1', width: 1080, height: 1080 },
        { format: '4:5', url: 'https://app.intelliviaai.com/api/og/creative?format=4%3A5', width: 1080, height: 1350 },
        { format: '9:16', url: 'https://app.intelliviaai.com/api/og/creative?format=9%3A16', width: 1080, height: 1920 },
        { format: '16:9', url: 'https://app.intelliviaai.com/api/og/creative?format=16%3A9', width: 1200, height: 675 },
      ],
    });

    render(
      <WorkspaceProvider>
        <StudioPage />
      </WorkspaceProvider>
    );

    await waitFor(() => expect(apiClient.listWorkspaces).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: /Video \(seedance2_5\)/i }));
    fireEvent.click(screen.getByRole('button', { name: /Generate Runway Video/i }));
    await waitFor(() => expect(genVideoSpy).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: /Multi-Ratio Pack/i }));
    fireEvent.click(screen.getByRole('button', { name: /Generate 4-Format Pack/i }));
    await waitFor(() => expect(genPackSpy).toHaveBeenCalled());

    cleanup();
    vi.spyOn(apiClient, 'listPosts').mockResolvedValue({
      posts: [
        {
          id: 'post-pub-1',
          workspaceId: 'ws-gb',
          title: 'Published Hero Post',
          caption: 'Live organic post ready to boost',
          hashtags: [],
          mediaUrls: [],
          aspectRatio: '1:1',
          isAiGenerated: false,
          targets: [{ provider: 'meta_ig', integrationId: 'int-1' }],
          state: 'PUBLISHED',
          reconciliationRequired: false,
          createdAt: '2027-01-01T00:00:00.000Z',
          updatedAt: '2027-01-01T00:00:00.000Z',
        },
      ],
    });
    vi.spyOn(apiClient, 'listIntegrations').mockResolvedValue({ integrations: [] });
    const boostSpy = vi.spyOn(apiClient, 'boostPost').mockResolvedValue({
      campaign: {
        id: 'boost-1',
        workspaceId: 'ws-gb',
        platform: 'meta_ads',
        name: 'Boosted Post',
        objective: 'SALES_CONVERSIONS',
        currency: 'GBP',
        dailyBudgetMinor: 2500,
        status: 'LAUNCH_QUEUED',
        targetCountries: ['GB'],
        latestMetrics: {
          spendMinor: 0,
          impressions: 0,
          clicks: 0,
          conversions: 0,
          revenueMinor: 0,
          cpcMinor: 0,
          cpmMinor: 0,
          ctrPercent: 0,
          cplMinor: 0,
          roas: 0,
        },
        createdAt: '2027-01-01T00:00:00.000Z',
        updatedAt: '2027-01-01T00:00:00.000Z',
      },
    });

    render(
      <WorkspaceProvider>
        <CalendarPage />
      </WorkspaceProvider>
    );

    await waitFor(() => expect(screen.getByText('Published Hero Post')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Boost Post/i }));
    await waitFor(() => expect(boostSpy).toHaveBeenCalledWith(expect.objectContaining({ socialPostId: 'post-pub-1' })));
  });
});
