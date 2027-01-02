import type { MobileSessionController } from '../lib/mobile-state.js';

export interface MobileAdCampaignItem {
  id: string;
  name: string;
  platform: string;
  status: string;
  currency: string;
  dailyBudgetMinor: number;
}

/**
 * Screen 5: Live Paid Ads & Emergency Pause/Resume Control strictly gated on
 * `ads:read` and `ads:manage`, targeting `PATCH /api/v1/ads/campaigns/:id/status`.
 */
export class CampaignsControlScreen {
  private campaigns: MobileAdCampaignItem[] = [];

  constructor(private readonly session: MobileSessionController) {}

  getSnapshot(): MobileAdCampaignItem[] {
    return [...this.campaigns];
  }

  async loadCampaigns(): Promise<MobileAdCampaignItem[]> {
    this.session.requirePermission('ads:read', 'loading mobile campaigns');
    const outcome = await this.session.runWorkspaceScoped((signal) =>
      this.session.client.request<{ campaigns: MobileAdCampaignItem[] }>('/api/v1/ads/campaigns', { signal })
    );
    if (outcome.stale) return [...this.campaigns];
    this.campaigns = outcome.data.campaigns;
    return [...this.campaigns];
  }

  async pauseCampaign(campaignId: string, reason = 'Paused from Mobile Command'): Promise<MobileAdCampaignItem> {
    return this.toggleCampaignStatus(campaignId, 'PAUSED', reason);
  }

  async resumeCampaign(campaignId: string, reason = 'Resumed from Mobile Command'): Promise<MobileAdCampaignItem> {
    return this.toggleCampaignStatus(campaignId, 'ACTIVE', reason);
  }

  private async toggleCampaignStatus(
    campaignId: string,
    status: 'ACTIVE' | 'PAUSED',
    reason: string
  ): Promise<MobileAdCampaignItem> {
    this.session.requirePermission('ads:manage', `${status.toLowerCase()} campaign`);
    const res = await this.session.client.request<{ campaign: MobileAdCampaignItem }>(
      `/api/v1/ads/campaigns/${encodeURIComponent(campaignId)}/status`,
      {
        method: 'PATCH',
        body: { status, reason },
      }
    );
    this.campaigns = this.campaigns.map((c) => (c.id === campaignId ? res.campaign : c));
    return res.campaign;
  }
}
