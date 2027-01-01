export const DEFAULT_API_BASE_URL = 'https://api.intelliviaai.com';

const TOKEN_STORAGE_KEY = 'intellivia_access_token';
const WORKSPACE_STORAGE_KEY = 'intellivia_active_workspace_id';

export class ApiClientError extends Error {
  public readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
  }
}

export function resolveApiBaseUrl(explicit?: string): string {
  const raw = explicit ?? process.env.NEXT_PUBLIC_API_URL ?? DEFAULT_API_BASE_URL;
  return raw.trim().replace(/\/+$/, '') || DEFAULT_API_BASE_URL;
}

function readStorage(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (value === null) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // Ignore private-browsing storage restrictions
  }
}

export class ApiHttpTransport {
  private readonly baseUrl: string;
  private accessToken: string | null;
  private activeWorkspaceId: string | null;
  private refreshPromise: Promise<string | null> | null = null;

  constructor(baseUrl?: string) {
    this.baseUrl = resolveApiBaseUrl(baseUrl);
    this.accessToken = readStorage(TOKEN_STORAGE_KEY);
    this.activeWorkspaceId = readStorage(WORKSPACE_STORAGE_KEY);
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  getAccessToken(): string | null {
    return this.accessToken;
  }

  getActiveWorkspaceId(): string | null {
    return this.activeWorkspaceId;
  }

  setSession(token: string | null, workspaceId?: string | null): void {
    this.accessToken = token;
    writeStorage(TOKEN_STORAGE_KEY, token);
    if (workspaceId !== undefined) {
      this.setActiveWorkspaceId(workspaceId);
    }
  }

  setActiveWorkspaceId(workspaceId: string | null): void {
    this.activeWorkspaceId = workspaceId;
    writeStorage(WORKSPACE_STORAGE_KEY, workspaceId);
  }

  private async refreshAccessToken(): Promise<string | null> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    this.refreshPromise = (async () => {
      try {
        const res = await fetch(`${this.baseUrl}/api/v1/auth/refresh`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        if (!res.ok) {
          this.setSession(null);
          return null;
        }
        const data = (await res.json()) as { accessToken?: string };
        if (!data.accessToken) {
          this.setSession(null);
          return null;
        }
        this.setSession(data.accessToken);
        return data.accessToken;
      } catch {
        return null;
      } finally {
        this.refreshPromise = null;
      }
    })();

    return this.refreshPromise;
  }

  async request<T>(
    path: string,
    init: RequestInit & { skipAuthRefresh?: boolean; skipWorkspaceHeader?: boolean } = {}
  ): Promise<T> {
    const { skipAuthRefresh, skipWorkspaceHeader, headers: rawHeaders, ...rest } = init;
    const headers = new Headers(rawHeaders);

    if (!headers.has('Content-Type') && rest.body !== undefined) {
      headers.set('Content-Type', 'application/json');
    }
    if (this.accessToken && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${this.accessToken}`);
    }
    if (!skipWorkspaceHeader && this.activeWorkspaceId && !headers.has('X-Workspace-Id')) {
      headers.set('X-Workspace-Id', this.activeWorkspaceId);
    }

    let response = await fetch(`${this.baseUrl}${path}`, {
      ...rest,
      headers,
      credentials: 'include',
    });

    if (response.status === 401 && !skipAuthRefresh) {
      const refreshed = await this.refreshAccessToken();
      if (refreshed) {
        headers.set('Authorization', `Bearer ${refreshed}`);
        response = await fetch(`${this.baseUrl}${path}`, {
          ...rest,
          headers,
          credentials: 'include',
        });
      }
    }

    const payload = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) {
      throw new ApiClientError(response.status, payload.error ?? `Request failed (${response.status})`);
    }
    return payload as T;
  }
}
