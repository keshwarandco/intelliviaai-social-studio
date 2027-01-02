import type { SeoPublishTarget } from '@intellivia/shared';
import type { SeoTargetPublishResultDoc } from '../../models/seo-article.model.js';
import type { IntegrationsService } from '../integrations/integrations.service.js';
import {
  JourneyEvaluationError,
  assertSafePublicUrlWithDns,
  type DnsLookupFn,
} from '../journeys/journeys.ssrf.js';
import { buildSeoJsonLd, type BuildSeoJsonLdInput } from './seo.jsonld.js';

export { buildSeoJsonLd, type BuildSeoJsonLdInput };

const PUBLISH_TIMEOUT_MS = 15_000;

export class SeoPublisherError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, message: string, code: string) {
    super(message);
    this.name = 'SeoPublisherError';
    this.statusCode = statusCode;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export async function assertSafeExternalUrl(
  rawUrl: string,
  dnsLookup?: DnsLookupFn
): Promise<URL> {
  try {
    return await assertSafePublicUrlWithDns(rawUrl, dnsLookup);
  } catch (err) {
    if (err instanceof JourneyEvaluationError) {
      throw new SeoPublisherError(400, err.message, 'SSRF_BLOCKED_URL');
    }
    throw new SeoPublisherError(400, 'URL rejected by SSRF guard', 'SSRF_BLOCKED_URL');
  }
}

export async function fetchBoundedJson<T = Record<string, unknown>>(params: {
  provider: string;
  url: string;
  method: 'GET' | 'POST' | 'PUT';
  headers: Record<string, string>;
  body?: unknown;
  fetchImpl?: typeof fetch;
}): Promise<T> {
  const fetchImpl = params.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await fetchImpl(params.url, {
      method: params.method,
      headers: params.headers,
      ...(params.body !== undefined ? { body: JSON.stringify(params.body) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(PUBLISH_TIMEOUT_MS),
    });
  } catch (err) {
    if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
      throw new SeoPublisherError(
        504,
        `${params.provider} request timed out after ${PUBLISH_TIMEOUT_MS}ms`,
        'UPSTREAM_TIMEOUT'
      );
    }
    throw new SeoPublisherError(
      502,
      `${params.provider} network error: ${err instanceof Error ? err.message : String(err)}`,
      'UPSTREAM_REQUEST_FAILED'
    );
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new SeoPublisherError(
      502,
      `${params.provider} returned HTTP ${res.status}: ${detail.slice(0, 300)}`.trim(),
      'UPSTREAM_HTTP_ERROR'
    );
  }

  return (await res.json().catch(() => ({}))) as T;
}

export interface PublishTargetsInput {
  workspaceId: string;
  workspaceSlug: string;
  title: string;
  slug: string;
  targetKeyword: string;
  secondaryKeywords: string[];
  metaDescription?: string;
  contentMarkdown: string;
  jsonLd: Record<string, unknown>;
  publishTargets: SeoPublishTarget[];
  status: 'DRAFT' | 'PUBLISHED';
  webhookUrl?: string;
  baseUrl?: string;
  integrationsService: Pick<IntegrationsService, 'resolveProviderCredentials'>;
  fetchImpl?: typeof fetch;
  dnsLookup?: DnsLookupFn;
  now?: Date;
}

async function resolveCredsOrFail(
  integrationsService: Pick<IntegrationsService, 'resolveProviderCredentials'>,
  workspaceId: string,
  provider: 'wordpress' | 'webflow' | 'shopify'
): Promise<Record<string, string>> {
  const creds = await integrationsService
    .resolveProviderCredentials(workspaceId, provider)
    .catch(() => null);
  if (!creds) {
    throw new SeoPublisherError(
      503,
      `No active ${provider} integration configured for workspace`,
      'PROVIDER_UNCONFIGURED'
    );
  }
  return creds.secrets;
}

async function publishSingleTarget(
  target: SeoPublishTarget,
  input: PublishTargetsInput,
  baseUrl: string,
  now: Date
): Promise<SeoTargetPublishResultDoc> {
  if (target === 'intellivia_blog') {
    return {
      target,
      status: 'PUBLISHED',
      externalId: input.slug,
      externalUrl: `${baseUrl}/blog/${encodeURIComponent(input.workspaceSlug)}/${encodeURIComponent(input.slug)}`,
      publishedAt: now,
    };
  }

  if (target === 'webhook') {
    if (!input.webhookUrl) {
      throw new SeoPublisherError(400, 'webhookUrl is required when publishTargets includes webhook', 'MISSING_WEBHOOK_URL');
    }
    const parsed = await assertSafeExternalUrl(input.webhookUrl, input.dnsLookup);
    const data = await fetchBoundedJson<{ id?: string | number }>({
      provider: 'seo_webhook',
      url: parsed.toString(),
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: {
        title: input.title,
        slug: input.slug,
        targetKeyword: input.targetKeyword,
        secondaryKeywords: input.secondaryKeywords,
        metaDescription: input.metaDescription,
        contentMarkdown: input.contentMarkdown,
        jsonLd: input.jsonLd,
      },
      fetchImpl: input.fetchImpl,
    });
    return {
      target,
      status: 'PUBLISHED',
      ...(data.id !== undefined ? { externalId: String(data.id) } : {}),
      externalUrl: parsed.toString(),
      publishedAt: now,
    };
  }

  if (target === 'wordpress') {
    const secrets = await resolveCredsOrFail(input.integrationsService, input.workspaceId, 'wordpress');
    const siteUrl = secrets.siteUrl?.trim();
    if (!siteUrl) {
      throw new SeoPublisherError(503, 'wordpress siteUrl credential is missing', 'PROVIDER_UNCONFIGURED');
    }
    const parsedSite = await assertSafeExternalUrl(siteUrl, input.dnsLookup);
    const authHeader = secrets.accessToken?.trim()
      ? `Bearer ${secrets.accessToken.trim()}`
      : secrets.username?.trim() && secrets.applicationPassword?.trim()
        ? `Basic ${Buffer.from(`${secrets.username.trim()}:${secrets.applicationPassword.trim()}`).toString('base64')}`
        : '';
    if (!authHeader) {
      throw new SeoPublisherError(503, 'wordpress authentication credentials are missing', 'PROVIDER_UNCONFIGURED');
    }
    const data = await fetchBoundedJson<{ id?: number | string; link?: string }>({
      provider: 'wordpress',
      url: `${parsedSite.origin}/wp-json/wp/v2/posts`,
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: authHeader },
      body: {
        title: input.title,
        slug: input.slug,
        content: input.contentMarkdown,
        excerpt: input.metaDescription ?? '',
        status: 'publish',
      },
      fetchImpl: input.fetchImpl,
    });
    return {
      target,
      status: 'PUBLISHED',
      ...(data.id !== undefined ? { externalId: String(data.id) } : {}),
      ...(data.link ? { externalUrl: data.link } : {}),
      publishedAt: now,
    };
  }

