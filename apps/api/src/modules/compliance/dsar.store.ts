import type { ConsentModel, DirectChannel, TargetCountry } from '@intellivia/shared';
import {
  ContactModel,
  type CaslConsentType,
  type ContactDoc,
} from '../../models/contact.model.js';
import {
  ConsentRecordModel,
  type ConsentChannel,
  type ConsentRecordDoc,
  type ConsentType,
} from '../../models/consent-record.model.js';
import {
  PrivacyRequestModel,
  type PrivacyRequestDoc,
  type PrivacyRequestStatus,
  type PrivacyRequestType,
} from '../../models/privacy-request.model.js';
import { isValidObjectIdValue } from '../../plugins/tenant-plugin.js';

export interface StoredContact {
  id: string;
  workspaceId: string;
  email?: string;
  phone?: string;
  firstName?: string;
  lastName?: string;
  country: TargetCountry;
  timezone?: string;
  smsOptIn: boolean;
  emailOptIn: boolean;
  whatsappOptIn: boolean;
  rcsOptIn: boolean;
  webPushOptIn: boolean;
  suppressedChannels: DirectChannel[];
  caslConsentType?: CaslConsentType;
  caslConsentedAt?: Date;
  consentModel?: ConsentModel;
  tags: string[];
  source?: string;
  isErased: boolean;
  erasedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface StoredConsentRecord {
  id: string;
  workspaceId: string;
  contactId?: string;
  subjectEmail?: string;
  subjectPhone?: string;
  channel: ConsentChannel;
  consentType: ConsentType;
  consentModel: ConsentModel;
  purpose: string;
  source: string;
  granted: boolean;
  grantedAt: Date;
  expiresAt?: Date;
  withdrawnAt?: Date;
  evidence?: {
    ipAddress?: string;
    userAgent?: string;
    formUrl?: string;
    textSnapshot?: string;
  };
  recordedByUserId?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface StoredPrivacyRequest {
  id: string;
  workspaceId: string;
  contactId?: string;
  subjectEmail?: string;
  subjectPhone?: string;
  requestType: PrivacyRequestType;
  status: PrivacyRequestStatus;
  consentModel: ConsentModel;
  requestedAt: Date;
  dueAt: Date;
  completedAt?: Date;
  requestedBy: string;
  processedByUserId?: string;
  notes?: string;
  exportArtifactKey?: string;
  createdAt: Date;
  updatedAt: Date;
}

export type CreateContactData = Omit<StoredContact, 'id' | 'createdAt' | 'updatedAt'>;
export type UpdateContactPatch = Partial<Omit<StoredContact, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'>>;
export type CreateConsentRecordData = Omit<StoredConsentRecord, 'id' | 'createdAt' | 'updatedAt'>;
export type CreatePrivacyRequestData = Omit<StoredPrivacyRequest, 'id' | 'createdAt' | 'updatedAt'>;

/**
 * Persistence contract for contacts, consent records, and append-only DSAR audit requests.
 * Note: PrivacyRequest has no general update/delete methods to enforce immutable audit history,
 * exposing only targeted PII redaction during DSAR erasure.
 */
export interface DsarStore {
  findContactById(workspaceId: string, contactId: string): Promise<StoredContact | null>;
  findContactByEmail(workspaceId: string, email: string): Promise<StoredContact | null>;
  findContactByPhone(workspaceId: string, phone: string): Promise<StoredContact | null>;
  createContact(data: CreateContactData): Promise<StoredContact>;
  updateContact(
    workspaceId: string,
    contactId: string,
    patch: UpdateContactPatch
  ): Promise<StoredContact | null>;
  createConsentRecord(data: CreateConsentRecordData): Promise<StoredConsentRecord>;
  listConsentRecordsByContact(workspaceId: string, contactId: string): Promise<StoredConsentRecord[]>;
  anonymizeConsentRecordsByContact(
    workspaceId: string,
    contactId: string,
    anonymizedEmail: string
  ): Promise<number>;
  createPrivacyRequest(data: CreatePrivacyRequestData): Promise<StoredPrivacyRequest>;
  listPrivacyRequestsByContact(
    workspaceId: string,
    contactId: string
  ): Promise<StoredPrivacyRequest[]>;
  anonymizePrivacyRequestsByContact(
    workspaceId: string,
    contactId: string,
    anonymizedEmail: string
  ): Promise<number>;
}

type WithId<T> = T & { _id: { toHexString(): string } };

function mapContact(doc: WithId<ContactDoc>): StoredContact {
  return {
    id: doc._id.toHexString(),
    workspaceId: doc.workspaceId.toHexString(),
    email: doc.email,
    phone: doc.phone,
    firstName: doc.firstName,
    lastName: doc.lastName,
    country: doc.country,
    timezone: doc.timezone,
    smsOptIn: doc.smsOptIn,
    emailOptIn: doc.emailOptIn,
    whatsappOptIn: doc.whatsappOptIn,
    rcsOptIn: doc.rcsOptIn,
    webPushOptIn: doc.webPushOptIn,
    suppressedChannels: [...(doc.suppressedChannels ?? [])],
    caslConsentType: doc.caslConsentType,
    caslConsentedAt: doc.caslConsentedAt,
    consentModel: doc.consentModel,
    tags: [...(doc.tags ?? [])],
    source: doc.source,
    isErased: doc.isErased,
    erasedAt: doc.erasedAt,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function mapConsentRecord(doc: WithId<ConsentRecordDoc>): StoredConsentRecord {
  return {
    id: doc._id.toHexString(),
    workspaceId: doc.workspaceId.toHexString(),
    contactId: doc.contactId?.toHexString(),
    subjectEmail: doc.subjectEmail,
    subjectPhone: doc.subjectPhone,
    channel: doc.channel,
    consentType: doc.consentType,
    consentModel: doc.consentModel,
    purpose: doc.purpose,
    source: doc.source,
    granted: doc.granted,
    grantedAt: doc.grantedAt,
    expiresAt: doc.expiresAt,
    withdrawnAt: doc.withdrawnAt,
    evidence: doc.evidence ? { ...doc.evidence } : undefined,
    recordedByUserId: doc.recordedByUserId?.toHexString(),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function mapPrivacyRequest(doc: WithId<PrivacyRequestDoc>): StoredPrivacyRequest {
  return {
    id: doc._id.toHexString(),
    workspaceId: doc.workspaceId.toHexString(),
    contactId: doc.contactId?.toHexString(),
    subjectEmail: doc.subjectEmail,
    subjectPhone: doc.subjectPhone,
    requestType: doc.requestType,
    status: doc.status,
    consentModel: doc.consentModel,
    requestedAt: doc.requestedAt,
    dueAt: doc.dueAt,
    completedAt: doc.completedAt,
    requestedBy: doc.requestedBy,
    processedByUserId: doc.processedByUserId?.toHexString(),
    notes: doc.notes,
    exportArtifactKey: doc.exportArtifactKey,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function createMongoDsarStore(): DsarStore {
  return {
    async findContactById(workspaceId, contactId) {
      if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(contactId)) return null;
      const doc = await ContactModel.findOne({ workspaceId, _id: contactId }).lean();
      return doc ? mapContact(doc) : null;
    },

    async findContactByEmail(workspaceId, email) {
      if (!isValidObjectIdValue(workspaceId)) return null;
      const doc = await ContactModel.findOne({
        workspaceId,
        email: email.toLowerCase().trim(),
      }).lean();
      return doc ? mapContact(doc) : null;
    },

    async findContactByPhone(workspaceId, phone) {
      if (!isValidObjectIdValue(workspaceId)) return null;
      const doc = await ContactModel.findOne({ workspaceId, phone: phone.trim() }).lean();
      return doc ? mapContact(doc) : null;
    },

    async createContact(data) {
      if (!isValidObjectIdValue(data.workspaceId)) {
        throw new Error('Invalid workspaceId');
      }
      const created = await ContactModel.create({ ...data });
      return mapContact(created.toObject() as WithId<ContactDoc>);
    },

    async updateContact(workspaceId, contactId, patch) {
      if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(contactId)) return null;
      const $set: Record<string, unknown> = {};
      const $unset: Record<string, 1> = {};

      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) {
          $unset[key] = 1;
        } else {
          $set[key] = Array.isArray(value) ? [...value] : value;
        }
      }

      const update: Record<string, unknown> = {};
      if (Object.keys($set).length > 0) update.$set = $set;
      if (Object.keys($unset).length > 0) update.$unset = $unset;

      const updated = await ContactModel.findOneAndUpdate(
        { workspaceId, _id: contactId },
        update,
        { new: true, runValidators: true }
      ).lean();
      return updated ? mapContact(updated) : null;
    },

    async createConsentRecord(data) {
      if (!isValidObjectIdValue(data.workspaceId)) {
        throw new Error('Invalid workspaceId');
      }
      const created = await ConsentRecordModel.create({ ...data });
      return mapConsentRecord(created.toObject() as WithId<ConsentRecordDoc>);
    },

    async listConsentRecordsByContact(workspaceId, contactId) {
      if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(contactId)) return [];
      const docs = await ConsentRecordModel.find({ workspaceId, contactId })
        .sort({ createdAt: 1 })
        .lean();
      return docs.map((doc) => mapConsentRecord(doc));
    },

    async anonymizeConsentRecordsByContact(workspaceId, contactId, anonymizedEmail) {
      if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(contactId)) return 0;
      const res = await ConsentRecordModel.updateMany(
        { workspaceId, contactId },
        {
          $set: { subjectEmail: anonymizedEmail },
          $unset: {
            subjectPhone: 1,
            'evidence.ipAddress': 1,
            'evidence.userAgent': 1,
          },
        }
      );
      return res.modifiedCount;
    },

    async createPrivacyRequest(data) {
      if (!isValidObjectIdValue(data.workspaceId)) {
        throw new Error('Invalid workspaceId');
      }
      const created = await PrivacyRequestModel.create({ ...data });
      return mapPrivacyRequest(created.toObject() as WithId<PrivacyRequestDoc>);
    },

    async listPrivacyRequestsByContact(workspaceId, contactId) {
      if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(contactId)) return [];
      const docs = await PrivacyRequestModel.find({ workspaceId, contactId })
        .sort({ createdAt: 1 })
        .lean();
      return docs.map((doc) => mapPrivacyRequest(doc));
    },

    async anonymizePrivacyRequestsByContact(workspaceId, contactId, anonymizedEmail) {
      if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(contactId)) return 0;
      const res = await PrivacyRequestModel.updateMany(
        { workspaceId, contactId },
        {
          $set: {
            subjectEmail: anonymizedEmail,
            requestedBy: 'data_subject',
          },
          $unset: {
            subjectPhone: 1,
          },
        }
      );
      return res.modifiedCount;
    },
  };
}
