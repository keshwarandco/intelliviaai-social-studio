import type { MailboxProvider } from '@intellivia/shared';
import {
  M365MailboxAdapter,
  fetchMailboxJson,
  isRevokedOAuthError,
  parsePolledMessages,
} from './mailbox-sync.m365.js';
import {
  MailboxSyncError,
  type MailboxOAuthConfig,
  type MailboxPollResult,
  type MailboxProviderAdapter,
  type OAuthExchangeResult,
} from './mailbox-sync.types.js';

class GmailMailboxAdapter implements MailboxProviderAdapter {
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
    if (!this.config.googleClientId || !this.config.googleClientSecret) {
      throw new MailboxSyncError(503, 'Google OAuth client credentials are not configured', 'MAILBOX_NOT_CONFIGURED');
    }

    const params = new URLSearchParams({
      grant_type: 'authorization_code',
      code: input.authorizationCode,
      redirect_uri: input.redirectUri,
      client_id: this.config.googleClientId,
      client_secret: this.config.googleClientSecret,
    });
    if (input.codeVerifier) params.set('code_verifier', input.codeVerifier);

    const tokenRes = await fetchMailboxJson(
      this.fetchImpl,
      'https://oauth2.googleapis.com/token',
      { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: params.toString() },
      'Gmail OAuth'
    );
    if (!tokenRes.ok || typeof tokenRes.data.access_token !== 'string') {
      throw new MailboxSyncError(502, 'Gmail OAuth authorization code exchange failed', 'MAILBOX_OAUTH_FAILED');
    }

    const accessToken = tokenRes.data.access_token;
    const refreshToken = typeof tokenRes.data.refresh_token === 'string' ? tokenRes.data.refresh_token : '';
    if (!refreshToken) {
      throw new MailboxSyncError(400, 'Gmail OAuth did not return a refresh token', 'MISSING_REFRESH_TOKEN');
    }
    const expiresInSeconds = Number(tokenRes.data.expires_in) || 3600;

    const profileRes = await fetchMailboxJson(
      this.fetchImpl,
      'https://gmail.googleapis.com/gmail/v1/users/me/profile',
      { method: 'GET', headers: { authorization: `Bearer ${accessToken}` } },
      'Gmail Profile'
    );
    const emailAddress =
      typeof profileRes.data.emailAddress === 'string'
        ? profileRes.data.emailAddress.trim().toLowerCase()
        : input.fallbackEmailAddress?.toLowerCase() ?? '';
    if (!emailAddress) {
      throw new MailboxSyncError(502, 'Unable to resolve Gmail account email address', 'MAILBOX_PROFILE_ERROR');
    }

    return {
      emailAddress,
      accessToken,
      refreshToken,
      expiresInSeconds,
      initialCursor: typeof profileRes.data.historyId === 'string' ? profileRes.data.historyId : undefined,
    };
  }

  async refreshAccessToken(refreshToken: string) {
    if (!this.config.googleClientId || !this.config.googleClientSecret) {
      throw new MailboxSyncError(503, 'Google OAuth client credentials are not configured', 'MAILBOX_NOT_CONFIGURED');
    }
    const params = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: this.config.googleClientId,
      client_secret: this.config.googleClientSecret,
    });
    const res = await fetchMailboxJson(
      this.fetchImpl,
      'https://oauth2.googleapis.com/token',
      { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: params.toString() },
      'Gmail OAuth Refresh'
    );
    if (!res.ok || typeof res.data.access_token !== 'string') {
      if (isRevokedOAuthError(res.status, res.data)) {
        throw new MailboxSyncError(401, 'Gmail OAuth refresh token has been revoked', 'OAUTH_REVOKED');
      }
      throw new MailboxSyncError(502, `Gmail OAuth refresh failed (${res.status})`, 'MAILBOX_OAUTH_REFRESH_FAILED');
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
    labelFilter?: string;
  }): Promise<MailboxPollResult> {
    const query = new URLSearchParams({ maxResults: String(input.maxMessages) });
    if (input.sinceCursor) query.set('pageToken', input.sinceCursor);
    if (input.labelFilter) query.set('labelIds', input.labelFilter);

    const res = await fetchMailboxJson(
      this.fetchImpl,
      `https://gmail.googleapis.com/gmail/v1/users/me/messages?${query.toString()}`,
      { method: 'GET', headers: { authorization: `Bearer ${input.accessToken}` } },
      'Gmail Poll'
    );
    if (!res.ok) {
      if (isRevokedOAuthError(res.status, res.data)) {
        throw new MailboxSyncError(401, 'Gmail OAuth access revoked', 'OAUTH_REVOKED');
      }
      throw new MailboxSyncError(502, `Gmail poll failed with HTTP ${res.status}`, 'MAILBOX_POLL_FAILED');
    }
    const nextCursor =
      typeof res.data.nextCursor === 'string'
        ? res.data.nextCursor
        : typeof res.data.nextPageToken === 'string'
          ? res.data.nextPageToken
          : undefined;
    return { messages: parsePolledMessages(res.data.messages), nextCursor };
  }

  async sendMessage(input: {
    accessToken: string;
    toEmail: string;
    subject: string;
    bodyText: string;
    threadKey?: string;
  }): Promise<{ externalMessageId: string }> {
    const rawMime = Buffer.from(
      `To: ${input.toEmail}\r\nSubject: ${input.subject}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${input.bodyText}`,
      'utf8'
    ).toString('base64url');

    const res = await fetchMailboxJson(
      this.fetchImpl,
      'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
      {
        method: 'POST',
        headers: { authorization: `Bearer ${input.accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ raw: rawMime, ...(input.threadKey ? { threadId: input.threadKey } : {}) }),
      },
      'Gmail Send'
    );
    if (!res.ok || typeof res.data.id !== 'string') {
      if (isRevokedOAuthError(res.status, res.data)) {
        throw new MailboxSyncError(401, 'Gmail OAuth access revoked', 'OAUTH_REVOKED');
      }
      throw new MailboxSyncError(502, `Gmail send failed (${res.status})`, 'MAILBOX_SEND_FAILED');
    }
    return { externalMessageId: res.data.id };
  }
}

export function createMailboxProviderAdapter(
  provider: MailboxProvider,
  config: MailboxOAuthConfig,
  fetchImpl: typeof fetch = fetch
): MailboxProviderAdapter {
  return provider === 'gmail_oauth'
    ? new GmailMailboxAdapter(config, fetchImpl)
    : new M365MailboxAdapter(config, fetchImpl);
}
