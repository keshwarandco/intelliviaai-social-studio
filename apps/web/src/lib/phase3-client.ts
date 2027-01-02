import type {
  AttributionModel,
  CustomDomainCreateInput,
  FunnelCreateInput,
  InboxChannel,
  InboxNoteInput,
  InboxReplyInput,
  InboxThreadStatus,
  JourneyCreateInput,
  JourneyExitGoal,
  JourneyStatus,
  JourneyTrigger,
  SeoArticleCreateInput,
  ShortLinkCreateInput,
  WebPushSubscribeInput,
} from '@intellivia/shared';
import type { ApiHttpTransport } from './api-http';
import { openAuthenticatedSseStream } from './sse-stream';
import type {
  AttributionSummaryRecord,
  CustomDomainRecord,
  FunnelRecord,
  GbpReviewAiDraftResponse,
  GbpReviewRecord,
  InboxAiDraftResponse,
  InboxMessageRecord,
  InboxThreadRecord,
  JourneyEnrollmentRecord,
  JourneyRecord,
  PublicFunnelSubmitInput,
  PublicFunnelSubmitResponse,
  PublicFunnelView,
  SeoArticleRecord,
  ShortLinkRecord,
} from './phase3-types';

type ReqOpts = { signal?: AbortSignal };

function toQueryString(params: Record<string, string | boolean | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') {
      qs.set(k, String(v));
    }
  }
  const encoded = qs.toString();
  return encoded ? `?${encoded}` : '';
}

export class Phase3ApiClient {
  constructor(private readonly transport: ApiHttpTransport) {}

  getInboxStreamUrl(): string {
    return `${this.transport.getBaseUrl()}/api/v1/inbox/stream`;
  }

  openInboxStream(options: {
    signal: AbortSignal;
    onEvent: (eventName: string, data: string) => void;
    onError?: (err: unknown) => void;
  }): void {
    const headers: Record<string, string> = {};
    const token = this.transport.getAccessToken();
    const workspaceId = this.transport.getActiveWorkspaceId();
    if (token) headers['Authorization'] = `Bearer ${token}`;
    if (workspaceId) headers['X-Workspace-Id'] = workspaceId;

    openAuthenticatedSseStream({
      url: this.getInboxStreamUrl(),
      headers,
      signal: options.signal,
      onEvent: options.onEvent,
      onError: options.onError,
      refreshSession: () => this.transport.refreshAccessToken(),
    });
  }

  listInboxThreads(
    filter?: { channel?: InboxChannel; status?: InboxThreadStatus; slaBreached?: boolean },
    options?: ReqOpts
  ): Promise<{ threads: InboxThreadRecord[] }> {
    const query = toQueryString({
      channel: filter?.channel,
      status: filter?.status,
      slaBreached: filter?.slaBreached,
    });
    return this.transport.request(`/api/v1/inbox/threads${query}`, { signal: options?.signal });
  }

  getInboxThread(id: string, options?: ReqOpts): Promise<{ thread: InboxThreadRecord }> {
    return this.transport.request(`/api/v1/inbox/threads/${encodeURIComponent(id)}`, {
      signal: options?.signal,
    });
  }

