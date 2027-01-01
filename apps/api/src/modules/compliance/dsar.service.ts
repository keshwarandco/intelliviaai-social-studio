import {
  DIRECT_CHANNELS,
  getRegulationProfile,
  type DirectChannel,
  type TargetCountry,
} from '@intellivia/shared';
import { WorkspaceModel } from '../../models/workspace.model.js';
import { isValidObjectIdValue } from '../../plugins/tenant-plugin.js';
import { addMonthsUtc } from './preflight.service.js';
import {
  DsarRequestSchema,
  ImportContactsSchema,
  RecordConsentSchema,
  anonymizedEmailForContact,
  getDsarDueDate,
  isDirectChannel,
  unionUnique,
  type ImportContactItem,
} from './compliance.schemas.js';
import {
  createMongoDsarStore,
  type DsarStore,
  type StoredConsentRecord,
  type StoredContact,
  type StoredPrivacyRequest,
  type UpdateContactPatch,
} from './dsar.store.js';

export {
  DsarRequestSchema,
  ImportContactsSchema,
  RecordConsentSchema,
  anonymizedEmailForContact,
  getDsarDueDate,
} from './compliance.schemas.js';
export type {
  DsarStore,
  StoredConsentRecord,
  StoredContact,
  StoredPrivacyRequest,
} from './dsar.store.js';

export class ComplianceError extends Error {
  public readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'ComplianceError';
    this.statusCode = statusCode;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

const CHANNEL_OPT_IN_FIELD: Record<
  DirectChannel,
  'smsOptIn' | 'emailOptIn' | 'whatsappOptIn' | 'rcsOptIn' | 'webPushOptIn'
> = {
  sms: 'smsOptIn',
  email: 'emailOptIn',
  whatsapp: 'whatsappOptIn',
  rcs: 'rcsOptIn',
  web_push: 'webPushOptIn',
};

function applyOptInOverrides(
  patch: UpdateContactPatch,
  item: ImportContactItem,
  suppressedSet: ReadonlySet<DirectChannel>
): void {
  for (const ch of DIRECT_CHANNELS) {
    const field = CHANNEL_OPT_IN_FIELD[ch];
    if (suppressedSet.has(ch)) {
      patch[field] = false;
    } else if (item[field] !== undefined) {
      patch[field] = item[field];
    }
  }
}

const EMAIL_LIKE_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_LIKE_REGEX = /^\+?\d[\d\s\-().]{5,}$/;

function sanitizeErasureRequestedBy(
  requestedBy: string | undefined,
  contact: StoredContact,
  queryEmail?: string
): string {
  if (!requestedBy) {
    return 'data_subject';
  }
  const trimmed = requestedBy.trim();
  if (trimmed.length === 0) {
    return 'data_subject';
  }
  const lower = trimmed.toLowerCase();
  const fullName =
    contact.firstName && contact.lastName
      ? `${contact.firstName} ${contact.lastName}`.toLowerCase()
      : undefined;
  if (
    lower === contact.email?.toLowerCase() ||
    lower === queryEmail?.toLowerCase() ||
    trimmed === contact.phone ||
    lower === contact.firstName?.toLowerCase() ||
    lower === contact.lastName?.toLowerCase() ||
    (fullName !== undefined && lower === fullName) ||
    EMAIL_LIKE_REGEX.test(trimmed) ||
    PHONE_LIKE_REGEX.test(trimmed)
  ) {
    return 'data_subject';
  }
  return trimmed;
}

async function defaultGetWorkspaceCountry(workspaceId: string): Promise<TargetCountry | null> {
  if (!isValidObjectIdValue(workspaceId)) return null;
  const ws = await WorkspaceModel.findById(workspaceId).lean();
  return ws?.country ?? null;
}

export class DsarService {
  private readonly store: DsarStore;
  private readonly getWorkspaceCountry: (workspaceId: string) => Promise<TargetCountry | null>;

