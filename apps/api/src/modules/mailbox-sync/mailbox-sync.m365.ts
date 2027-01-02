import {
  MailboxSyncError,
  type MailboxOAuthConfig,
  type MailboxPollResult,
  type MailboxProviderAdapter,
  type OAuthExchangeResult,
  type PolledMailboxMessage,
} from './mailbox-sync.types.js';

const MAILBOX_TIMEOUT_MS = 15_000;

export function isTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return true;
  return /timed?\s*out|aborted/i.test(err.message);
}

export async function fetchMailboxJson(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  providerLabel: string
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(MAILBOX_TIMEOUT_MS),
    });
  } catch (err) {
    if (isTimeoutError(err)) {
      throw new MailboxSyncError(504, `${providerLabel} request timed out`, 'MAILBOX_GATEWAY_TIMEOUT');
    }
    throw new MailboxSyncError(
      502,
      `${providerLabel} network request failed: ${err instanceof Error ? err.message : 'unknown error'}`,
      'MAILBOX_GATEWAY_UNREACHABLE'
    );
  }

  let data: Record<string, unknown> = {};
  try {
    data = (await response.json()) as Record<string, unknown>;
  } catch {
    data = {};
  }

  return { ok: response.ok, status: response.status, data };
}

export function isRevokedOAuthError(status: number, data: Record<string, unknown>): boolean {
  if (status === 401) return true;
  const errCode = typeof data.error === 'string' ? data.error : '';
  return errCode === 'invalid_grant' || errCode === 'interaction_required';
}

export function parsePolledMessages(raw: unknown): PolledMailboxMessage[] {
  if (!Array.isArray(raw)) return [];
  const items: PolledMailboxMessage[] = [];
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue;
    const item = row as Record<string, unknown>;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    const from =
      typeof item.from === 'string'
        ? item.from.trim()
        : typeof (item.from as { emailAddress?: { address?: unknown } } | undefined)?.emailAddress
              ?.address === 'string'
          ? String((item.from as { emailAddress: { address: string } }).emailAddress.address).trim()
          : '';
    if (!id || !from) continue;

    const threadKey =
      typeof item.threadId === 'string' && item.threadId.trim()
        ? item.threadId.trim()
        : typeof item.conversationId === 'string' && item.conversationId.trim()
          ? item.conversationId.trim()
          : id;
    const bodyText =
      typeof item.bodyText === 'string' && item.bodyText.trim()
        ? item.bodyText.trim()
        : typeof item.bodyPreview === 'string' && item.bodyPreview.trim()
          ? item.bodyPreview.trim()
          : typeof item.snippet === 'string'
            ? item.snippet.trim()
            : '';
    if (!bodyText) continue;

    const receivedRaw =
      typeof item.receivedAt === 'string'
        ? item.receivedAt
        : typeof item.receivedDateTime === 'string'
          ? item.receivedDateTime
          : undefined;
    const receivedAt = receivedRaw && !Number.isNaN(Date.parse(receivedRaw)) ? new Date(receivedRaw) : new Date();

    items.push({
      externalMessageId: id,
      externalThreadKey: threadKey,
      fromEmail: from.toLowerCase(),
      fromName: typeof item.fromName === 'string' ? item.fromName.trim() || undefined : undefined,
      subject: typeof item.subject === 'string' ? item.subject.trim() || undefined : undefined,
      bodyText: bodyText.slice(0, 100_000),
      receivedAt,
    });
  }
  return items;
}

export class M365MailboxAdapter implements MailboxProviderAdapter {
  constructor(
    private readonly config: MailboxOAuthConfig,
    private readonly fetchImpl: typeof fetch
  ) {}

