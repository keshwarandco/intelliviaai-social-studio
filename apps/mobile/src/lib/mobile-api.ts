export interface MobileAuthTokens {
  accessToken: string;
  refreshToken?: string;
}

export class MobileApiError extends Error {
  public readonly statusCode: number;
  public readonly code?: string;

  constructor(statusCode: number, message: string, code?: string) {
    super(message);
    this.name = 'MobileApiError';
    this.statusCode = statusCode;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface MobileApiClientOptions {
  baseUrl: string;
  getTokens: () => MobileAuthTokens | null;
  getWorkspaceId: () => string;
  onTokensUpdated?: (tokens: MobileAuthTokens) => void;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface MobileRequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  skipAuth?: boolean;
}

function combineSignals(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return timeoutSignal;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([externalSignal, timeoutSignal]);
  }
  const controller = new AbortController();
  const forwardAbort = () => controller.abort(externalSignal.reason);
  if (externalSignal.aborted) {
    controller.abort(externalSignal.reason);
  } else {
    externalSignal.addEventListener('abort', forwardAbort, { once: true });
    timeoutSignal.addEventListener('abort', () => controller.abort(timeoutSignal.reason), { once: true });
  }
  return controller.signal;
}

/**
 * HTTP client for apps/mobile with Authorization Bearer injection,
 * X-Workspace-Id scoping, single-flight 401 token refresh, and AbortSignal cancellation.
 */
export class MobileApiClient {
  private readonly baseUrl: string;
  private readonly getTokens: () => MobileAuthTokens | null;
  private readonly getWorkspaceId: () => string;
  private readonly onTokensUpdated?: (tokens: MobileAuthTokens) => void;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private refreshInFlight: Promise<MobileAuthTokens | null> | null = null;

  constructor(options: MobileApiClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.getTokens = options.getTokens;
    this.getWorkspaceId = options.getWorkspaceId;
    this.onTokensUpdated = options.onTokensUpdated;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  async request<T>(path: string, options: MobileRequestOptions = {}): Promise<T> {
    return this.execute<T>(path, options, false);
  }

  private async execute<T>(
    path: string,
    options: MobileRequestOptions,
    isRetryAfterRefresh: boolean
  ): Promise<T> {
    const tokens = this.getTokens();
    const headers: Record<string, string> = {
      accept: 'application/json',
      'x-workspace-id': this.getWorkspaceId(),
    };
    if (!options.skipAuth && tokens?.accessToken) {
      headers.authorization = `Bearer ${tokens.accessToken}`;
    }
    if (options.body !== undefined) {
      headers['content-type'] = 'application/json';
    }

    const url = `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
    const response = await this.fetchImpl(url, {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: combineSignals(this.timeoutMs, options.signal),
    });

    if (response.status === 401 && !options.skipAuth && !isRetryAfterRefresh && tokens?.refreshToken) {
      const refreshed = await this.refreshAccessToken(tokens.refreshToken);
      if (refreshed?.accessToken) {
        return this.execute<T>(path, options, true);
      }
    }

    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok) {
      const record = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
      const msg = typeof record.error === 'string' ? record.error : `Request failed with HTTP ${response.status}`;
      const code = typeof record.code === 'string' ? record.code : undefined;
      throw new MobileApiError(response.status, msg, code);
    }

    return payload as T;
  }

  private async refreshAccessToken(refreshToken: string): Promise<MobileAuthTokens | null> {
    if (this.refreshInFlight) return this.refreshInFlight;

    this.refreshInFlight = (async () => {
      try {
        const res = await this.fetchImpl(`${this.baseUrl}/api/v1/auth/refresh`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ refreshToken }),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (!res.ok) return null;
        const data = (await res.json()) as { accessToken?: unknown; refreshToken?: unknown };
        if (typeof data.accessToken !== 'string' || !data.accessToken.trim()) return null;
        const next: MobileAuthTokens = {
          accessToken: data.accessToken,
          refreshToken: typeof data.refreshToken === 'string' ? data.refreshToken : refreshToken,
        };
        this.onTokensUpdated?.(next);
        return next;
      } catch {
        return null;
      } finally {
        this.refreshInFlight = null;
      }
    })();

    return this.refreshInFlight;
  }
}