  constructor(
    options: {
      store?: DsarStore;
      getWorkspaceCountry?: (workspaceId: string) => Promise<TargetCountry | null>;
    } = {}
  ) {
    this.store = options.store ?? createMongoDsarStore();
    this.getWorkspaceCountry = options.getWorkspaceCountry ?? defaultGetWorkspaceCountry;
  }

  async importContacts(
    workspaceId: string,
    input: unknown
  ): Promise<{
    imported: number;
    updated: number;
    skipped: number;
    contacts: StoredContact[];
  }> {
    const parsed = ImportContactsSchema.parse(input);
    const workspaceCountry = (await this.getWorkspaceCountry(workspaceId)) ?? 'GB';

    let imported = 0;
    let updated = 0;
    let skipped = 0;
    const contacts: StoredContact[] = [];

    for (const item of parsed.contacts) {
      const normalizedEmail = item.email?.toLowerCase().trim();
      const normalizedPhone = item.phone?.trim();
      const emailMatch = normalizedEmail
        ? await this.store.findContactByEmail(workspaceId, normalizedEmail)
        : null;
      const phoneMatch = normalizedPhone
        ? await this.store.findContactByPhone(workspaceId, normalizedPhone)
        : null;

      if (emailMatch && phoneMatch && emailMatch.id !== phoneMatch.id) {
        skipped += 1;
        continue;
      }

      if (
        !emailMatch &&
        phoneMatch &&
        normalizedEmail !== undefined &&
        phoneMatch.email &&
        phoneMatch.email !== normalizedEmail
      ) {
        skipped += 1;
        continue;
      }

      const existing = emailMatch ?? phoneMatch;

      if (existing) {
        if (existing.isErased) {
          skipped += 1;
          continue;
        }

        const mergedSuppressed = unionUnique(
          existing.suppressedChannels,
          item.suppressedChannels ?? []
        );
        const country = item.country ?? existing.country;
        const patch: UpdateContactPatch = {
          country,
          consentModel: getRegulationProfile(country).consentModel,
          suppressedChannels: mergedSuppressed,
          tags: item.tags ? unionUnique(existing.tags, item.tags) : existing.tags,
          ...(normalizedEmail !== undefined && !existing.email ? { email: normalizedEmail } : {}),
          ...(normalizedPhone !== undefined ? { phone: normalizedPhone } : {}),
          ...(item.firstName !== undefined ? { firstName: item.firstName } : {}),
          ...(item.lastName !== undefined ? { lastName: item.lastName } : {}),
          ...(item.timezone !== undefined ? { timezone: item.timezone } : {}),
          ...(item.source !== undefined ? { source: item.source } : {}),
          ...(item.caslConsentType !== undefined ? { caslConsentType: item.caslConsentType } : {}),
          ...(item.caslConsentedAt !== undefined
            ? { caslConsentedAt: new Date(item.caslConsentedAt) }
            : {}),
        };
        applyOptInOverrides(patch, item, new Set<DirectChannel>(mergedSuppressed));

        const saved = await this.store.updateContact(workspaceId, existing.id, patch);
        if (saved) {
          updated += 1;
          contacts.push(saved);
        }
        continue;
      }

      const country = item.country ?? workspaceCountry;
      const initialSuppressed = unionUnique([], item.suppressedChannels ?? []);
      const suppressedSet = new Set<DirectChannel>(initialSuppressed);
      const created = await this.store.createContact({
        workspaceId,
        email: normalizedEmail,
        phone: normalizedPhone,
        firstName: item.firstName,
        lastName: item.lastName,
        country,
        timezone: item.timezone,
        smsOptIn: suppressedSet.has('sms') ? false : (item.smsOptIn ?? false),
        emailOptIn: suppressedSet.has('email') ? false : (item.emailOptIn ?? false),
        whatsappOptIn: suppressedSet.has('whatsapp') ? false : (item.whatsappOptIn ?? false),
        rcsOptIn: suppressedSet.has('rcs') ? false : (item.rcsOptIn ?? false),
        webPushOptIn: suppressedSet.has('web_push') ? false : (item.webPushOptIn ?? false),
        suppressedChannels: initialSuppressed,
        caslConsentType: item.caslConsentType,
        caslConsentedAt: item.caslConsentedAt ? new Date(item.caslConsentedAt) : undefined,
        consentModel: getRegulationProfile(country).consentModel,
        tags: unionUnique([], item.tags ?? []),
        source: item.source,
        isErased: false,
      });
      imported += 1;
      contacts.push(created);
    }

    return { imported, updated, skipped, contacts };
  }