  async exchangeAuthCode(input: {
    authorizationCode: string;
    redirectUri: string;
    codeVerifier?: string;
    fallbackEmailAddress?: string;
  }): Promise<OAuthExchangeResult> {
    if (!this.config.m365ClientId || !this.config.m365ClientSecret) {
      throw new MailboxSyncError(503, 'Microsoft 365 OAuth credentials are not configured', 'MAILBOX_NOT_CONFIGURED');
    }
    const tenant = this.config.m365Tenant || 'common';
    const params = new URLSearchParams({
      grant_type: 'authorization_code',
      code: input.authorizationCode,
      redirect_uri: input.redirectUri,
      client_id: this.config.m365ClientId,
      client_secret: this.config.m365ClientSecret,
      scope: 'offline_access Mail.ReadWrite Mail.Send User.Read',
    });
    if (input.codeVerifier) params.set('code_verifier', input.codeVerifier);

    const tokenRes = await fetchMailboxJson(
      this.fetchImpl,
      `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
      { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: params.toString() },
      'M365 OAuth'
    );
    if (!tokenRes.ok || typeof tokenRes.data.access_token !== 'string') {
      throw new MailboxSyncError(502, 'Microsoft 365 authorization code exchange failed', 'MAILBOX_OAUTH_FAILED');
    }
    const accessToken = tokenRes.data.access_token;
    const refreshToken = typeof tokenRes.data.refresh_token === 'string' ? tokenRes.data.refresh_token : '';
    if (!refreshToken) {
      throw new MailboxSyncError(400, 'Microsoft 365 OAuth did not return a refresh token', 'MISSING_REFRESH_TOKEN');
    }

    const meRes = await fetchMailboxJson(
      this.fetchImpl,
      'https://graph.microsoft.com/v1.0/me',
      { method: 'GET', headers: { authorization: `Bearer ${accessToken}` } },
      'M365 Profile'
    );
    const emailRaw = meRes.data.mail ?? meRes.data.userPrincipalName ?? input.fallbackEmailAddress;
    const emailAddress = typeof emailRaw === 'string' ? emailRaw.trim().toLowerCase() : '';
    if (!emailAddress) {
      throw new MailboxSyncError(502, 'Unable to resolve Microsoft 365 email address', 'MAILBOX_PROFILE_ERROR');
    }
    return {
      emailAddress,
      accessToken,
      refreshToken,
      expiresInSeconds: Number(tokenRes.data.expires_in) || 3600,
    };
  }

  async refreshAccessToken(refreshToken: string) {
    if (!this.config.m365ClientId || !this.config.m365ClientSecret) {
      throw new MailboxSyncError(503, 'Microsoft 365 OAuth credentials are not configured', 'MAILBOX_NOT_CONFIGURED');
    }
    const tenant = this.config.m365Tenant || 'common';
    const params = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: this.config.m365ClientId,
      client_secret: this.config.m365ClientSecret,
      scope: 'offline_access Mail.ReadWrite Mail.Send User.Read',
    });
    const res = await fetchMailboxJson(
      this.fetchImpl,
      `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
      { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: params.toString() },
      'M365 OAuth Refresh'
    );
    if (!res.ok || typeof res.data.access_token !== 'string') {
      if (isRevokedOAuthError(res.status, res.data)) {
        throw new MailboxSyncError(401, 'Microsoft 365 OAuth refresh token has been revoked', 'OAUTH_REVOKED');
      }
      throw new MailboxSyncError(502, `Microsoft 365 refresh failed (${res.status})`, 'MAILBOX_OAUTH_REFRESH_FAILED');
    }
    return {
      accessToken: res.data.access_token,
      refreshToken: typeof res.data.refresh_token === 'string' ? res.data.refresh_token : undefined,
      expiresInSeconds: Number(res.data.expires_in) || 3600,
    };
  }

  async pollMessages(input: {
    accessToken: string;
    sinceCursor?: string;
    maxMessages: number;
  }): Promise<MailboxPollResult> {
    const query = new URLSearchParams({ $top: String(input.maxMessages) });
    if (input.sinceCursor) query.set('$skiptoken', input.sinceCursor);

    const res = await fetchMailboxJson(
      this.fetchImpl,
      `https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages?${query.toString()}`,
      { method: 'GET', headers: { authorization: `Bearer ${input.accessToken}` } },
      'M365 Poll'
    );
    if (!res.ok) {
      if (isRevokedOAuthError(res.status, res.data)) {
        throw new MailboxSyncError(401, 'Microsoft 365 OAuth access revoked', 'OAUTH_REVOKED');
      }
      throw new MailboxSyncError(502, `M365 poll failed with HTTP ${res.status}`, 'MAILBOX_POLL_FAILED');
    }
    const nextCursor = typeof res.data['@odata.deltaLink'] === 'string' ? res.data['@odata.deltaLink'] : undefined;
    return { messages: parsePolledMessages(res.data.value ?? res.data.messages), nextCursor };
  }

  async sendMessage(input: {
    accessToken: string;
    toEmail: string;
    subject: string;
    bodyText: string;
  }): Promise<{ externalMessageId: string }> {
    const res = await fetchMailboxJson(
      this.fetchImpl,
      'https://graph.microsoft.com/v1.0/me/sendMail',
      {
        method: 'POST',
        headers: { authorization: `Bearer ${input.accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          message: {
            subject: input.subject,
            body: { contentType: 'Text', content: input.bodyText },
            toRecipients: [{ emailAddress: { address: input.toEmail } }],
          },
          saveToSentItems: true,
        }),
      },
      'M365 Send'
    );
    if (!res.ok) {
      if (isRevokedOAuthError(res.status, res.data)) {
        throw new MailboxSyncError(401, 'Microsoft 365 OAuth access revoked', 'OAUTH_REVOKED');
      }
      throw new MailboxSyncError(502, `M365 send failed (${res.status})`, 'MAILBOX_SEND_FAILED');
    }
    return { externalMessageId: `m365-${Date.now()}` };
  }
}