  updateInboxThreadStatus(
    id: string,
    input: { status: InboxThreadStatus; snoozedUntil?: string }
  ): Promise<{ thread: InboxThreadRecord }> {
    return this.transport.request(`/api/v1/inbox/threads/${encodeURIComponent(id)}/status`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  }

  replyInboxThread(
    id: string,
    input: Partial<InboxReplyInput> & { body: string }
  ): Promise<{ thread: InboxThreadRecord; message: InboxMessageRecord }> {
    return this.transport.request(`/api/v1/inbox/threads/${encodeURIComponent(id)}/reply`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  addInboxNote(
    id: string,
    input: Partial<InboxNoteInput> & { body: string }
  ): Promise<{ thread: InboxThreadRecord; note: InboxMessageRecord }> {
    return this.transport.request(`/api/v1/inbox/threads/${encodeURIComponent(id)}/notes`, {
      method: 'POST',
      body: JSON.stringify({ ...input, isInternal: true }),
    });
  }

  generateInboxAiDraft(
    id: string,
    input: { subjectId?: string; toneHint?: string; instructions?: string } = {}
  ): Promise<InboxAiDraftResponse> {
    return this.transport.request(`/api/v1/inbox/threads/${encodeURIComponent(id)}/ai-draft`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  listJourneys(
    filter?: { status?: JourneyStatus; trigger?: JourneyTrigger },
    options?: ReqOpts
  ): Promise<{ journeys: JourneyRecord[] }> {
    const query = toQueryString({ status: filter?.status, trigger: filter?.trigger });
    return this.transport.request(`/api/v1/journeys${query}`, { signal: options?.signal });
  }

  createJourney(input: JourneyCreateInput): Promise<{ journey: JourneyRecord }> {
    return this.transport.request('/api/v1/journeys', { method: 'POST', body: JSON.stringify(input) });
  }

  updateJourneyStatus(id: string, status: JourneyStatus): Promise<{ journey: JourneyRecord }> {
    return this.transport.request(`/api/v1/journeys/${encodeURIComponent(id)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
  }

  triggerJourney(input: {
    trigger: JourneyTrigger;
    contactId: string;
    journeyId?: string;
    exitGoal?: JourneyExitGoal;
    eventPayload?: Record<string, unknown>;
  }): Promise<{ enrollments: JourneyEnrollmentRecord[]; exitedCount: number }> {
    return this.transport.request('/api/v1/journeys/trigger', { method: 'POST', body: JSON.stringify(input) });
  }

  listJourneyEnrollments(id: string, options?: ReqOpts): Promise<{ enrollments: JourneyEnrollmentRecord[] }> {
    return this.transport.request(`/api/v1/journeys/${encodeURIComponent(id)}/enrollments`, {
      signal: options?.signal,
    });
  }

  listFunnels(options?: ReqOpts): Promise<{ funnels: FunnelRecord[] }> {
    return this.transport.request('/api/v1/funnels', { signal: options?.signal });
  }

  createFunnel(
    input: Partial<FunnelCreateInput> & Pick<FunnelCreateInput, 'name' | 'slug' | 'blocks'>
  ): Promise<{ funnel: FunnelRecord }> {
    return this.transport.request('/api/v1/funnels', { method: 'POST', body: JSON.stringify(input) });
  }

  bookFunnel(id: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.transport.request(`/api/v1/funnels/${encodeURIComponent(id)}/book`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  listShortLinks(options?: ReqOpts): Promise<{ shortLinks: ShortLinkRecord[] }> {
    return this.transport.request('/api/v1/short-links', { signal: options?.signal });
  }

  createShortLink(input: ShortLinkCreateInput): Promise<{ shortLink: ShortLinkRecord }> {
    return this.transport.request('/api/v1/short-links', { method: 'POST', body: JSON.stringify(input) });
  }

  listDomains(options?: ReqOpts): Promise<{ domains: CustomDomainRecord[] }> {
    return this.transport.request('/api/v1/domains', { signal: options?.signal });
  }

  createDomain(input: CustomDomainCreateInput): Promise<{ domain: CustomDomainRecord }> {
    return this.transport.request('/api/v1/domains', { method: 'POST', body: JSON.stringify(input) });
  }

  verifyDomain(id: string): Promise<{ domain: CustomDomainRecord }> {
    return this.transport.request(`/api/v1/domains/${encodeURIComponent(id)}/verify`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  getPublicFunnel(slug: string, options?: ReqOpts): Promise<{ funnel: PublicFunnelView }> {
    return this.transport.request(`/api/v1/public/funnels/${encodeURIComponent(slug)}`, {
      skipAuthRefresh: true,
      skipWorkspaceHeader: true,
      signal: options?.signal,
    });
  }

  submitPublicFunnel(slug: string, input: PublicFunnelSubmitInput): Promise<PublicFunnelSubmitResponse> {
    return this.transport.request(`/api/v1/public/funnels/${encodeURIComponent(slug)}/submit`, {
      method: 'POST',
      body: JSON.stringify(input),
      skipAuthRefresh: true,
      skipWorkspaceHeader: true,
    });
  }

  subscribeWebPush(
    input: WebPushSubscribeInput,
    contactLinkToken?: string
  ): Promise<{ subscription: { id: string; status: string; consentGranted: boolean } }> {
    return this.transport.request('/api/v1/public/web-push/subscribe', {
      method: 'POST',
      body: JSON.stringify(input),
      headers: contactLinkToken ? { 'x-contact-link-token': contactLinkToken } : undefined,
      skipAuthRefresh: true,
      skipWorkspaceHeader: true,
    });
  }

  listSeoArticles(options?: ReqOpts): Promise<{ articles: SeoArticleRecord[] }> {
    return this.transport.request('/api/v1/seo/articles', { signal: options?.signal });
  }

  createSeoArticle(
    input: Partial<SeoArticleCreateInput> &
      Pick<SeoArticleCreateInput, 'title' | 'slug' | 'targetKeyword' | 'contentMarkdown'> & {
        generateAiBrief?: boolean;
        webhookUrl?: string;
      }
  ): Promise<{ article: SeoArticleRecord }> {
    return this.transport.request('/api/v1/seo/articles', { method: 'POST', body: JSON.stringify(input) });
  }

  syncGbpReviews(): Promise<{ syncedCount: number; reviews: GbpReviewRecord[] }> {
    return this.transport.request('/api/v1/seo/gbp-reviews/sync', { method: 'POST', body: JSON.stringify({}) });
  }

  listGbpReviews(options?: ReqOpts): Promise<{ reviews: GbpReviewRecord[] }> {
    return this.transport.request('/api/v1/seo/gbp-reviews', { signal: options?.signal });
  }

  generateGbpReviewAiDraft(
    id: string,
    input: { toneHint?: string; instructions?: string } = {}
  ): Promise<GbpReviewAiDraftResponse> {
    return this.transport.request(`/api/v1/seo/gbp-reviews/${encodeURIComponent(id)}/ai-draft`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  approveGbpReviewReply(
    id: string,
    input: { replyText: string; approved: true; isAiGenerated: boolean }
  ): Promise<{ review: GbpReviewRecord }> {
    return this.transport.request(`/api/v1/seo/gbp-reviews/${encodeURIComponent(id)}/approve-reply`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  getAttributionSummary(
    query: { model?: AttributionModel; from?: string; to?: string; channel?: string; campaignId?: string } = {},
    options?: ReqOpts
  ): Promise<AttributionSummaryRecord> {
    const qs = toQueryString({
      model: query.model,
      from: query.from,
      to: query.to,
      channel: query.channel,
      campaignId: query.campaignId,
    });
    return this.transport.request(`/api/v1/attribution/summary${qs}`, { signal: options?.signal });
  }
}
