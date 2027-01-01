import {
  IntegrationError,
  type IntegrationsService,
} from '../integrations/integrations.service.js';
import { DomainProviderError, safeProviderFetch } from './funnels.guards.js';

export interface CalendarBookingInput {
  workspaceId: string;
  provider: 'cal_com' | 'google_calendar';
  startTime: string;
  endTime?: string;
  timezone: string;
  attendee: {
    name: string;
    email: string;
    phone?: string;
  };
  eventTypeId?: number | string;
  calendarId?: string;
  notes?: string;
  funnelName: string;
}

export interface CalendarBookingResult {
  provider: 'cal_com' | 'google_calendar';
  externalBookingId: string;
  status: string;
  externalUrl?: string;
}

export type CalendarBookingClient = (
  input: CalendarBookingInput
) => Promise<CalendarBookingResult>;

/**
 * Creates a fail-closed Cal.com / Google Calendar booking dispatcher backed by
 * per-workspace WorkspaceIntegration secrets and bounded HTTP requests.
 */
export function createCalendarBookingClient(options: {
  integrationsService: Pick<IntegrationsService, 'resolveProviderCredentials'>;
  fetchImpl?: typeof fetch;
}): CalendarBookingClient {
  const fetchImpl = options.fetchImpl ?? fetch;

  return async (input) => {
    const creds = await options.integrationsService
      .resolveProviderCredentials(input.workspaceId, input.provider)
      .catch((err: unknown) => {
        if (err instanceof IntegrationError && (err.statusCode === 404 || err.statusCode === 503)) {
          return null;
        }
        throw err;
      });

    if (input.provider === 'cal_com') {
      const apiKey = creds?.secrets.apiKey?.trim();
      if (!apiKey) {
        throw new DomainProviderError(
          503,
          'Cal.com integration is not configured for this workspace',
          'BOOKING_PROVIDER_UNCONFIGURED'
        );
      }
      const eventTypeId = input.eventTypeId ?? creds?.secrets.eventTypeId;
      if (!eventTypeId) {
        throw new DomainProviderError(
          400,
          'eventTypeId is required for Cal.com booking',
          'EVENT_TYPE_REQUIRED'
        );
      }
      const numericEventTypeId =
        typeof eventTypeId === 'number' ? eventTypeId : Number(eventTypeId);
      const res = await safeProviderFetch(
        fetchImpl,
        'https://api.cal.com/v2/bookings',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${apiKey}`,
            'cal-api-version': '2024-08-13',
          },
          body: JSON.stringify({
            start: input.startTime,
            eventTypeId: Number.isFinite(numericEventTypeId) ? numericEventTypeId : eventTypeId,
            attendee: {
              name: input.attendee.name,
              email: input.attendee.email,
              timeZone: input.timezone,
              ...(input.attendee.phone ? { phoneNumber: input.attendee.phone } : {}),
            },
            ...(input.notes ? { metadata: { notes: input.notes } } : {}),
          }),
        },
        'Cal.com booking',
        'BOOKING'
      );
      const json = (await res.json().catch(() => ({}))) as {
        data?: { uid?: string; id?: number | string; status?: string };
        error?: { message?: string };
        message?: string;
      };
      if (!res.ok || (!json.data?.uid && !json.data?.id)) {
        throw new DomainProviderError(
          502,
          json.error?.message ?? json.message ?? `Cal.com booking failed (${res.status})`,
          'BOOKING_UPSTREAM_FAILED'
        );
      }
      return {
        provider: 'cal_com',
        externalBookingId: String(json.data.uid ?? json.data.id),
        status: json.data.status ?? 'ACCEPTED',
      };
    }

    const accessToken = creds?.secrets.accessToken?.trim();
    if (!accessToken) {
      throw new DomainProviderError(
        503,
        'Google Calendar integration is not configured for this workspace',
        'BOOKING_PROVIDER_UNCONFIGURED'
      );
    }
    const calendarId = input.calendarId?.trim() || creds?.secrets.calendarId?.trim() || 'primary';
    const startMs = Date.parse(input.startTime);
    if (!Number.isFinite(startMs)) {
      throw new DomainProviderError(400, 'Invalid booking startTime', 'VALIDATION_ERROR');
    }
    const endIso = input.endTime ?? new Date(startMs + 30 * 60_000).toISOString();

    const res = await safeProviderFetch(
      fetchImpl,
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          summary: `${input.funnelName} — ${input.attendee.name}`,
          description: input.notes ?? '',
          start: { dateTime: input.startTime, timeZone: input.timezone },
          end: { dateTime: endIso, timeZone: input.timezone },
          attendees: [{ email: input.attendee.email, displayName: input.attendee.name }],
        }),
      },
      'Google Calendar booking',
      'BOOKING'
    );
    const json = (await res.json().catch(() => ({}))) as {
      id?: string;
      status?: string;
      htmlLink?: string;
      error?: { message?: string };
    };
    if (!res.ok || !json.id) {
      throw new DomainProviderError(
        502,
        json.error?.message ?? `Google Calendar booking failed (${res.status})`,
        'BOOKING_UPSTREAM_FAILED'
      );
    }
    return {
      provider: 'google_calendar',
      externalBookingId: json.id,
      status: json.status ?? 'confirmed',
      ...(json.htmlLink ? { externalUrl: json.htmlLink } : {}),
    };
  };
}