  async recordConsent(
    workspaceId: string,
    contactId: string,
    input: unknown,
    actorUserId?: string
  ): Promise<{ contact: StoredContact; consentRecord: StoredConsentRecord }> {
    const parsed = RecordConsentSchema.parse(input);
    const contact = await this.store.findContactById(workspaceId, contactId);
    if (!contact) {
      throw new ComplianceError(404, 'Contact not found');
    }

    const isWithdrawal = !parsed.granted || parsed.consentType === 'withdrawn';
    if (contact.isErased && !isWithdrawal) {
      throw new ComplianceError(409, 'Cannot grant consent for an erased contact');
    }

    const profile = getRegulationProfile(contact.country);
    const consentModel = parsed.consentModel ?? contact.consentModel ?? profile.consentModel;
    const grantedAt = parsed.grantedAt ? new Date(parsed.grantedAt) : new Date();
    const withdrawnAt = isWithdrawal ? grantedAt : undefined;
    const expiresAt = parsed.expiresAt
      ? new Date(parsed.expiresAt)
      : !isWithdrawal && consentModel === 'CASL' && parsed.consentType === 'implied'
        ? addMonthsUtc(grantedAt, profile.caslImpliedExpiryMonths ?? 24)
        : undefined;

    const patch: UpdateContactPatch = { consentModel };
    if (parsed.channel === 'marketing_all') {
      for (const ch of DIRECT_CHANNELS) {
        patch[CHANNEL_OPT_IN_FIELD[ch]] = !isWithdrawal;
      }
      patch.suppressedChannels = isWithdrawal ? [...DIRECT_CHANNELS] : [];
    } else if (isDirectChannel(parsed.channel)) {
      patch[CHANNEL_OPT_IN_FIELD[parsed.channel]] = !isWithdrawal;
      patch.suppressedChannels = isWithdrawal
        ? unionUnique(contact.suppressedChannels, [parsed.channel])
        : contact.suppressedChannels.filter((ch) => ch !== parsed.channel);
    }

    if (
      !isWithdrawal &&
      profile.consentModel === 'CASL' &&
      (parsed.channel === 'marketing_all' || isDirectChannel(parsed.channel)) &&
      (parsed.consentType === 'express' || parsed.consentType === 'implied')
    ) {
      patch.caslConsentType = parsed.consentType;
      patch.caslConsentedAt = grantedAt;
    }

    const updatedContact = await this.store.updateContact(workspaceId, contact.id, patch);
    if (!updatedContact) {
      throw new ComplianceError(404, 'Contact not found');
    }

    const consentRecord = await this.store.createConsentRecord({
      workspaceId,
      contactId: contact.id,
      subjectEmail: contact.email,
      subjectPhone: contact.phone,
      channel: parsed.channel,
      consentType: parsed.consentType,
      consentModel,
      purpose: parsed.purpose,
      source: parsed.source,
      granted: !isWithdrawal,
      grantedAt,
      expiresAt,
      withdrawnAt,
      evidence: parsed.evidence ? { ...parsed.evidence } : undefined,
      recordedByUserId: actorUserId,
    });

    return { contact: updatedContact, consentRecord };
  }

  private async resolveContact(
    workspaceId: string,
    query: { contactId?: string; email?: string }
  ): Promise<StoredContact> {
    const contact = query.contactId
      ? await this.store.findContactById(workspaceId, query.contactId)
      : query.email
        ? await this.store.findContactByEmail(workspaceId, query.email)
        : null;
    if (!contact) {
      throw new ComplianceError(404, 'Contact not found');
    }
    return contact;
  }

