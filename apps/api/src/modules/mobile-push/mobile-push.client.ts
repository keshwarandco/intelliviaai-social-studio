import {
  MobilePushError,
  type ExpoPushMessage,
  type ExpoPushTicketResult,
} from './mobile-push.types.js';

export const DEFAULT_EXPO_PUSH_ENDPOINT = 'https://exp.host/--/api/v2/push/send';
const EXPO_PUSH_TIMEOUT_MS = 15_000;
const EXPO_PUSH_BATCH_SIZE = 100;

interface RawExpoTicket {
  status?: unknown;
  id?: unknown;
  message?: unknown;
  details?: {
    error?: unknown;
  };
}

interface RawExpoResponse {
  data?: RawExpoTicket | RawExpoTicket[];
}

export interface ExpoPushClientOptions {
  endpoint?: string;
  expoAccessToken?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

function isTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return true;
  return /timed?\s*out|aborted/i.test(err.message);
}

/**
 * Real Expo Push HTTP client targeting `https://exp.host/--/api/v2/push/send`
 * with bounded AbortSignal timeout and per-ticket error inspection.
 */
export class ExpoPushClient {
  private readonly endpoint: string;
  private readonly expoAccessToken?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: ExpoPushClientOptions = {}) {
    this.endpoint = options.endpoint ?? DEFAULT_EXPO_PUSH_ENDPOINT;
    this.expoAccessToken = options.expoAccessToken?.trim() || undefined;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? EXPO_PUSH_TIMEOUT_MS;
  }

  async sendMessages(messages: ExpoPushMessage[]): Promise<ExpoPushTicketResult[]> {
    if (messages.length === 0) return [];
    const results: ExpoPushTicketResult[] = [];
    for (let i = 0; i < messages.length; i += EXPO_PUSH_BATCH_SIZE) {
      const batch = messages.slice(i, i + EXPO_PUSH_BATCH_SIZE);
      const batchResults = await this.sendBatch(batch);
      results.push(...batchResults);
    }
    return results;
  }

  private async sendBatch(batch: ExpoPushMessage[]): Promise<ExpoPushTicketResult[]> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json',
      'accept-encoding': 'gzip, deflate',
    };
    if (this.expoAccessToken) {
      headers.authorization = `Bearer ${this.expoAccessToken}`;
    }

    let response: Response;
    try {
      response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(batch),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      if (isTimeoutError(err)) {
        throw new MobilePushError(504, 'Expo push gateway timed out', 'EXPO_GATEWAY_TIMEOUT');
      }
      throw new MobilePushError(
        502,
        `Expo push gateway request failed: ${err instanceof Error ? err.message : 'unknown error'}`,
        'EXPO_GATEWAY_UNREACHABLE'
      );
    }

    if (!response.ok) {
      if (response.status === 504) {
        throw new MobilePushError(504, 'Expo push gateway timed out (HTTP 504)', 'EXPO_GATEWAY_TIMEOUT');
      }
      throw new MobilePushError(
        502,
        `Expo push gateway returned HTTP ${response.status}`,
        'EXPO_GATEWAY_ERROR'
      );
    }

    let parsed: RawExpoResponse;
    try {
      parsed = (await response.json()) as RawExpoResponse;
    } catch {
      throw new MobilePushError(502, 'Expo push gateway returned invalid JSON', 'EXPO_INVALID_RESPONSE');
    }

    const tickets = Array.isArray(parsed.data) ? parsed.data : parsed.data ? [parsed.data] : [];
    if (tickets.length !== batch.length) {
      throw new MobilePushError(
        502,
        `Expo push ticket count mismatch (expected ${batch.length}, got ${tickets.length})`,
        'EXPO_INVALID_RESPONSE'
      );
    }

    return batch.map((message, index) => {
      const ticket = tickets[index];
      if (ticket?.status === 'ok') {
        return {
          token: message.to,
          status: 'ok',
          ticketId: typeof ticket.id === 'string' ? ticket.id : undefined,
        };
      }
      const errorCode =
        typeof ticket?.details?.error === 'string' ? ticket.details.error : undefined;
      const errorMessage =
        typeof ticket?.message === 'string' ? ticket.message : errorCode ?? 'Expo ticket error';
      return {
        token: message.to,
        status: 'error',
        errorCode,
        errorMessage,
      };
    });
  }
}
