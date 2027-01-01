import {
  executeProviderRequest,
  requireNonEmptyExternalId,
  type FetchLike,
} from './http-client.js';

export interface WhatsAppSendInput {
  to: string;
  body: string;
  templateName?: string;
  languageCode?: string;
  credentials: {
    accessToken: string;
    phoneNumberId: string;
  };
}

export class WhatsAppCloudAdapter {
  private readonly baseUrl: string;
  private readonly fetchImpl?: FetchLike;

  constructor(options: { baseUrl?: string; fetchImpl?: FetchLike } = {}) {
    this.baseUrl = options.baseUrl ?? 'https://graph.facebook.com/v21.0';
    this.fetchImpl = options.fetchImpl;
  }

  /**
   * Dispatches a template or text message via Meta WhatsApp Cloud API.
   */
  async send(input: WhatsAppSendInput): Promise<{ externalMessageId: string }> {
    const token = input.credentials.accessToken?.trim();
    const phoneNumberId = input.credentials.phoneNumberId?.trim();
    if (!token || !phoneNumberId) {
      throw new Error('meta_whatsapp_cloud accessToken and phoneNumberId are required');
    }

    const payload = input.templateName
      ? {
          messaging_product: 'whatsapp',
          to: input.to,
          type: 'template',
          template: {
            name: input.templateName,
            language: { code: input.languageCode ?? 'en_US' },
          },
        }
      : {
          messaging_product: 'whatsapp',
          to: input.to,
          type: 'text',
          text: { body: input.body },
        };

    const res = await executeProviderRequest<{ messages?: Array<{ id?: string }> }>({
      provider: 'meta_whatsapp_cloud',
      url: `${this.baseUrl}/${phoneNumberId}/messages`,
      headers: { authorization: `Bearer ${token}` },
      body: payload,
      fetchImpl: this.fetchImpl,
    });

    return {
      externalMessageId: requireNonEmptyExternalId(
        'meta_whatsapp_cloud',
        res.data.messages?.[0]?.id
      ),
    };
  }
}
