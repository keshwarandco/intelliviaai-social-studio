import mongoose from 'mongoose';
import type {
  DataRegion,
  SupportedCurrency,
  TargetCountry,
  WorkspaceRole,
} from '@intellivia/shared';
import { OrganizationModel, type OrganizationStatus } from '../../models/organization.model.js';
import { WorkspaceModel, type WorkspaceStatus } from '../../models/workspace.model.js';
import { WorkspaceMemberModel, type WorkspaceMemberStatus } from '../../models/workspace-member.model.js';
import { UserModel, type UserStatus } from '../../models/user.model.js';
import { RefreshTokenModel } from '../../models/refresh-token.model.js';
import {
  resolveMembershipFromMongo,
  type WorkspaceMembershipRecord,
} from '../../plugins/auth-guard.js';
import { runWithSystemTenantBypass } from '../../plugins/tenant-plugin.js';

export interface StoredOrganization {
  id: string;
  name: string;
  slug: string;
  dataRegion: DataRegion;
  billingCountry: TargetCountry;
  primaryCurrency: SupportedCurrency;
  creditBalance: number;
  status: OrganizationStatus;
  ownerUserId: string;
}

export interface StoredWorkspace {
  id: string;
  organizationId: string;
  name: string;
  slug: string;
  country: TargetCountry;
  currency: SupportedCurrency;
  timezone: string;
  locale: string;
  dataRegion: DataRegion;
  status: WorkspaceStatus;
}

export interface StoredUser {
  id: string;
  email: string;
  passwordHash: string;
  name: string;
  defaultOrganizationId?: string;
  defaultWorkspaceId?: string;
  status: UserStatus;
  lastLoginAt?: Date;
}

export interface StoredWorkspaceMember {
  organizationId: string;
  workspaceId: string;
  userId: string;
  role: WorkspaceRole;
  status: WorkspaceMemberStatus;
}

export interface StoredRefreshToken {
  userId: string;
  organizationId: string;
  workspaceId?: string;
  tokenHash: string;
  familyId: string;
  expiresAt: Date;
  revokedAt?: Date;
  replacedByTokenHash?: string;
  userAgent?: string;
  ipAddress?: string;
}

export interface UserWorkspaceSummary {
  organizationId: string;
  workspaceId: string;
  name: string;
  slug: string;
  country: TargetCountry;
  currency: SupportedCurrency;
  timezone: string;
  locale: string;
  dataRegion: DataRegion;
  role: WorkspaceRole;
}

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  defaultOrganizationId?: string;
  defaultWorkspaceId?: string;
  status: UserStatus;
}

export interface RequestMeta {
  userAgent?: string;
  ipAddress?: string;
}

export interface RegistrationPayload {
  organization: {
    name: string;
    slug: string;
    dataRegion: DataRegion;
    billingCountry: TargetCountry;
    primaryCurrency: SupportedCurrency;
  };
  workspace: {
    name: string;
    slug: string;
    country: TargetCountry;
    currency: SupportedCurrency;
    timezone: string;
    locale: string;
    dataRegion: DataRegion;
  };
  user: {
    email: string;
    passwordHash: string;
    name: string;
  };
}

export interface AuthStore {
  findUserByEmail(email: string): Promise<StoredUser | null>;
  findUserById(userId: string): Promise<StoredUser | null>;
  createRegistration(data: RegistrationPayload): Promise<{
    organization: StoredOrganization;
    workspace: StoredWorkspace;
    user: StoredUser;
    membership: StoredWorkspaceMember;
  }>;
  updateUserLastLogin(userId: string, at: Date): Promise<void>;
  createRefreshToken(record: StoredRefreshToken): Promise<StoredRefreshToken>;
  findRefreshTokenByHash(tokenHash: string): Promise<StoredRefreshToken | null>;
  rotateRefreshToken(input: {
    oldTokenHash: string;
    newRecord: StoredRefreshToken;
    now: Date;
  }): Promise<StoredRefreshToken | null>;
  revokeRefreshTokenByHash(tokenHash: string, now: Date): Promise<void>;
  revokeRefreshTokenFamily(familyId: string, now: Date): Promise<void>;
  listUserWorkspaces(userId: string): Promise<UserWorkspaceSummary[]>;
  resolveMembership(input: {
    userId: string;
    workspaceId: string;
  }): Promise<WorkspaceMembershipRecord | null>;
}

