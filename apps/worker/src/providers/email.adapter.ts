import {
  executeProviderRequest,
  requireNonEmptyExternalId,
  type FetchLike,
} from './http-client.js';

export const DEFAULT_INBOUND_REPLY_DOMAIN = 'inbound.intelliviaai.com';

/**
 * Formats the Reply-To address used to route inbound email replies back into the workspace inbox.
 */
export function buildInboundReplyToAddress(
  replyToToken: string,
  domain = DEFAULT_INBOUND_REPLY_DOMAIN
): string {
  const token = replyToToken.trim();
  if (!token) {
    throw new Error('replyToToken must be non-empty');
  }
  return `reply+${token}@${domain}`;
}

export interface EmailSendInput {
  to: string;
  from: string;
  subject: string;
  body: string;
  replyToToken?: string;
  credentials: {
    apiKey: string;
  };
}

export class EmailAdapter {
  private readonly baseUrl: string;
  private readonly fetchImpl?: FetchLike;

  constructor(options: { baseUrl?: string; fetchImpl?: FetchLike } = {}) {
    this.baseUrl = options.baseUrl ?? 'https://api.resend.com/emails';
    this.fetchImpl = options.fetchImpl;
  }

  /**
   * Sends a transactional/marketing email with optional `reply+<token>@inbound.intelliviaai.com` Reply-To header.
   */
  async send(input: EmailSendInput): Promise<{ externalMessageId: string }> {
    const apiKey = input.credentials.apiKey?.trim();
    if (!apiKey) {
      throw new Error('email apiKey is required');
    }

    const replyTo = input.replyToToken
      ? buildInboundReplyToAddress(input.replyToToken)
      : undefined;

    const res = await executeProviderRequest<{ id?: string; MessageId?: string }>({
      provider: 'resend_email',
      url: this.baseUrl,
      headers: { authorization: `Bearer ${apiKey}` },
      body: {
        from: input.from,
        to: [input.to],
        subject: input.subject,
        html: input.body,
        ...(replyTo ? { reply_to: replyTo } : {}),
      },
      fetchImpl: this.fetchImpl,
    });

    return {
      externalMessageId: requireNonEmptyExternalId(
        'resend_email',
        res.data.id ?? res.data.MessageId
      ),
    };
  }
}
