import { isValidObjectIdValue } from '../../plugins/tenant-plugin.js';
import type {
  CalendarBookingClient,
  CalendarBookingResult,
} from './booking.client.js';
import {
  FunnelBookSchema,
  FunnelsError,
  type FunnelAttributionTouchpointInput,
  type FunnelConversionEventInput,
  type FunnelsStore,
} from './funnels.types.js';

export interface FunnelBookingDeps {
  store: FunnelsStore;
  bookingClient?: CalendarBookingClient;
  recordAttributionTouchpoint: (input: FunnelAttributionTouchpointInput) => Promise<unknown>;
  recordConversionEvent: (
    input: FunnelConversionEventInput
  ) => Promise<{ conversionId: string } | void>;
  now: () => Date;
}

function splitName(fullName: string): { firstName?: string; lastName?: string } {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return {};
  if (parts.length === 1) return { firstName: parts[0] };
  return { firstName: parts[0], lastName: parts.slice(1).join(' ') };
}

export async function handleFunnelBooking(
  deps: FunnelBookingDeps,
  params: {
    workspaceId: string;
    organizationId: string;
    funnelId: string;
    rawInput: unknown;
  }
): Promise<{
  booking: CalendarBookingResult & { startTime: string; timezone: string };
  contactId: string;
  conversionEventId?: string;
}> {
  const funnel = await deps.store.findFunnelById(params.workspaceId, params.funnelId);
  if (!funnel) {
    throw new FunnelsError(404, 'Funnel not found', 'FUNNEL_NOT_FOUND');
  }

  const parsed = FunnelBookSchema.parse(params.rawInput);
  if (!parsed.gdprConsent) {
    throw new FunnelsError(
      400,
      'Explicit GDPR consent is required for booking',
      'GDPR_CONSENT_REQUIRED'
    );
  }
  if (parsed.adCampaignId && !isValidObjectIdValue(parsed.adCampaignId)) {
    throw new FunnelsError(400, 'Invalid adCampaignId', 'VALIDATION_ERROR');
  }
  if (!deps.bookingClient) {
    throw new FunnelsError(
      503,
      'Calendar booking integration is not configured',
      'BOOKING_PROVIDER_UNCONFIGURED'
    );
  }

  const bookingResult = await deps.bookingClient({
    workspaceId: params.workspaceId,
    provider: parsed.provider,
    startTime: parsed.startTime,
    endTime: parsed.endTime,
    timezone: parsed.timezone,
    attendee: parsed.attendee,
    eventTypeId: parsed.eventTypeId,
    calendarId: parsed.calendarId,
    notes: parsed.notes,
    funnelName: funnel.name,
  });

  const { firstName, lastName } = splitName(parsed.attendee.name);
  const { contactId } = await deps.store.upsertLeadContactAndConsent({
    workspaceId: params.workspaceId,
    email: parsed.attendee.email,
    phone: parsed.attendee.phone,
    firstName,
    lastName,
    country: parsed.attendee.country,
    source: `funnel_booking:${funnel.slug}`,
    purpose: 'Funnel calendar booking',
  });

  await deps.store.incrementFunnelCounter(params.workspaceId, funnel.id, 'bookingsCount');

  const conversionResult = await deps.recordConversionEvent({
    workspaceId: params.workspaceId,
    organizationId: params.organizationId,
    idempotencyKey:
      parsed.idempotencyKey ?? `funnel_book:${funnel.id}:${bookingResult.externalBookingId}`,
    source: 'funnel_booking',
    eventName: 'Schedule',
    valueMinor: parsed.valueMinor,
    currency: parsed.currency,
    contactId,
    adCampaignId: parsed.adCampaignId,
    email: parsed.attendee.email,
    phone: parsed.attendee.phone,
    firstName,
    lastName,
    country: parsed.attendee.country,
    fbp: parsed.fbp,
    fbc: parsed.fbc,
    gclid: parsed.gclid,
  });
  const conversionEventId =
    conversionResult && typeof conversionResult === 'object'
      ? conversionResult.conversionId
      : undefined;

  await deps.recordAttributionTouchpoint({
    workspaceId: params.workspaceId,
    organizationId: params.organizationId,
    touchpointType: 'funnel_booking',
    channel: parsed.utmSource?.trim() || undefined,
    occurredAt: deps.now(),
    contactId,
    funnelId: funnel.id,
    adCampaignId: parsed.adCampaignId,
    utmSource: parsed.utmSource,
    utmMedium: parsed.utmMedium,
    utmCampaign: parsed.utmCampaign,
    conversionEventId,
    valueMinor: parsed.valueMinor,
    currency: parsed.currency,
    metadata: {
      provider: bookingResult.provider,
      externalBookingId: bookingResult.externalBookingId,
    },
  });

  return {
    booking: {
      ...bookingResult,
      startTime: parsed.startTime,
      timezone: parsed.timezone,
    },
    contactId,
    ...(conversionEventId ? { conversionEventId } : {}),
  };
}
