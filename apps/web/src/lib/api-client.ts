import type {
  AspectRatio,
  BillingSummary,
  BrandKitInput,
  CheckoutSessionInput,
  IndustryPackId,
  LoginInput,
  MarketingSubjectInput,
  RegisterInput,
  SocialPostCreateInput,
  TargetCountry,
} from '@intellivia/shared';
import {
  ApiClientError,
  ApiHttpTransport,
  DEFAULT_API_BASE_URL,
  resolveApiBaseUrl,
} from './api-http';
import type {
  AiCopyResponse,
  AiImageResponse,
  AuthResponse,
  BrandKitRecord,
  CheckoutSessionRecord,
  IntegrationRecord,
  MarketingSubjectRecord,
  PresignedUploadResponse,
  SocialPostRecord,
  WorkspaceSummary,
} from './types';

export { ApiClientError, DEFAULT_API_BASE_URL, resolveApiBaseUrl };

export class IntelliviaApiClient extends ApiHttpTransport {
  async login(input: LoginInput): Promise<AuthResponse> {
    const res = await this.request<AuthResponse>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify(input),
      skipAuthRefresh: true,
      skipWorkspaceHeader: true,
    });
    this.setSession(res.accessToken, res.workspace?.workspaceId ?? res.user.defaultWorkspaceId ?? null);
    return res;
  }

  async register(input: RegisterInput): Promise<AuthResponse> {
    const res = await this.request<AuthResponse>('/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify(input),
      skipAuthRefresh: true,
      skipWorkspaceHeader: true,
    });
    this.setSession(res.accessToken, res.workspace?.workspaceId ?? res.user.defaultWorkspaceId ?? null);
    return res;
  }

  async logout(): Promise<void> {
    await this.request('/api/v1/auth/logout', {
      method: 'POST',
      body: JSON.stringify({}),
      skipAuthRefresh: true,
    }).catch(() => undefined);
    this.setSession(null, null);
  }

  listWorkspaces(options?: { signal?: AbortSignal }): Promise<{ workspaces: WorkspaceSummary[] }> {
    return this.request('/api/v1/workspaces', { skipWorkspaceHeader: true, signal: options?.signal });
  }

  getBrandKit(options?: { signal?: AbortSignal }): Promise<{ brandKit: BrandKitRecord | null }> {
    return this.request('/api/v1/brand-kit', { signal: options?.signal });
  }

  upsertBrandKit(input: Partial<BrandKitInput>): Promise<{ brandKit: BrandKitRecord }> {
    return this.request('/api/v1/brand-kit', {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  }

  applyIndustryPack(input: {
    packId: IndustryPackId;
    brandName?: string;
    country?: TargetCountry;
    overwrite?: boolean;
  }): Promise<{ brandKit: BrandKitRecord }> {
    return this.request('/api/v1/brand-kit/apply-pack', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  listSubjects(
    subjectType?: string,
    options?: { signal?: AbortSignal }
  ): Promise<{ subjects: MarketingSubjectRecord[] }> {
    const query = subjectType ? `?subjectType=${encodeURIComponent(subjectType)}` : '';
    return this.request(`/api/v1/subjects${query}`, { signal: options?.signal });
  }

  createSubject(input: MarketingSubjectInput): Promise<{ subject: MarketingSubjectRecord }> {
    return this.request('/api/v1/subjects', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  deleteSubject(id: string): Promise<{ ok: true; id: string }> {
    return this.request(`/api/v1/subjects/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  generateCopy(input: {
    subjectId?: string;
    channel: string;
    locale?: string;
    prompt?: string;
    count?: number;
  }): Promise<AiCopyResponse> {
    return this.request('/api/v1/ai/copy', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  generateImage(input: {
    mode?: 'edge_poster' | 'gemini_visual';
    subjectId?: string;
    prompt?: string;
    headline?: string;
    subhead?: string;
    primaryColor?: string;
    accentColor?: string;
    format?: AspectRatio;
  }): Promise<AiImageResponse> {
    return this.request('/api/v1/ai/image', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  presignUpload(input: {
    filename: string;
    contentType: string;
    contentLengthBytes: number;
  }): Promise<PresignedUploadResponse> {
    return this.request('/api/v1/media/presign', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  listPosts(options?: { signal?: AbortSignal }): Promise<{ posts: SocialPostRecord[] }> {
    return this.request('/api/v1/social/posts', { signal: options?.signal });
  }

  createPost(input: SocialPostCreateInput): Promise<{ post: SocialPostRecord }> {
    return this.request('/api/v1/social/posts', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  submitPost(id: string): Promise<{ post: SocialPostRecord }> {
    return this.request(`/api/v1/social/posts/${encodeURIComponent(id)}/submit`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  approvePost(id: string): Promise<{ post: SocialPostRecord }> {
    return this.request(`/api/v1/social/posts/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  schedulePost(id: string, scheduledAt: string): Promise<{ post: SocialPostRecord }> {
    return this.request(`/api/v1/social/posts/${encodeURIComponent(id)}/schedule`, {
      method: 'POST',
      body: JSON.stringify({ scheduledAt }),
    });
  }

  listIntegrations(options?: { signal?: AbortSignal }): Promise<{ integrations: IntegrationRecord[] }> {
    return this.request('/api/v1/integrations', { signal: options?.signal });
  }

  createIntegration(input: {
    provider: string;
    authMode: IntegrationRecord['authMode'];
    accountName?: string;
    accountExternalId?: string;
    secrets?: Record<string, string>;
    metadata?: Record<string, string>;
  }): Promise<{ integration: IntegrationRecord }> {
    return this.request('/api/v1/integrations', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  checkIntegrationHealth(
    id: string
  ): Promise<{ healthy: boolean; healthStatus: IntegrationRecord['healthStatus']; lastError?: string }> {
    return this.request(`/api/v1/integrations/${encodeURIComponent(id)}/health`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  getBillingSummary(options?: { signal?: AbortSignal }): Promise<BillingSummary> {
    return this.request('/api/v1/billing/summary', { signal: options?.signal });
  }

  createCheckoutSession(input: CheckoutSessionInput): Promise<CheckoutSessionRecord> {
    return this.request('/api/v1/billing/checkout', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  exportDsar(input: {
    email?: string;
    contactId?: string;
    requestedBy?: string;
  }): Promise<Record<string, unknown>> {
    return this.request('/api/v1/compliance/dsar/export', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  eraseDsar(input: {
    email?: string;
    contactId?: string;
    requestedBy?: string;
  }): Promise<Record<string, unknown>> {
    return this.request('/api/v1/compliance/dsar/erase', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }
}

export const apiClient = new IntelliviaApiClient();
