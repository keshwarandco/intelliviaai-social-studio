import type { TargetCountry } from '@intellivia/shared';
import {
  executeProviderRequest,
  requireNonEmptyExternalId,
  type FetchLike,
} from './http-client.js';

const A2P_10DLC_COUNTRIES = new Set<TargetCountry>(['US', 'CA']);

export interface TwilioSmsSendInput {
  to: string;
  country: TargetCountry;
  body: string;
  credentials: {
    accountSid: string;
    authToken: string;
    messagingServiceSid?: string;
    from?: string;
  };
}

export class TwilioSmsAdapter {
  private readonly baseUrl: string;
  private readonly fetchImpl?: FetchLike;

  constructor(options: { baseUrl?: string; fetchImpl?: FetchLike } = {}) {
    this.baseUrl = options.baseUrl ?? 'https://api.twilio.com/2010-04-01';
    this.fetchImpl = options.fetchImpl;
  }

  /**
   * Sends SMS via Twilio Programmable Messaging, enforcing A2P 10DLC MessagingServiceSid for US/CA
   * and supporting alphanumeric sender IDs for UK/EU/AU/NZ.
   */
  async send(input: TwilioSmsSendInput): Promise<{ externalMessageId: string }> {
    const accountSid = input.credentials.accountSid?.trim();
    const authToken = input.credentials.authToken?.trim();
    if (!accountSid || !authToken) {
      throw new Error('twilio_sms accountSid and authToken are required');
    }

    const messagingServiceSid = input.credentials.messagingServiceSid?.trim();
    const from = input.credentials.from?.trim();

    if (A2P_10DLC_COUNTRIES.has(input.country) && !messagingServiceSid && !from) {
      throw new Error(
        `twilio_sms requires A2P 10DLC messagingServiceSid or approved 10DLC number for ${input.country}`
      );
    }
    if (!messagingServiceSid && !from) {
      throw new Error('twilio_sms requires messagingServiceSid or from sender ID');
    }

    const basicAuth = Buffer.from(`${accountSid}:${authToken}`).toString('base64');
    const form: Record<string, string> = {
      To: input.to,
      Body: input.body,
      ...(messagingServiceSid ? { MessagingServiceSid: messagingServiceSid } : { From: from! }),
    };

    const res = await executeProviderRequest<{ sid?: string }>({
      provider: 'twilio_sms',
      url: `${this.baseUrl}/Accounts/${accountSid}/Messages.json`,
      headers: { authorization: `Basic ${basicAuth}` },
      body: form,
      isFormUrlEncoded: true,
      fetchImpl: this.fetchImpl,
    });

    return {
      externalMessageId: requireNonEmptyExternalId('twilio_sms', res.data.sid),
    };
  }
}