  async exportDsar(
    workspaceId: string,
    input: unknown,
    actorUserId?: string
  ): Promise<{
    request: StoredPrivacyRequest;
    exportBundle: {
      exportedAt: string;
      contact: StoredContact;
      consentRecords: StoredConsentRecord[];
      privacyRequests: StoredPrivacyRequest[];
    };
  }> {
    const parsed = DsarRequestSchema.parse(input);
    const contact = await this.resolveContact(workspaceId, parsed);
    const now = new Date();
    const consentModel = contact.consentModel ?? getRegulationProfile(contact.country).consentModel;

    const [consentRecords, privacyRequests] = await Promise.all([
      this.store.listConsentRecordsByContact(workspaceId, contact.id),
      this.store.listPrivacyRequestsByContact(workspaceId, contact.id),
    ]);

    const request = await this.store.createPrivacyRequest({
      workspaceId,
      contactId: contact.id,
      subjectEmail: contact.email,
      subjectPhone: contact.phone,
      requestType: 'export',
      status: 'completed',
      consentModel,
      requestedAt: now,
      dueAt: getDsarDueDate(consentModel, now),
      completedAt: now,
      requestedBy: parsed.requestedBy ?? 'data_subject',
      processedByUserId: actorUserId,
      notes: parsed.notes,
    });

    return {
      request,
      exportBundle: {
        exportedAt: now.toISOString(),
        contact,
        consentRecords,
        privacyRequests,
      },
    };
  }

  async eraseDsar(
    workspaceId: string,
    input: unknown,
    actorUserId?: string
  ): Promise<{
    request: StoredPrivacyRequest;
    contact: StoredContact;
    alreadyErased: boolean;
  }> {
    const parsed = DsarRequestSchema.parse(input);
    const contact = await this.resolveContact(workspaceId, parsed);
    const consentModel = contact.consentModel ?? getRegulationProfile(contact.country).consentModel;
    const anonymizedEmail = anonymizedEmailForContact(contact.id);

    if (contact.isErased) {
      const existingRequests = await this.store.listPrivacyRequestsByContact(workspaceId, contact.id);
      const existingEraseRequest = [...existingRequests]
        .reverse()
        .find((req) => req.requestType === 'anonymize' || req.requestType === 'delete');
      if (existingEraseRequest) {
        return { request: existingEraseRequest, contact, alreadyErased: true };
      }
    }

    const now = new Date();
    const updatedContact = await this.store.updateContact(workspaceId, contact.id, {
      email: anonymizedEmail,
      phone: undefined,
      firstName: undefined,
      lastName: undefined,
      smsOptIn: false,
      emailOptIn: false,
      whatsappOptIn: false,
      rcsOptIn: false,
      webPushOptIn: false,
      suppressedChannels: [...DIRECT_CHANNELS],
      caslConsentType: undefined,
      caslConsentedAt: undefined,
      tags: [],
      source: 'dsar_erased',
      isErased: true,
      erasedAt: contact.erasedAt ?? now,
    });

    if (!updatedContact) {
      throw new ComplianceError(404, 'Contact not found');
    }

    await this.store.anonymizeConsentRecordsByContact(workspaceId, contact.id, anonymizedEmail);
    await this.store.anonymizePrivacyRequestsByContact(workspaceId, contact.id, anonymizedEmail);

    const request = await this.store.createPrivacyRequest({
      workspaceId,
      contactId: contact.id,
      subjectEmail: anonymizedEmail,
      requestType: 'anonymize',
      status: 'completed',
      consentModel,
      requestedAt: now,
      dueAt: getDsarDueDate(consentModel, now),
      completedAt: now,
      requestedBy: sanitizeErasureRequestedBy(parsed.requestedBy, contact, parsed.email),
      processedByUserId: actorUserId,
      notes: parsed.notes,
    });

    return { request, contact: updatedContact, alreadyErased: contact.isErased };
  }
}