  if (target === 'webflow') {
    const secrets = await resolveCredsOrFail(input.integrationsService, input.workspaceId, 'webflow');
    const token = (secrets.accessToken ?? secrets.apiToken)?.trim();
    const collectionId = secrets.collectionId?.trim();
    if (!token || !collectionId) {
      throw new SeoPublisherError(503, 'webflow accessToken and collectionId are required', 'PROVIDER_UNCONFIGURED');
    }
    const base = secrets.baseUrl?.trim()
      ? (await assertSafeExternalUrl(secrets.baseUrl.trim(), input.dnsLookup)).origin
      : 'https://api.webflow.com';
    const data = await fetchBoundedJson<{ id?: string }>({
      provider: 'webflow',
      url: `${base}/v2/collections/${encodeURIComponent(collectionId)}/items`,
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: {
        isArchived: false,
        isDraft: false,
        fieldData: {
          name: input.title,
          slug: input.slug,
          'post-body': input.contentMarkdown,
          ...(input.metaDescription ? { 'meta-description': input.metaDescription } : {}),
        },
      },
      fetchImpl: input.fetchImpl,
    });
    return {
      target,
      status: 'PUBLISHED',
      ...(data.id ? { externalId: data.id } : {}),
      publishedAt: now,
    };
  }

  const secrets = await resolveCredsOrFail(input.integrationsService, input.workspaceId, 'shopify');
  const token = secrets.accessToken?.trim();
  const blogId = secrets.blogId?.trim();
  const rawShop =
    secrets.storeUrl?.trim() ||
    (secrets.shopDomain?.trim() ? `https://${secrets.shopDomain.trim()}` : '');
  if (!token || !blogId || !rawShop) {
    throw new SeoPublisherError(503, 'shopify shopDomain, accessToken, and blogId are required', 'PROVIDER_UNCONFIGURED');
  }
  const parsedShop = await assertSafeExternalUrl(rawShop, input.dnsLookup);
  const data = await fetchBoundedJson<{ article?: { id?: number | string } }>({
    provider: 'shopify_blog',
    url: `${parsedShop.origin}/admin/api/2024-10/blogs/${encodeURIComponent(blogId)}/articles.json`,
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-shopify-access-token': token },
    body: {
      article: {
        title: input.title,
        handle: input.slug,
        body_html: input.contentMarkdown,
        ...(input.metaDescription ? { summary_html: input.metaDescription } : {}),
        published: true,
        tags: [input.targetKeyword, ...input.secondaryKeywords].join(', '),
      },
    },
    fetchImpl: input.fetchImpl,
  });
  return {
    target,
    status: 'PUBLISHED',
    ...(data.article?.id !== undefined ? { externalId: String(data.article.id) } : {}),
    publishedAt: now,
  };
}

/**
 * Publishes an SEO article across all targets, returning partial per-target results
 * and the first failure error so callers can persist external IDs before failing.
 */
export async function publishArticleToTargetsWithPartialResults(
  input: PublishTargetsInput
): Promise<{ results: SeoTargetPublishResultDoc[]; error?: SeoPublisherError }> {
  const now = input.now ?? new Date();
  const baseUrl = (input.baseUrl ?? 'https://app.intelliviaai.com').replace(/\/+$/, '');

  if (input.webhookUrl) {
    await assertSafeExternalUrl(input.webhookUrl, input.dnsLookup);
  }
  if (input.status !== 'PUBLISHED') {
    return { results: input.publishTargets.map((target) => ({ target, status: 'SKIPPED' })) };
  }

  const results: SeoTargetPublishResultDoc[] = [];
  let firstError: SeoPublisherError | undefined;

  for (const target of input.publishTargets) {
    try {
      results.push(await publishSingleTarget(target, input, baseUrl, now));
    } catch (err) {
      const pubErr =
        err instanceof SeoPublisherError
          ? err
          : new SeoPublisherError(
              502,
              err instanceof Error ? err.message : String(err),
              'UPSTREAM_PUBLISH_FAILED'
            );
      firstError ??= pubErr;
      results.push({ target, status: 'FAILED', error: pubErr.message.slice(0, 1000) });
    }
  }

  return { results, error: firstError };
}

export async function publishArticleToTargets(
  input: PublishTargetsInput
): Promise<SeoTargetPublishResultDoc[]> {
  const outcome = await publishArticleToTargetsWithPartialResults(input);
  if (outcome.error) throw outcome.error;
  return outcome.results;
}
