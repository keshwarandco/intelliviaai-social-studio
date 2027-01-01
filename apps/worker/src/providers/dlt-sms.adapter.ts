import {
  executeProviderRequest,
  requireNonEmptyExternalId,
  type FetchLike,
} from './http-client.js';

const DEFAULT_MSG91_DLT_URL = 'https://control.msg91.com/api/v5/flow/';
const DEFAULT_SMSGATEWAYHUB_DLT_URL = 'https://www.smsgatewayhub.com/api/mt/SendSMS';

export interface DltSmsSendInput {
  to: string;
  body: string;
  dltEntityId: string;
  senderHeader: string;
  dltTemplateId: string;
  credentials: {
    apiKey: string;
    provider?: 'smsgatewayhub_dlt' | 'msg91_dlt';
  };
}

export class DltSmsAdapter {
  private readonly baseUrl?: string;
  private readonly fetchImpl?: FetchLike;

  constructor(options: { baseUrl?: string; fetchImpl?: FetchLike } = {}) {
    this.baseUrl = options.baseUrl;
    this.fetchImpl = options.fetchImpl;
  }

  /**
   * Sends India TRAI DLT-registered SMS via SMSGatewayHub or MSG91, validating required entity,
   * header, and template IDs.
   */
  async send(input: DltSmsSendInput): Promise<{ externalMessageId: string }> {
    const apiKey = input.credentials.apiKey?.trim();
    if (!apiKey) {
      throw new Error('dlt_sms apiKey is required');
    }
    if (!input.dltEntityId?.trim()) {
      throw new Error('India TRAI DLT requires non-empty dltEntityId');
    }
    if (!input.senderHeader?.trim()) {
      throw new Error('India TRAI DLT requires non-empty senderHeader');
    }
    if (!input.dltTemplateId?.trim()) {
      throw new Error('India TRAI DLT requires non-empty dltTemplateId');
    }

    const provider = input.credentials.provider ?? 'msg91_dlt';
    const isSmsGatewayHub = provider === 'smsgatewayhub_dlt';
    const url =
      this.baseUrl ??
      (isSmsGatewayHub ? DEFAULT_SMSGATEWAYHUB_DLT_URL : DEFAULT_MSG91_DLT_URL);

    const res = await executeProviderRequest<{
      request_id?: string;
      messageId?: string;
      JobId?: string;
      MessageData?: Array<{ MessageId?: string }>;
    }>({
      provider,
      url,
      headers: isSmsGatewayHub ? {} : { authkey: apiKey },
      body: isSmsGatewayHub
        ? {
            APIKey: apiKey,
            senderid: input.senderHeader.trim(),
            EntityId: input.dltEntityId.trim(),
            DLTTemplateId: input.dltTemplateId.trim(),
            number: input.to,
            text: input.body,
            channel: '2',
            DCS: '0',
            flashsms: '0',
          }
        : {
            template_id: input.dltTemplateId.trim(),
            sender: input.senderHeader.trim(),
            dlt_entity_id: input.dltEntityId.trim(),
            mobiles: input.to,
            message: input.body,
          },
      fetchImpl: this.fetchImpl,
    });

    const rawId = isSmsGatewayHub
      ? res.data.MessageData?.[0]?.MessageId ??
        res.data.JobId ??
        res.data.messageId ??
        res.data.request_id
      : res.data.request_id ??
        res.data.messageId ??
        res.data.MessageData?.[0]?.MessageId;

    return {
      externalMessageId: requireNonEmptyExternalId(provider, rawId),
    };
  }
}