function mapUserDoc(doc: {
  _id: mongoose.Types.ObjectId;
  email: string;
  passwordHash: string;
  name: string;
  defaultOrganizationId?: mongoose.Types.ObjectId;
  defaultWorkspaceId?: mongoose.Types.ObjectId;
  status: UserStatus;
  lastLoginAt?: Date;
}): StoredUser {
  return {
    id: doc._id.toHexString(),
    email: doc.email,
    passwordHash: doc.passwordHash,
    name: doc.name,
    defaultOrganizationId: doc.defaultOrganizationId?.toHexString(),
    defaultWorkspaceId: doc.defaultWorkspaceId?.toHexString(),
    status: doc.status,
    lastLoginAt: doc.lastLoginAt,
  };
}

export function createMongoAuthStore(): AuthStore {
  return {
    async findUserByEmail(email) {
      const doc = await UserModel.findOne({ email: email.toLowerCase() }).select('+passwordHash').lean();
      return doc ? mapUserDoc(doc) : null;
    },

    async findUserById(userId) {
      if (!mongoose.Types.ObjectId.isValid(userId)) return null;
      const doc = await UserModel.findById(userId).select('+passwordHash').lean();
      return doc ? mapUserDoc(doc) : null;
    },

    async createRegistration(data) {
      const orgId = new mongoose.Types.ObjectId();
      const wsId = new mongoose.Types.ObjectId();
      const userId = new mongoose.Types.ObjectId();

      try {
        await UserModel.create({
          _id: userId,
          email: data.user.email.toLowerCase(),
          passwordHash: data.user.passwordHash,
          name: data.user.name,
          defaultOrganizationId: orgId,
          defaultWorkspaceId: wsId,
          status: 'active',
        });

        await OrganizationModel.create({
          _id: orgId,
          name: data.organization.name,
          slug: data.organization.slug,
          dataRegion: data.organization.dataRegion,
          billingCountry: data.organization.billingCountry,
          primaryCurrency: data.organization.primaryCurrency,
          creditBalance: 0,
          status: 'active',
          ownerUserId: userId,
        });

        await WorkspaceModel.create({
          _id: wsId,
          organizationId: orgId,
          name: data.workspace.name,
          slug: data.workspace.slug,
          country: data.workspace.country,
          currency: data.workspace.currency,
          timezone: data.workspace.timezone,
          locale: data.workspace.locale,
          dataRegion: data.workspace.dataRegion,
          isFlagship: false,
          status: 'active',
        });

        await WorkspaceMemberModel.create({
          organizationId: orgId,
          workspaceId: wsId,
          userId,
          role: 'ORG_OWNER',
          status: 'active',
          acceptedAt: new Date(),
        });
      } catch (err) {
        await Promise.allSettled([
          WorkspaceMemberModel.deleteMany({ workspaceId: wsId, userId }),
          WorkspaceModel.deleteOne({ _id: wsId }),
          OrganizationModel.deleteOne({ _id: orgId }),
          UserModel.deleteOne({ _id: userId }),
        ]);
        throw err;
      }

      return {
        organization: {
          id: orgId.toHexString(),
          name: data.organization.name,
          slug: data.organization.slug,
          dataRegion: data.organization.dataRegion,
          billingCountry: data.organization.billingCountry,
          primaryCurrency: data.organization.primaryCurrency,
          creditBalance: 0,
          status: 'active',
          ownerUserId: userId.toHexString(),
        },
        workspace: {
          id: wsId.toHexString(),
          organizationId: orgId.toHexString(),
          name: data.workspace.name,
          slug: data.workspace.slug,
          country: data.workspace.country,
          currency: data.workspace.currency,
          timezone: data.workspace.timezone,
          locale: data.workspace.locale,
          dataRegion: data.workspace.dataRegion,
          status: 'active',
        },
        user: {
          id: userId.toHexString(),
          email: data.user.email.toLowerCase(),
          passwordHash: data.user.passwordHash,
          name: data.user.name,
          defaultOrganizationId: orgId.toHexString(),
          defaultWorkspaceId: wsId.toHexString(),
          status: 'active',
        },
        membership: {
          organizationId: orgId.toHexString(),
          workspaceId: wsId.toHexString(),
          userId: userId.toHexString(),
          role: 'ORG_OWNER',
          status: 'active',
        },
      };
    },

    async updateUserLastLogin(userId, at) {
      await UserModel.updateOne({ _id: userId }, { $set: { lastLoginAt: at } });
    },

    async createRefreshToken(record) {
      await RefreshTokenModel.create({
        userId: new mongoose.Types.ObjectId(record.userId),
        organizationId: new mongoose.Types.ObjectId(record.organizationId),
        workspaceId: record.workspaceId ? new mongoose.Types.ObjectId(record.workspaceId) : undefined,
        tokenHash: record.tokenHash,
        familyId: record.familyId,
        expiresAt: record.expiresAt,
        revokedAt: record.revokedAt,
        replacedByTokenHash: record.replacedByTokenHash,
        userAgent: record.userAgent,
        ipAddress: record.ipAddress,
      });
      return { ...record };
    },

    async findRefreshTokenByHash(tokenHash) {
      const doc = await RefreshTokenModel.findOne({ tokenHash }).lean();
      if (!doc) return null;
      return {
        userId: doc.userId.toHexString(),
        organizationId: doc.organizationId.toHexString(),
        workspaceId: doc.workspaceId?.toHexString(),
        tokenHash: doc.tokenHash,
        familyId: doc.familyId,
        expiresAt: doc.expiresAt,
        revokedAt: doc.revokedAt,
        replacedByTokenHash: doc.replacedByTokenHash,
        userAgent: doc.userAgent,
        ipAddress: doc.ipAddress,
      };
    },

    async rotateRefreshToken({ oldTokenHash, newRecord, now }) {
      const updated = await RefreshTokenModel.findOneAndUpdate(
        { tokenHash: oldTokenHash, revokedAt: null, expiresAt: { $gt: now } },
        { $set: { revokedAt: now, replacedByTokenHash: newRecord.tokenHash } },
        { returnDocument: 'before' }
      ).lean();

      if (!updated) {
        return null;
      }

      await RefreshTokenModel.create({
        userId: new mongoose.Types.ObjectId(newRecord.userId),
        organizationId: new mongoose.Types.ObjectId(newRecord.organizationId),
        workspaceId: newRecord.workspaceId ? new mongoose.Types.ObjectId(newRecord.workspaceId) : undefined,
        tokenHash: newRecord.tokenHash,
        familyId: newRecord.familyId,
        expiresAt: newRecord.expiresAt,
        userAgent: newRecord.userAgent,
        ipAddress: newRecord.ipAddress,
      });

      return { ...newRecord };
    },

    async revokeRefreshTokenByHash(tokenHash, now) {
      await RefreshTokenModel.updateOne({ tokenHash, revokedAt: null }, { $set: { revokedAt: now } });
    },

    async revokeRefreshTokenFamily(familyId, now) {
      await RefreshTokenModel.updateMany({ familyId, revokedAt: null }, { $set: { revokedAt: now } });
    },

    async listUserWorkspaces(userId) {
      if (!mongoose.Types.ObjectId.isValid(userId)) {
        return [];
      }
      const userObjectId = new mongoose.Types.ObjectId(userId);
      const memberships = await runWithSystemTenantBypass('auth:list-user-workspaces', async () =>
        WorkspaceMemberModel.find({ userId: userObjectId, status: 'active' }).lean()
      );
      if (memberships.length === 0) {
        return [];
      }

      const [workspaces, organizations] = await Promise.all([
        WorkspaceModel.find({ _id: { $in: memberships.map((m) => m.workspaceId) }, status: 'active' }).lean(),
        OrganizationModel.find({ _id: { $in: memberships.map((m) => m.organizationId) }, status: 'active' }).lean(),
      ]);

      const wsMap = new Map(workspaces.map((ws) => [ws._id.toHexString(), ws]));
      const orgMap = new Map(organizations.map((org) => [org._id.toHexString(), org]));

      const results: UserWorkspaceSummary[] = [];
      for (const member of memberships) {
        const ws = wsMap.get(member.workspaceId.toHexString());
        const org = ws ? orgMap.get(ws.organizationId.toHexString()) : undefined;
        if (!ws || !org || !member.organizationId.equals(ws.organizationId)) continue;
        results.push({
          organizationId: org._id.toHexString(),
          workspaceId: ws._id.toHexString(),
          name: ws.name,
          slug: ws.slug,
          country: ws.country,
          currency: ws.currency,
          timezone: ws.timezone,
          locale: ws.locale,
          dataRegion: org.dataRegion,
          role: member.role,
        });
      }

      return results;
    },

    resolveMembership: resolveMembershipFromMongo,
  };
}
