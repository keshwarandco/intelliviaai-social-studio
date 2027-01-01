import { afterEach, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import mongoose from 'mongoose';
import {
  DIRECT_CHANNELS,
  getRegulationProfile,
  type TargetCountry,
} from '@intellivia/shared';
import { ContactModel } from '../src/models/contact.model.js';
import {
  checkRecipientCompliance,
  type WorkspaceComplianceConfig,
} from '../src/modules/compliance/preflight.service.js';
import {
  DsarService,
  type DsarStore,
  type StoredConsentRecord,
  type StoredContact,
  type StoredPrivacyRequest,
} from '../src/modules/compliance/dsar.service.js';
import { registerComplianceRoutes } from '../src/modules/compliance/compliance.routes.js';
import { MissingTenantScopeError } from '../src/plugins/tenant-plugin.js';
import { configureAuthGuard, signAccessToken } from '../src/plugins/auth-guard.js';
import { createInMemoryAuthStore, TEST_JWT_SECRET } from './helpers/auth-test-app.js';

function createInMemoryDsarStore(): DsarStore & {
  contacts: Map<string, StoredContact>;
  consentRecords: StoredConsentRecord[];
  privacyRequests: StoredPrivacyRequest[];
} {
  const contacts = new Map<string, StoredContact>();
  const consentRecords: StoredConsentRecord[] = [];
  const privacyRequests: StoredPrivacyRequest[] = [];

  return {
    contacts,
    consentRecords,
    privacyRequests,

    async findContactById(workspaceId, contactId) {
      const found = contacts.get(contactId);
      if (!found || found.workspaceId !== workspaceId) return null;
      return { ...found, suppressedChannels: [...found.suppressedChannels], tags: [...found.tags] };
    },

    async findContactByEmail(workspaceId, email) {
      const normalized = email.toLowerCase();
      for (const rec of contacts.values()) {
        if (rec.workspaceId === workspaceId && rec.email === normalized) {
          return { ...rec, suppressedChannels: [...rec.suppressedChannels], tags: [...rec.tags] };
        }
      }
      return null;
    },

    async findContactByPhone(workspaceId, phone) {
      for (const rec of contacts.values()) {
        if (rec.workspaceId === workspaceId && rec.phone === phone) {
          return { ...rec, suppressedChannels: [...rec.suppressedChannels], tags: [...rec.tags] };
        }
      }
      return null;
    },

    async createContact(data) {
      const id = new mongoose.Types.ObjectId().toHexString();
      const now = new Date();
      const stored: StoredContact = {
        ...data,
        id,
        suppressedChannels: [...data.suppressedChannels],
        tags: [...data.tags],
        createdAt: now,
        updatedAt: now,
      };
      contacts.set(id, stored);
      return { ...stored, suppressedChannels: [...stored.suppressedChannels], tags: [...stored.tags] };
    },

    async updateContact(workspaceId, contactId, patch) {
      const existing = contacts.get(contactId);
      if (!existing || existing.workspaceId !== workspaceId) return null;
      const updated: StoredContact = {
        ...existing,
        ...patch,
        suppressedChannels: patch.suppressedChannels
          ? [...patch.suppressedChannels]
          : [...existing.suppressedChannels],
        tags: patch.tags ? [...patch.tags] : [...existing.tags],
        updatedAt: new Date(),
      };
      if (patch.phone === undefined && 'phone' in patch) delete updated.phone;
      if (patch.firstName === undefined && 'firstName' in patch) delete updated.firstName;
      if (patch.lastName === undefined && 'lastName' in patch) delete updated.lastName;
      if (patch.caslConsentType === undefined && 'caslConsentType' in patch) delete updated.caslConsentType;
      if (patch.caslConsentedAt === undefined && 'caslConsentedAt' in patch) delete updated.caslConsentedAt;
      contacts.set(contactId, updated);
      return { ...updated, suppressedChannels: [...updated.suppressedChannels], tags: [...updated.tags] };
    },

    async createConsentRecord(data) {
      const id = new mongoose.Types.ObjectId().toHexString();
      const now = new Date();
      const stored: StoredConsentRecord = {
        ...data,
        id,
        evidence: data.evidence ? { ...data.evidence } : undefined,
        createdAt: now,
        updatedAt: now,
      };
      consentRecords.push(stored);
      return { ...stored, evidence: stored.evidence ? { ...stored.evidence } : undefined };
    },

    async listConsentRecordsByContact(workspaceId, contactId) {
      return consentRecords
        .filter((rec) => rec.workspaceId === workspaceId && rec.contactId === contactId)
        .map((rec) => ({ ...rec, evidence: rec.evidence ? { ...rec.evidence } : undefined }));
    },

    async anonymizeConsentRecordsByContact(workspaceId, contactId, anonymizedEmail) {
      let count = 0;
      for (let i = 0; i < consentRecords.length; i += 1) {
        const rec = consentRecords[i];
        if (rec.workspaceId !== workspaceId || rec.contactId !== contactId) continue;
        consentRecords[i] = {
          ...rec,
          subjectEmail: anonymizedEmail,
          subjectPhone: undefined,
          evidence: rec.evidence
            ? {
                formUrl: rec.evidence.formUrl,
                textSnapshot: rec.evidence.textSnapshot,
              }
            : undefined,
          updatedAt: new Date(),
        };
        count += 1;
      }
      return count;
    },

    async createPrivacyRequest(data) {
      const id = new mongoose.Types.ObjectId().toHexString();
      const now = new Date();
      const stored: StoredPrivacyRequest = {
        ...data,
        id,
        createdAt: now,
        updatedAt: now,
      };
      privacyRequests.push(stored);
      return { ...stored };
    },

    async listPrivacyRequestsByContact(workspaceId, contactId) {
      return privacyRequests
        .filter((rec) => rec.workspaceId === workspaceId && rec.contactId === contactId)
        .map((rec) => ({ ...rec }));
    },

    async anonymizePrivacyRequestsByContact(workspaceId, contactId, anonymizedEmail) {
      let count = 0;
      for (let i = 0; i < privacyRequests.length; i += 1) {
        const rec = privacyRequests[i];
        if (rec.workspaceId !== workspaceId || rec.contactId !== contactId) continue;
        const updated: StoredPrivacyRequest = {
          ...rec,
          subjectEmail: anonymizedEmail,
          requestedBy: 'data_subject',
          updatedAt: new Date(),
        };
        delete updated.subjectPhone;
        privacyRequests[i] = updated;
        count += 1;
      }
      return count;
    },
  };
}

describe('Global + India CompliancePreflight gate', () => {
  const baseWs: WorkspaceComplianceConfig = {
    country: 'IN',
    dltEntityId: '1701123456',
    a2p10dlcApproved: true,
    emailDkimVerified: true,
  };

  it('blocks India promotional SMS after 21:00 IST even if UTC is afternoon', () => {
    // 16:30 UTC === 22:00 IST (outside 09:00-21:00 IST)
    const res = checkRecipientCompliance({
      workspace: baseWs,
      contact: {
        country: 'IN',
        timezone: 'Asia/Kolkata',
        smsOptIn: true,
        emailOptIn: true,
        whatsappOptIn: true,
      },
      channel: 'sms',
      dltTemplateId: '11079988',
      nowUtc: new Date('2027-01-01T16:30:00Z'),
    });
    expect(res.allowed).toBe(false);
    expect(res.code).toBe('QUIET_HOURS_DEFERRED');
    // Next allowed instant is 2027-01-02 09:00 IST === 2027-01-02T03:30:00Z
    expect(res.deferUntilUtc?.toISOString()).toBe('2027-01-02T03:30:00.000Z');
  });

  it('allows India SMS at 09:00 IST inclusive and defers at 21:00 IST exclusive', () => {
    const atStart = checkRecipientCompliance({
      workspace: baseWs,
      contact: { country: 'IN', timezone: 'Asia/Kolkata', smsOptIn: true },
      channel: 'sms',
      dltTemplateId: '11079988',
      nowUtc: new Date('2027-01-01T03:30:00Z'), // 09:00 IST
    });
    expect(atStart.allowed).toBe(true);

    const beforeEnd = checkRecipientCompliance({
      workspace: baseWs,
      contact: { country: 'IN', timezone: 'Asia/Kolkata', smsOptIn: true },
      channel: 'sms',
      dltTemplateId: '11079988',
      nowUtc: new Date('2027-01-01T15:29:00Z'), // 20:59 IST
    });
    expect(beforeEnd.allowed).toBe(true);

    const atEnd = checkRecipientCompliance({
      workspace: baseWs,
      contact: { country: 'IN', timezone: 'Asia/Kolkata', smsOptIn: true },
      channel: 'sms',
      dltTemplateId: '11079988',
      nowUtc: new Date('2027-01-01T15:30:00Z'), // 21:00 IST
    });
    expect(atEnd.allowed).toBe(false);
    expect(atEnd.code).toBe('QUIET_HOURS_DEFERRED');
    expect(atEnd.deferUntilUtc?.toISOString()).toBe('2027-01-02T03:30:00.000Z');

    // Early morning 07:00 IST (01:30 UTC) defers to SAME day 09:00 IST (03:30 UTC)
    const earlyMorning = checkRecipientCompliance({
      workspace: baseWs,
      contact: { country: 'IN', timezone: 'Asia/Kolkata', smsOptIn: true },
      channel: 'sms',
      dltTemplateId: '11079988',
      nowUtc: new Date('2027-01-01T01:30:00Z'),
    });
    expect(earlyMorning.allowed).toBe(false);
    expect(earlyMorning.code).toBe('QUIET_HOURS_DEFERRED');
    expect(earlyMorning.deferUntilUtc?.toISOString()).toBe('2027-01-01T03:30:00.000Z');
  });

  it('fails closed when timezone missing/invalid, CA implied consent >24mo, or IN SMS lacks DLT', () => {
    const missingTz = checkRecipientCompliance({
      workspace: baseWs,
      contact: { country: 'GB', timezone: '', smsOptIn: true, emailOptIn: true, whatsappOptIn: true },
      channel: 'sms',
      nowUtc: new Date('2027-01-01T12:00:00Z'),
    });
    expect(missingTz.allowed).toBe(false);
    expect(missingTz.code).toBe('MISSING_RECIPIENT_TIMEZONE');

    const invalidTz = checkRecipientCompliance({
      workspace: baseWs,
      contact: { country: 'GB', timezone: 'Mars/Olympus', smsOptIn: true },
      channel: 'sms',
      nowUtc: new Date('2027-01-01T12:00:00Z'),
    });
    expect(invalidTz.allowed).toBe(false);
    expect(invalidTz.code).toBe('MISSING_RECIPIENT_TIMEZONE');

    const caslExpired = checkRecipientCompliance({
      workspace: { ...baseWs, country: 'CA' },
      contact: {
        country: 'CA',
        timezone: 'America/Toronto',
        emailOptIn: true,
        caslConsentType: 'implied',
        caslConsentedAt: new Date('2024-01-01T00:00:00Z'),
      },
      channel: 'email',
      nowUtc: new Date('2027-01-01T16:00:00Z'),
    });
    expect(caslExpired.allowed).toBe(false);
    expect(caslExpired.code).toBe('CASL_IMPLIED_EXPIRED');

    const caslValidImplied = checkRecipientCompliance({
      workspace: { ...baseWs, country: 'CA', physicalAddress: '100 King St W, Toronto, ON' },
      contact: {
        country: 'CA',
        timezone: 'America/Toronto',
        emailOptIn: true,
        caslConsentType: 'implied',
        caslConsentedAt: new Date('2025-06-01T00:00:00Z'),
      },
      channel: 'email',
      nowUtc: new Date('2027-01-01T16:00:00Z'),
    });
    expect(caslValidImplied.allowed).toBe(true);

    const caslMissingDate = checkRecipientCompliance({
      workspace: { ...baseWs, country: 'CA' },
      contact: {
        country: 'CA',
        timezone: 'America/Toronto',
        emailOptIn: true,
        caslConsentType: 'implied',
      },
      channel: 'email',
      nowUtc: new Date('2027-01-01T16:00:00Z'),
    });
    expect(caslMissingDate.allowed).toBe(false);
    expect(caslMissingDate.code).toBe('CASL_IMPLIED_EXPIRED');

    const missingDltTemplate = checkRecipientCompliance({
      workspace: baseWs,
      contact: { country: 'IN', timezone: 'Asia/Kolkata', smsOptIn: true },
      channel: 'sms',
      nowUtc: new Date('2027-01-01T08:00:00Z'),
    });
    expect(missingDltTemplate.allowed).toBe(false);
    expect(missingDltTemplate.code).toBe('MISSING_DLT_TEMPLATE_ID');

    const missingDltEntity = checkRecipientCompliance({
      workspace: { ...baseWs, dltEntityId: '' },
      contact: { country: 'IN', timezone: 'Asia/Kolkata', smsOptIn: true },
      channel: 'sms',
      dltTemplateId: '11079988',
      nowUtc: new Date('2027-01-01T08:00:00Z'),
    });
    expect(missingDltEntity.allowed).toBe(false);
    expect(missingDltEntity.code).toBe('MISSING_DLT_ENTITY_ID');
  });

  it('blocks US/CA SMS without A2P 10DLC approval and email without DKIM verification', () => {
    const usNoA2p = checkRecipientCompliance({
      workspace: { country: 'US', a2p10dlcApproved: false, emailDkimVerified: true },
      contact: { country: 'US', timezone: 'America/New_York', smsOptIn: true },
      channel: 'sms',
      nowUtc: new Date('2027-01-01T16:00:00Z'), // 11:00 EST
    });
    expect(usNoA2p.allowed).toBe(false);
    expect(usNoA2p.code).toBe('MISSING_A2P_10DLC');

    const caNoA2p = checkRecipientCompliance({
      workspace: { country: 'CA', a2p10dlcApproved: false, emailDkimVerified: true },
      contact: { country: 'CA', timezone: 'America/Toronto', smsOptIn: true },
      channel: 'sms',
      nowUtc: new Date('2027-01-01T16:00:00Z'), // 11:00 EST
    });
    expect(caNoA2p.allowed).toBe(false);
    expect(caNoA2p.code).toBe('MISSING_A2P_10DLC');

    const usApproved = checkRecipientCompliance({
      workspace: { country: 'US', a2p10dlcApproved: true, emailDkimVerified: true },
      contact: { country: 'US', timezone: 'America/New_York', smsOptIn: true },
      channel: 'sms',
      nowUtc: new Date('2027-01-01T16:00:00Z'),
    });
    expect(usApproved.allowed).toBe(true);

    const noDkim = checkRecipientCompliance({
      workspace: { country: 'GB', a2p10dlcApproved: true, emailDkimVerified: false },
      contact: { country: 'GB', timezone: 'Europe/London', emailOptIn: true },
      channel: 'email',
      nowUtc: new Date('2027-01-01T12:00:00Z'),
    });
    expect(noDkim.allowed).toBe(false);
    expect(noDkim.code).toBe('EMAIL_DKIM_UNVERIFIED');

    const dkimOk = checkRecipientCompliance({
      workspace: { country: 'GB', a2p10dlcApproved: true, emailDkimVerified: true },
      contact: { country: 'GB', timezone: 'Europe/London', emailOptIn: true },
      channel: 'email',
      nowUtc: new Date('2027-01-01T12:00:00Z'),
    });
    expect(dkimOk.allowed).toBe(true);
  });

  it('blocks erased contacts, suppressed channels, missing opt-ins, and empty physicalAddress', () => {
    const erased = checkRecipientCompliance({
      workspace: baseWs,
      contact: {
        country: 'GB',
        timezone: 'Europe/London',
        emailOptIn: true,
        isErased: true,
      },
      channel: 'email',
      nowUtc: new Date('2027-01-01T12:00:00Z'),
    });
    expect(erased.allowed).toBe(false);
    expect(erased.code).toBe('CONTACT_ERASED');

    const suppressed = checkRecipientCompliance({
      workspace: baseWs,
      contact: {
        country: 'GB',
        timezone: 'Europe/London',
        smsOptIn: true,
        emailOptIn: true,
        suppressedChannels: ['sms'],
      },
      channel: 'sms',
      nowUtc: new Date('2027-01-01T12:00:00Z'),
    });
    expect(suppressed.allowed).toBe(false);
    expect(suppressed.code).toBe('CHANNEL_SUPPRESSED');

    const noOptIn = checkRecipientCompliance({
      workspace: baseWs,
      contact: {
        country: 'GB',
        timezone: 'Europe/London',
        whatsappOptIn: false,
      },
      channel: 'whatsapp',
      nowUtc: new Date('2027-01-01T12:00:00Z'),
    });
    expect(noOptIn.allowed).toBe(false);
    expect(noOptIn.code).toBe('MISSING_OPT_IN');

    const emptyAddress = checkRecipientCompliance({
      workspace: { country: 'US', emailDkimVerified: true, physicalAddress: '' },
      contact: { country: 'US', timezone: 'America/New_York', emailOptIn: true },
      channel: 'email',
      nowUtc: new Date('2027-01-01T16:00:00Z'),
    });
    expect(emptyAddress.allowed).toBe(false);
    expect(emptyAddress.code).toBe('MISSING_PHYSICAL_ADDRESS');

    const undefinedUsAddress = checkRecipientCompliance({
      workspace: { country: 'US', emailDkimVerified: true },
      contact: { country: 'US', timezone: 'America/New_York', emailOptIn: true },
      channel: 'email',
      nowUtc: new Date('2027-01-01T16:00:00Z'),
    });
    expect(undefinedUsAddress.allowed).toBe(false);
    expect(undefinedUsAddress.code).toBe('MISSING_PHYSICAL_ADDRESS');

    const undefinedCaAddress = checkRecipientCompliance({
      workspace: { country: 'CA', emailDkimVerified: true },
      contact: { country: 'CA', timezone: 'America/Toronto', emailOptIn: true },
      channel: 'email',
      nowUtc: new Date('2027-01-01T16:00:00Z'),
    });
    expect(undefinedCaAddress.allowed).toBe(false);
    expect(undefinedCaAddress.code).toBe('MISSING_PHYSICAL_ADDRESS');

    const validUsAddress = checkRecipientCompliance({
      workspace: { country: 'US', emailDkimVerified: true, physicalAddress: '123 Main St, NY' },
      contact: { country: 'US', timezone: 'America/New_York', emailOptIn: true },
      channel: 'email',
      nowUtc: new Date('2027-01-01T16:00:00Z'),
    });
    expect(validUsAddress.allowed).toBe(true);
  });

  it('computes exact next allowed UTC across US spring-forward and GB fall-back DST transitions', () => {
    // US spring-forward: 2027-03-14 America/New_York EST(-05:00) -> EDT(-04:00) at 02:00 local
    // 2027-03-14T03:00:00Z === 2027-03-13 22:00 EST -> next allowed 2027-03-14 08:00 EDT === 2027-03-14T12:00:00Z
    const usSpring = checkRecipientCompliance({
      workspace: { country: 'US', a2p10dlcApproved: true, emailDkimVerified: true },
      contact: { country: 'US', timezone: 'America/New_York', smsOptIn: true },
      channel: 'sms',
      nowUtc: new Date('2027-03-14T03:00:00Z'),
    });
    expect(usSpring.allowed).toBe(false);
    expect(usSpring.code).toBe('QUIET_HOURS_DEFERRED');
    expect(usSpring.deferUntilUtc?.toISOString()).toBe('2027-03-14T12:00:00.000Z');

    // GB fall-back: 2027-10-31 Europe/London BST(+01:00) -> GMT(+00:00) at 02:00 local
    // 2027-10-30T21:00:00Z === 2027-10-30 22:00 BST -> next allowed 2027-10-31 08:00 GMT === 2027-10-31T08:00:00Z
    const gbFall = checkRecipientCompliance({
      workspace: { country: 'GB', a2p10dlcApproved: true, emailDkimVerified: true },
      contact: { country: 'GB', timezone: 'Europe/London', smsOptIn: true },
      channel: 'sms',
      nowUtc: new Date('2027-10-30T21:00:00Z'),
    });
    expect(gbFall.allowed).toBe(false);
    expect(gbFall.code).toBe('QUIET_HOURS_DEFERRED');
    expect(gbFall.deferUntilUtc?.toISOString()).toBe('2027-10-31T08:00:00.000Z');
  });

  it('enforces quiet hours across all 7 target markets', () => {
    const cases: Array<{
      country: TargetCountry;
      timezone: string;
      allowedUtc: string;
      blockedUtc: string;
      expectedDeferUtc: string;
    }> = [
      {
        country: 'GB',
        timezone: 'Europe/London',
        allowedUtc: '2027-01-10T08:00:00Z', // 08:00 GMT
        blockedUtc: '2027-01-10T20:00:00Z', // 20:00 GMT
        expectedDeferUtc: '2027-01-11T08:00:00.000Z',
      },
      {
        country: 'US',
        timezone: 'America/Los_Angeles',
        allowedUtc: '2027-01-10T16:00:00Z', // 08:00 PST
        blockedUtc: '2027-01-11T05:00:00Z', // 21:00 PST
        expectedDeferUtc: '2027-01-11T16:00:00.000Z',
      },
      {
        country: 'AU',
        timezone: 'Australia/Sydney',
        allowedUtc: '2027-01-09T22:00:00Z', // 09:00 AEDT Jan 10
        blockedUtc: '2027-01-10T09:00:00Z', // 20:00 AEDT Jan 10
        expectedDeferUtc: '2027-01-10T22:00:00.000Z',
      },
      {
        country: 'CA',
        timezone: 'America/Toronto',
        allowedUtc: '2027-01-10T13:00:00Z', // 08:00 EST
        blockedUtc: '2027-01-11T02:00:00Z', // 21:00 EST
        expectedDeferUtc: '2027-01-11T13:00:00.000Z',
      },
      {
        country: 'EU',
        timezone: 'Europe/Berlin',
        allowedUtc: '2027-01-10T07:00:00Z', // 08:00 CET
        blockedUtc: '2027-01-10T19:00:00Z', // 20:00 CET
        expectedDeferUtc: '2027-01-11T07:00:00.000Z',
      },
      {
        country: 'NZ',
        timezone: 'Pacific/Auckland',
        allowedUtc: '2027-01-09T20:00:00Z', // 09:00 NZDT Jan 10
        blockedUtc: '2027-01-10T07:00:00Z', // 20:00 NZDT Jan 10
        expectedDeferUtc: '2027-01-10T20:00:00.000Z',
      },
      {
        country: 'IN',
        timezone: 'Asia/Kolkata',
        allowedUtc: '2027-01-10T03:30:00Z', // 09:00 IST
        blockedUtc: '2027-01-10T15:30:00Z', // 21:00 IST
        expectedDeferUtc: '2027-01-11T03:30:00.000Z',
      },
    ];

    for (const c of cases) {
      const allowed = checkRecipientCompliance({
        workspace: {
          country: c.country,
          dltEntityId: '1701123456',
          a2p10dlcApproved: true,
          emailDkimVerified: true,
          physicalAddress: '123 Main St, Suite 100',
        },
        contact: { country: c.country, timezone: c.timezone, emailOptIn: true },
        channel: 'email',
        nowUtc: new Date(c.allowedUtc),
      });
      expect(allowed.allowed, `${c.country} should allow ${c.allowedUtc}`).toBe(true);

      const blocked = checkRecipientCompliance({
        workspace: {
          country: c.country,
          dltEntityId: '1701123456',
          a2p10dlcApproved: true,
          emailDkimVerified: true,
          physicalAddress: '123 Main St, Suite 100',
        },
        contact: { country: c.country, timezone: c.timezone, emailOptIn: true },
        channel: 'email',
        nowUtc: new Date(c.blockedUtc),
      });
      expect(blocked.allowed, `${c.country} should block ${c.blockedUtc}`).toBe(false);
      expect(blocked.code).toBe('QUIET_HOURS_DEFERRED');
      expect(blocked.deferUntilUtc?.toISOString()).toBe(c.expectedDeferUtc);
    }
  });

  it('attaches tenantPlugin to ContactModel and validates fields', async () => {
    await expect(ContactModel.find({})).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(ContactModel.aggregate([{ $group: { _id: '$country' } }])).rejects.toBeInstanceOf(
      MissingTenantScopeError
    );

    const wsId = new mongoose.Types.ObjectId();
    const valid = new ContactModel({
      workspaceId: wsId,
      email: 'alice@example.com',
      country: 'GB',
      timezone: 'Europe/London',
      emailOptIn: true,
    });
    await expect(valid.validate()).resolves.toBeUndefined();

    const invalidCountry = new ContactModel({
      workspaceId: wsId,
      email: 'bob@example.com',
      country: 'ZZ',
    });
    await expect(invalidCountry.validate()).rejects.toBeDefined();
  });
});

describe('Compliance HTTP routes: import, consent, DSAR export & erasure', () => {
  const appsToClose: Array<{ close: () => Promise<void> }> = [];

  afterEach(async () => {
    while (appsToClose.length > 0) {
      await appsToClose.pop()?.close();
    }
  });

  async function buildComplianceTestApp() {
    const authStore = createInMemoryAuthStore();
    const dsarStore = createInMemoryDsarStore();

    const orgAId = new mongoose.Types.ObjectId().toHexString();
    const orgBId = new mongoose.Types.ObjectId().toHexString();
    const wsAId = new mongoose.Types.ObjectId().toHexString();
    const wsBId = new mongoose.Types.ObjectId().toHexString();
    const adminAId = new mongoose.Types.ObjectId().toHexString();
    const creatorAId = new mongoose.Types.ObjectId().toHexString();
    const analystAId = new mongoose.Types.ObjectId().toHexString();
    const ownerBId = new mongoose.Types.ObjectId().toHexString();

    const gb = getRegulationProfile('GB');
    const us = getRegulationProfile('US');

    authStore.seedOrganization({
      id: orgAId,
      name: 'Alpha Corp',
      slug: 'alpha-corp',
      dataRegion: gb.dataRegion,
      billingCountry: 'GB',
      primaryCurrency: gb.currency,
      creditBalance: 0,
      status: 'active',
      ownerUserId: adminAId,
    });
    authStore.seedWorkspace({
      id: wsAId,
      organizationId: orgAId,
      name: 'Alpha UK',
      slug: 'alpha-uk',
      country: 'GB',
      currency: gb.currency,
      timezone: gb.defaultTimezone,
      locale: gb.defaultLocale,
      dataRegion: gb.dataRegion,
      status: 'active',
    });
    authStore.seedMembership({
      organizationId: orgAId,
      workspaceId: wsAId,
      userId: adminAId,
      role: 'WORKSPACE_ADMIN',
      status: 'active',
    });
    authStore.seedMembership({
      organizationId: orgAId,
      workspaceId: wsAId,
      userId: creatorAId,
      role: 'CREATOR',
      status: 'active',
    });
    authStore.seedMembership({
      organizationId: orgAId,
      workspaceId: wsAId,
      userId: analystAId,
      role: 'ANALYST_READONLY',
      status: 'active',
    });

    authStore.seedOrganization({
      id: orgBId,
      name: 'Beta Corp',
      slug: 'beta-corp',
      dataRegion: us.dataRegion,
      billingCountry: 'US',
      primaryCurrency: us.currency,
      creditBalance: 0,
      status: 'active',
      ownerUserId: ownerBId,
    });
    authStore.seedWorkspace({
      id: wsBId,
      organizationId: orgBId,
      name: 'Beta US',
      slug: 'beta-us',
      country: 'US',
      currency: us.currency,
      timezone: us.defaultTimezone,
      locale: us.defaultLocale,
      dataRegion: us.dataRegion,
      status: 'active',
    });
    authStore.seedMembership({
      organizationId: orgBId,
      workspaceId: wsBId,
      userId: ownerBId,
      role: 'ORG_OWNER',
      status: 'active',
    });

    const app = Fastify({ logger: false });
    await app.register(cookie);
    configureAuthGuard(app, {
      jwtSecret: TEST_JWT_SECRET,
      resolveMembership: (input) => authStore.resolveMembership(input),
    });

    const dsarService = new DsarService({
      store: dsarStore,
      getWorkspaceCountry: async (workspaceId) => authStore.workspaces.get(workspaceId)?.country ?? null,
    });

    registerComplianceRoutes(app, { dsarService });
    await app.ready();
    appsToClose.push(app);

    const adminAToken = await signAccessToken(
      { userId: adminAId, organizationId: orgAId, defaultWorkspaceId: wsAId },
      TEST_JWT_SECRET
    );
    const creatorAToken = await signAccessToken(
      { userId: creatorAId, organizationId: orgAId, defaultWorkspaceId: wsAId },
      TEST_JWT_SECRET
    );
    const analystAToken = await signAccessToken(
      { userId: analystAId, organizationId: orgAId, defaultWorkspaceId: wsAId },
      TEST_JWT_SECRET
    );
    const ownerBToken = await signAccessToken(
      { userId: ownerBId, organizationId: orgBId, defaultWorkspaceId: wsBId },
      TEST_JWT_SECRET
    );

    return { app, dsarStore, wsAId, wsBId, adminAToken, creatorAToken, analystAToken, ownerBToken };
  }

  it('enforces auth, RBAC, and tenant isolation across compliance routes', async () => {
    const { app, wsAId, wsBId, adminAToken, creatorAToken, analystAToken, ownerBToken } =
      await buildComplianceTestApp();

    // Unauthenticated -> 401
    expect(
      (await app.inject({ method: 'POST', url: '/api/v1/contacts/import', payload: { contacts: [] } }))
        .statusCode
    ).toBe(401);

    // CREATOR and ANALYST_READONLY lack compliance:manage -> 403
    for (const token of [creatorAToken, analystAToken]) {
      for (const req of [
        { method: 'POST' as const, url: '/api/v1/contacts/import', payload: { contacts: [{ email: 'a@b.com' }] } },
        {
          method: 'POST' as const,
          url: `/api/v1/contacts/${new mongoose.Types.ObjectId().toHexString()}/consent`,
          payload: { channel: 'email', consentType: 'express', granted: true, purpose: 'mkt', source: 'web' },
        },
        { method: 'POST' as const, url: '/api/v1/compliance/dsar/export', payload: { email: 'a@b.com' } },
        { method: 'POST' as const, url: '/api/v1/compliance/dsar/erase', payload: { email: 'a@b.com' } },
      ]) {
        const res = await app.inject({
          ...req,
          headers: { authorization: `Bearer ${token}`, 'x-workspace-id': wsAId },
        });
        expect(res.statusCode).toBe(403);
      }
    }

    // Admin imports a contact in workspace A
    const importRes = await app.inject({
      method: 'POST',
      url: '/api/v1/contacts/import',
      headers: { authorization: `Bearer ${adminAToken}`, 'x-workspace-id': wsAId },
      payload: {
        contacts: [{ email: 'tenant-a@example.com', firstName: 'Alice', country: 'GB', timezone: 'Europe/London' }],
      },
    });
    expect(importRes.statusCode).toBe(200);
    const contactId = importRes.json().contacts[0].id as string;

    // Cross-tenant header spoofing -> 403
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/compliance/dsar/export',
          headers: { authorization: `Bearer ${ownerBToken}`, 'x-workspace-id': wsAId },
          payload: { contactId },
        })
      ).statusCode
    ).toBe(403);

    // Workspace B cannot consent/export/erase Workspace A's contact -> 404
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/contacts/${contactId}/consent`,
          headers: { authorization: `Bearer ${ownerBToken}`, 'x-workspace-id': wsBId },
          payload: { channel: 'email', consentType: 'express', granted: true, purpose: 'mkt', source: 'web' },
        })
      ).statusCode
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/compliance/dsar/export',
          headers: { authorization: `Bearer ${ownerBToken}`, 'x-workspace-id': wsBId },
          payload: { contactId },
        })
      ).statusCode
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/compliance/dsar/erase',
          headers: { authorization: `Bearer ${ownerBToken}`, 'x-workspace-id': wsBId },
          payload: { contactId },
        })
      ).statusCode
    ).toBe(404);
  });

  it('imports contacts, merges suppression lists, records/withdraws consent, exports DSAR, and anonymizes on erasure', async () => {
    const { app, dsarStore, wsAId, adminAToken } = await buildComplianceTestApp();

    // 1. Import contacts (CA contact with implied consent + suppressed SMS)
    const importRes = await app.inject({
      method: 'POST',
      url: '/api/v1/contacts/import',
      headers: { authorization: `Bearer ${adminAToken}`, 'x-workspace-id': wsAId },
      payload: {
        contacts: [
          {
            email: 'priya@example.ca',
            phone: '+14165550199',
            firstName: 'Priya',
            lastName: 'Nair',
            country: 'CA',
            timezone: 'America/Toronto',
            emailOptIn: true,
            suppressedChannels: ['sms'],
            tags: ['vip'],
          },
        ],
      },
    });
    expect(importRes.statusCode).toBe(200);
    expect(importRes.json().imported).toBe(1);
    const contactId = importRes.json().contacts[0].id as string;

    // Re-import attempting to clear suppression or re-enable suppressed opt-in preserves suppression
    const reimportRes = await app.inject({
      method: 'POST',
      url: '/api/v1/contacts/import',
      headers: { authorization: `Bearer ${adminAToken}`, 'x-workspace-id': wsAId },
      payload: {
        contacts: [
          {
            email: 'priya@example.ca',
            country: 'CA',
            timezone: 'America/Toronto',
            smsOptIn: true,
            suppressedChannels: ['rcs'],
          },
        ],
      },
    });
    expect(reimportRes.statusCode).toBe(200);
    expect(reimportRes.json().updated).toBe(1);
    expect(reimportRes.json().contacts[0].suppressedChannels.sort()).toEqual(['rcs', 'sms']);
    expect(reimportRes.json().contacts[0].smsOptIn).toBe(false);

    // 2. Reject contradictory consent payload (withdrawn + granted: true)
    const badConsent = await app.inject({
      method: 'POST',
      url: `/api/v1/contacts/${contactId}/consent`,
      headers: { authorization: `Bearer ${adminAToken}`, 'x-workspace-id': wsAId },
      payload: {
        channel: 'email',
        consentType: 'withdrawn',
        granted: true,
        purpose: 'marketing',
        source: 'preference_center',
      },
    });
    expect(badConsent.statusCode).toBe(400);

    // 3. Grant CASL implied email consent with evidence (auto-sets 24-month expiry)
    const grantRes = await app.inject({
      method: 'POST',
      url: `/api/v1/contacts/${contactId}/consent`,
      headers: { authorization: `Bearer ${adminAToken}`, 'x-workspace-id': wsAId },
      payload: {
        channel: 'email',
        consentType: 'implied',
        granted: true,
        purpose: 'product_updates',
        source: 'checkout_form',
        grantedAt: '2026-01-15T10:00:00.000Z',
        evidence: {
          ipAddress: '203.0.113.10',
          userAgent: 'TestBrowser/1.0',
          formUrl: 'https://example.ca/checkout',
          textSnapshot: 'Keep me updated',
        },
      },
    });
    expect(grantRes.statusCode).toBe(201);
    const grantBody = grantRes.json();
    expect(grantBody.contact.caslConsentType).toBe('implied');
    expect(grantBody.consentRecord.consentModel).toBe('CASL');
    expect(grantBody.consentRecord.expiresAt).toBe('2028-01-15T10:00:00.000Z');

    // 4. Withdraw marketing_all -> suppresses all direct channels and turns off opt-ins
    const withdrawRes = await app.inject({
      method: 'POST',
      url: `/api/v1/contacts/${contactId}/consent`,
      headers: { authorization: `Bearer ${adminAToken}`, 'x-workspace-id': wsAId },
      payload: {
        channel: 'marketing_all',
        consentType: 'withdrawn',
        granted: false,
        purpose: 'global_opt_out',
        source: 'unsubscribe_link',
      },
    });
    expect(withdrawRes.statusCode).toBe(201);
    expect(withdrawRes.json().contact.emailOptIn).toBe(false);
    expect(withdrawRes.json().contact.suppressedChannels.sort()).toEqual([...DIRECT_CHANNELS].sort());
    expect(withdrawRes.json().consentRecord.withdrawnAt).toBeDefined();

    // 5. DSAR Export returns contact, consent history, and creates immutable completed PrivacyRequest
    const exportRes = await app.inject({
      method: 'POST',
      url: '/api/v1/compliance/dsar/export',
      headers: { authorization: `Bearer ${adminAToken}`, 'x-workspace-id': wsAId },
      payload: { contactId, requestedBy: 'priya@example.ca', notes: 'Customer data access request' },
    });
    expect(exportRes.statusCode).toBe(200);
    const exportBody = exportRes.json();
    expect(exportBody.request.requestType).toBe('export');
    expect(exportBody.request.status).toBe('completed');
    expect(exportBody.request.consentModel).toBe('CASL');
    expect(exportBody.exportBundle.consentRecords).toHaveLength(2);
    const priorExportRequestId = exportBody.request.id as string;

    // 6. DSAR Erase anonymizes contact + consent PII while keeping PrivacyRequest immutable
    const eraseRes = await app.inject({
      method: 'POST',
      url: '/api/v1/compliance/dsar/erase',
      headers: { authorization: `Bearer ${adminAToken}`, 'x-workspace-id': wsAId },
      payload: { contactId, requestedBy: 'data-subject', notes: 'Erasure request' },
    });
    expect(eraseRes.statusCode).toBe(200);
    const eraseBody = eraseRes.json();
    const anonymizedEmail = `erased-${contactId}@redacted.invalid`;
    expect(eraseBody.contact.isErased).toBe(true);
    expect(eraseBody.contact.email).toBe(anonymizedEmail);
    expect(eraseBody.contact.phone).toBeUndefined();
    expect(eraseBody.contact.firstName).toBeUndefined();
    expect(eraseBody.contact.lastName).toBeUndefined();
    expect(eraseBody.contact.tags).toEqual([]);
    expect(eraseBody.contact.suppressedChannels.sort()).toEqual([...DIRECT_CHANNELS].sort());
    expect(eraseBody.request.requestType).toBe('anonymize');
    expect(eraseBody.request.status).toBe('completed');
    expect(eraseBody.request.subjectEmail).toBe(anonymizedEmail);

    // Consent record PII stripped (email redacted, phone/IP/userAgent cleared)
    const storedConsents = await dsarStore.listConsentRecordsByContact(wsAId, contactId);
    expect(storedConsents).toHaveLength(2);
    for (const c of storedConsents) {
      expect(c.subjectEmail).toBe(anonymizedEmail);
      expect(c.subjectPhone).toBeUndefined();
      expect(c.evidence?.ipAddress).toBeUndefined();
      expect(c.evidence?.userAgent).toBeUndefined();
    }

    // Prior PrivacyRequest remains intact and immutable alongside new anonymize audit entry
    const storedRequests = await dsarStore.listPrivacyRequestsByContact(wsAId, contactId);
    expect(storedRequests).toHaveLength(2);
    expect(storedRequests.find((r) => r.id === priorExportRequestId)?.requestType).toBe('export');
    expect(storedRequests.some((r) => r.requestType === 'anonymize' && r.status === 'completed')).toBe(true);

    // Preflight blocks erased contact
    const postEraseCheck = checkRecipientCompliance({
      workspace: { country: 'CA', a2p10dlcApproved: true, emailDkimVerified: true },
      contact: {
        country: eraseBody.contact.country,
        timezone: eraseBody.contact.timezone,
        emailOptIn: true,
        isErased: eraseBody.contact.isErased,
      },
      channel: 'email',
      nowUtc: new Date('2027-01-01T16:00:00Z'),
    });
    expect(postEraseCheck.allowed).toBe(false);
    expect(postEraseCheck.code).toBe('CONTACT_ERASED');

    // Granting consent on erased contact -> 409 Conflict
    const reconsentRes = await app.inject({
      method: 'POST',
      url: `/api/v1/contacts/${contactId}/consent`,
      headers: { authorization: `Bearer ${adminAToken}`, 'x-workspace-id': wsAId },
      payload: {
        channel: 'email',
        consentType: 'express',
        granted: true,
        purpose: 'marketing',
        source: 'web',
      },
    });
    expect(reconsentRes.statusCode).toBe(409);

    // Re-importing erased contact skips it without resurrecting PII
    const reimportErased = await app.inject({
      method: 'POST',
      url: '/api/v1/contacts/import',
      headers: { authorization: `Bearer ${adminAToken}`, 'x-workspace-id': wsAId },
      payload: {
        contacts: [{ email: anonymizedEmail, firstName: 'Resurrected', country: 'CA', timezone: 'America/Toronto' }],
      },
    });
    expect(reimportErased.statusCode).toBe(200);
    expect(reimportErased.json().skipped).toBe(1);
    expect(reimportErased.json().updated).toBe(0);

    // Verify helper returns 45-day SLA for CCPA exports
    const usImport = await app.inject({
      method: 'POST',
      url: '/api/v1/contacts/import',
      headers: { authorization: `Bearer ${adminAToken}`, 'x-workspace-id': wsAId },
      payload: {
        contacts: [{ email: 'cali@example.com', country: 'US', timezone: 'America/Los_Angeles' }],
      },
    });
    const usContactId = usImport.json().contacts[0].id as string;
    const usExport = await app.inject({
      method: 'POST',
      url: '/api/v1/compliance/dsar/export',
      headers: { authorization: `Bearer ${adminAToken}`, 'x-workspace-id': wsAId },
      payload: { contactId: usContactId },
    });
    const requestedAtMs = new Date(usExport.json().request.requestedAt).getTime();
    const dueAtMs = new Date(usExport.json().request.dueAt).getTime();
    expect(Math.round((dueAtMs - requestedAtMs) / 86_400_000)).toBe(45);
  });

  it('merges phone-only suppressed contact on later email+phone import without bypassing SMS suppression', async () => {
    const { app, dsarStore, wsAId, adminAToken } = await buildComplianceTestApp();

    // 1. Phone-only contact with SMS suppression
    const phoneImport = await app.inject({
      method: 'POST',
      url: '/api/v1/contacts/import',
      headers: { authorization: `Bearer ${adminAToken}`, 'x-workspace-id': wsAId },
      payload: {
        contacts: [
          {
            phone: '+14165550199',
            country: 'CA',
            timezone: 'America/Toronto',
            suppressedChannels: ['sms'],
          },
        ],
      },
    });
    expect(phoneImport.statusCode).toBe(200);
    expect(phoneImport.json().imported).toBe(1);
    const phoneContactId = phoneImport.json().contacts[0].id as string;

    // 2. Later import with email + same phone + smsOptIn: true merges onto existing phone-only record
    const mergeImport = await app.inject({
      method: 'POST',
      url: '/api/v1/contacts/import',
      headers: { authorization: `Bearer ${adminAToken}`, 'x-workspace-id': wsAId },
      payload: {
        contacts: [
          {
            email: 'User@Example.com',
            phone: '+14165550199',
            smsOptIn: true,
            emailOptIn: true,
          },
        ],
      },
    });
    expect(mergeImport.statusCode).toBe(200);
    expect(mergeImport.json().imported).toBe(0);
    expect(mergeImport.json().updated).toBe(1);
    expect(dsarStore.contacts.size).toBe(1);
    const merged = mergeImport.json().contacts[0];
    expect(merged.id).toBe(phoneContactId);
    expect(merged.email).toBe('user@example.com');
    expect(merged.smsOptIn).toBe(false);
    expect(merged.emailOptIn).toBe(true);
    expect(merged.suppressedChannels).toEqual(['sms']);

    // 3. Import with different email + same suppressed phone skips safely without duplicating or overwriting
    const conflictingPhoneImport = await app.inject({
      method: 'POST',
      url: '/api/v1/contacts/import',
      headers: { authorization: `Bearer ${adminAToken}`, 'x-workspace-id': wsAId },
      payload: {
        contacts: [
          {
            email: 'other@example.com',
            phone: '+14165550199',
            smsOptIn: true,
          },
        ],
      },
    });
    expect(conflictingPhoneImport.statusCode).toBe(200);
    expect(conflictingPhoneImport.json().imported).toBe(0);
    expect(conflictingPhoneImport.json().updated).toBe(0);
    expect(conflictingPhoneImport.json().skipped).toBe(1);
    expect(dsarStore.contacts.size).toBe(1);
    const untouched = await dsarStore.findContactById(wsAId, phoneContactId);
    expect(untouched?.email).toBe('user@example.com');
    expect(untouched?.smsOptIn).toBe(false);
    expect(untouched?.suppressedChannels).toEqual(['sms']);

    // 4. Separate email-only contact trying to claim an already-existing suppressed phone is skipped consistently
    await app.inject({
      method: 'POST',
      url: '/api/v1/contacts/import',
      headers: { authorization: `Bearer ${adminAToken}`, 'x-workspace-id': wsAId },
      payload: {
        contacts: [{ email: 'second@example.com', country: 'CA', timezone: 'America/Toronto' }],
      },
    });
    expect(dsarStore.contacts.size).toBe(2);

    const conflictingEmailAndPhoneImport = await app.inject({
      method: 'POST',
      url: '/api/v1/contacts/import',
      headers: { authorization: `Bearer ${adminAToken}`, 'x-workspace-id': wsAId },
      payload: {
        contacts: [
          {
            email: 'second@example.com',
            phone: '+14165550199',
            smsOptIn: true,
          },
        ],
      },
    });
    expect(conflictingEmailAndPhoneImport.statusCode).toBe(200);
    expect(conflictingEmailAndPhoneImport.json().imported).toBe(0);
    expect(conflictingEmailAndPhoneImport.json().updated).toBe(0);
    expect(conflictingEmailAndPhoneImport.json().skipped).toBe(1);
    const secondContact = await dsarStore.findContactByEmail(wsAId, 'second@example.com');
    expect(secondContact?.phone).toBeUndefined();
    expect(secondContact?.smsOptIn).toBe(false);
  });

  it('redacts raw email/phone PII from both prior and new PrivacyRequest rows on DSAR erasure', async () => {
    const { app, dsarStore, wsAId, adminAToken } = await buildComplianceTestApp();

    const importRes = await app.inject({
      method: 'POST',
      url: '/api/v1/contacts/import',
      headers: { authorization: `Bearer ${adminAToken}`, 'x-workspace-id': wsAId },
      payload: {
        contacts: [
          {
            email: 'priya@example.ca',
            phone: '+14165550199',
            firstName: 'Priya',
            country: 'CA',
            timezone: 'America/Toronto',
            emailOptIn: true,
          },
        ],
      },
    });
    const contactId = importRes.json().contacts[0].id as string;

    const exportRes = await app.inject({
      method: 'POST',
      url: '/api/v1/compliance/dsar/export',
      headers: { authorization: `Bearer ${adminAToken}`, 'x-workspace-id': wsAId },
      payload: { email: 'priya@example.ca', requestedBy: 'priya@example.ca' },
    });
    expect(exportRes.statusCode).toBe(200);
    const priorExportReq = exportRes.json().request;
    expect(priorExportReq.processedByUserId).toBeDefined();

    const eraseRes = await app.inject({
      method: 'POST',
      url: '/api/v1/compliance/dsar/erase',
      headers: { authorization: `Bearer ${adminAToken}`, 'x-workspace-id': wsAId },
      payload: { email: 'priya@example.ca', requestedBy: 'priya@example.ca' },
    });
    expect(eraseRes.statusCode).toBe(200);

    const anonymizedEmail = `erased-${contactId}@redacted.invalid`;
    const requests = await dsarStore.listPrivacyRequestsByContact(wsAId, contactId);
    expect(requests).toHaveLength(2);

    const exportRow = requests.find((r) => r.requestType === 'export');
    const eraseRow = requests.find((r) => r.requestType === 'anonymize');
    expect(exportRow).toBeDefined();
    expect(eraseRow).toBeDefined();

    for (const row of requests) {
      expect(row.subjectEmail).toBe(anonymizedEmail);
      expect(row.subjectPhone).toBeUndefined();
      expect(row.requestedBy).toBe('data_subject');
      expect(JSON.stringify(row)).not.toContain('priya@example.ca');
      expect(JSON.stringify(row)).not.toContain('+14165550199');
    }

    expect(exportRow?.status).toBe('completed');
    expect(exportRow?.consentModel).toBe('CASL');
    expect(exportRow?.requestedAt).toEqual(new Date(priorExportReq.requestedAt));
    expect(exportRow?.dueAt).toEqual(new Date(priorExportReq.dueAt));
    expect(exportRow?.completedAt).toEqual(new Date(priorExportReq.completedAt));
    expect(exportRow?.processedByUserId).toBe(priorExportReq.processedByUserId);

    expect(eraseRow?.status).toBe('completed');
    expect(eraseRow?.consentModel).toBe('CASL');
    expect(eraseRow?.processedByUserId).toBe(priorExportReq.processedByUserId);
  });
});
