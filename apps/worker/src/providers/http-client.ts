export type FetchLike = typeof fetch;

export class ProviderHttpError extends Error {
  public readonly statusCode: number;
  public readonly provider: string;
  public readonly code?: string;

  constructor(provider: string, statusCode: number, message: string, code?: string) {
    super(message);
    this.name = 'ProviderHttpError';
    this.provider = provider;
    this.statusCode = statusCode;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface JsonRequestOptions {
  provider: string;
  url: string;
  method?: 'GET' | 'POST' | 'PUT';
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
  isFormUrlEncoded?: boolean;
}

export interface JsonResponseResult<T = Record<string, unknown>> {
  status: number;
  headers: Headers;
  data: T;
}

/**
 * Executes a bounded-timeout HTTP request against a third-party provider API
 * and raises a structured ProviderHttpError on network timeout or non-2xx responses.
 */
export async function executeProviderRequest<T = Record<string, unknown>>(
  options: JsonRequestOptions
): Promise<JsonResponseResult<T>> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const method = options.method ?? 'POST';
  const timeoutMs = options.timeoutMs ?? 15_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const headers: Record<string, string> = {
    ...(method === 'GET'
      ? {}
      : options.isFormUrlEncoded
        ? { 'content-type': 'application/x-www-form-urlencoded' }
        : { 'content-type': 'application/json' }),
    ...(options.headers ?? {}),
  };

  const body =
    method === 'GET' || options.body === undefined
      ? undefined
      : options.isFormUrlEncoded
        ? new URLSearchParams(options.body as Record<string, string>).toString()
        : JSON.stringify(options.body);

  let response: Response;
  try {
    response = await fetchImpl(options.url, {
      method,
      headers,
      ...(body !== undefined ? { body } : {}),
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
      throw new ProviderHttpError(
        options.provider,
        504,
        `${options.provider} request timed out after ${timeoutMs}ms`,
        'ETIMEDOUT'
      );
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }

  let rawText = '';
  let parsed: unknown = {};
  if (typeof response.text === 'function') {
    try {
      rawText = await response.text();
    } catch {
      rawText = '';
    }
    if (rawText.trim().length > 0) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = { message: rawText };
      }
    }
  } else if (typeof response.json === 'function') {
    try {
      parsed = await response.json();
    } catch {
      parsed = {};
    }
  }

  if (!response.ok) {
    const errPayload = parsed as Record<string, unknown>;
    const detail =
      (typeof errPayload?.message === 'string' && errPayload.message) ||
      (typeof errPayload?.error === 'string' && errPayload.error) ||
      JSON.stringify(errPayload);
    throw new ProviderHttpError(
      options.provider,
      response.status,
      `${options.provider} HTTP ${response.status}: ${detail.slice(0, 400)}`
    );
  }

  return {
    status: response.status,
    headers: response.headers,
    data: parsed as T,
  };
}

/**
 * Extracts and validates a non-empty external provider ID, rejecting blank or missing IDs.
 */
export function requireNonEmptyExternalId(provider: string, rawId: unknown): string {
  if (typeof rawId !== 'string' || rawId.trim().length === 0) {
    throw new Error(`${provider} response missing non-empty external ID`);
  }
  return rawId.trim();
}
