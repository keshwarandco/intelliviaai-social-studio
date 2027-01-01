import { createHash, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import mongoose from 'mongoose';
import {
  LoginSchema,
  RefreshTokenSchema,
  RegisterSchema,
  getRegulationProfile,
  type DataRegion,
  type LoginInput,
  type RegisterInput,
  type SupportedCurrency,
  type TargetCountry,
  type WorkspaceRole,
} from '@intellivia/shared';
import { OrganizationModel, type OrganizationStatus } from '../../models/organization.model.js';
import { WorkspaceModel, type WorkspaceStatus } from '../../models/workspace.model.js';
import { WorkspaceMemberModel, type WorkspaceMemberStatus } from '../../models/workspace-member.model.js';
import { UserModel, type UserStatus } from '../../models/user.model.js';
import { RefreshTokenModel } from '../../models/refresh-token.model.js';
import {
  resolveMembershipFromMongo,
  signAccessToken,
  type WorkspaceMembershipRecord,
} from '../../plugins/auth-guard.js';
import { runWithSystemTenantBypass } from '../../plugins/tenant-plugin.js';

const scryptAsync = promisify(scryptCallback) as (
  password: string,
  salt: string | Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem?: number }
) => Promise<Buffer>;

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SCRYPT_SALT_BYTES = 16;

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

let dummyHashPromise: Promise<string> | undefined;

export class AuthError extends Error {
  public readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'AuthError';
    this.statusCode = statusCode;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SCRYPT_SALT_BYTES).toString('hex');
  const derived = await scryptAsync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `scrypt$N=${SCRYPT_N},r=${SCRYPT_R},p=${SCRYPT_P}$${salt}$${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  if (typeof storedHash !== 'string') {
    return false;
  }
  const parts = storedHash.split('$');
  if (parts.length !== 4 || parts[0] !== 'scrypt') {
    return false;
  }
  const paramMatch = /^N=(\d+),r=(\d+),p=(\d+)$/.exec(parts[1]);
  if (!paramMatch) {
    return false;
  }
  const N = Number(paramMatch[1]);
  const r = Number(paramMatch[2]);
  const p = Number(paramMatch[3]);
  const salt = parts[2];
  const expectedHex = parts[3];
  const isPowerOfTwo = N > 0 && (N & (N - 1)) === 0;
  if (
    !Number.isInteger(N) ||
    !isPowerOfTwo ||
    N < SCRYPT_N ||
    N > 65536 ||
    !Number.isInteger(r) ||
    r < 1 ||
    r > 16 ||
    !Number.isInteger(p) ||
    p < 1 ||
    p > 4 ||
    !salt ||
    !expectedHex
  ) {
    return false;
  }
  if (!/^[0-9a-f]+$/i.test(expectedHex) || expectedHex.length !== SCRYPT_KEYLEN * 2) {
    return false;
  }

  try {
    const expectedBuffer = Buffer.from(expectedHex, 'hex');
    const derived = await scryptAsync(password, salt, expectedBuffer.length, { N, r, p });
    if (derived.length !== expectedBuffer.length) {
      return false;
    }
    return timingSafeEqual(derived, expectedBuffer);
  } catch {
    return false;
  }
}

async function getDummyHash(): Promise<string> {
  if (!dummyHashPromise) {
    dummyHashPromise = hashPassword(randomBytes(24).toString('base64url'));
  }
  return dummyHashPromise;
}

export function generateOpaqueRefreshToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashRefreshToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

function buildSlug(name: string, fallback: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  const suffix = randomBytes(3).toString('hex');
  return `${base || fallback}-${suffix}`;
}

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

export interface AuthStore {
  findUserByEmail(email: string): Promise<StoredUser | null>;
  findUserById(userId: string): Promise<StoredUser | null>;
  createRegistration(data: {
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
  }): Promise<{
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

function sanitizeUser(user: StoredUser): PublicUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    defaultOrganizationId: user.defaultOrganizationId,
    defaultWorkspaceId: user.defaultWorkspaceId,
    status: user.status,
  };
}

function isDuplicateKeyError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 11000;
}

export function createMongoAuthStore(): AuthStore {
  return {
    async findUserByEmail(email) {
      const doc = await UserModel.findOne({ email: email.toLowerCase() }).select('+passwordHash').lean();
      if (!doc) return null;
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
    },

    async findUserById(userId) {
      if (!mongoose.Types.ObjectId.isValid(userId)) return null;
      const doc = await UserModel.findById(userId).select('+passwordHash').lean();
      if (!doc) return null;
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
        {
          tokenHash: oldTokenHash,
          revokedAt: null,
          expiresAt: { $gt: now },
        },
        {
          $set: {
            revokedAt: now,
            replacedByTokenHash: newRecord.tokenHash,
          },
        },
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
      await RefreshTokenModel.updateOne(
        { tokenHash, revokedAt: null },
        { $set: { revokedAt: now } }
      );
    },

    async revokeRefreshTokenFamily(familyId, now) {
      await RefreshTokenModel.updateMany(
        { familyId, revokedAt: null },
        { $set: { revokedAt: now } }
      );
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

      const workspaceIds = memberships.map((m) => m.workspaceId);
      const orgIds = memberships.map((m) => m.organizationId);

      const [workspaces, organizations] = await Promise.all([
        WorkspaceModel.find({ _id: { $in: workspaceIds }, status: 'active' }).lean(),
        OrganizationModel.find({ _id: { $in: orgIds }, status: 'active' }).lean(),
      ]);

      const wsMap = new Map(workspaces.map((ws) => [ws._id.toHexString(), ws]));
      const orgMap = new Map(organizations.map((org) => [org._id.toHexString(), org]));

      const results: UserWorkspaceSummary[] = [];
      for (const member of memberships) {
        const ws = wsMap.get(member.workspaceId.toHexString());
        const org = ws ? orgMap.get(ws.organizationId.toHexString()) : undefined;
        if (!ws || !org) continue;
        results.push({
          organizationId: org._id.toHexString(),
          workspaceId: ws._id.toHexString(),
          name: ws.name,
          slug: ws.slug,
          country: ws.country,
          currency: ws.currency,
          timezone: ws.timezone,
          locale: ws.locale,
          dataRegion: ws.dataRegion,
          role: member.role,
        });
      }

      return results;
    },

    resolveMembership: resolveMembershipFromMongo,
  };
}

export interface AuthServiceOptions {
  jwtSecret: string;
  store?: AuthStore;
  now?: () => Date;
}

export class AuthService {
  private readonly jwtSecret: string;
  private readonly store: AuthStore;
  private readonly now: () => Date;

  constructor(options: AuthServiceOptions) {
    this.jwtSecret = options.jwtSecret;
    this.store = options.store ?? createMongoAuthStore();
    this.now = options.now ?? (() => new Date());
  }

  private async issueSessionTokens(
    user: StoredUser,
    organizationId: string,
    workspaceId: string | undefined,
    familyId: string,
    meta?: RequestMeta
  ): Promise<{ accessToken: string; refreshToken: string; expiresInSeconds: number }> {
    const accessToken = await signAccessToken(
      {
        userId: user.id,
        organizationId,
        defaultWorkspaceId: workspaceId,
        email: user.email,
      },
      this.jwtSecret
    );

    const refreshToken = generateOpaqueRefreshToken();
    const now = this.now();
    await this.store.createRefreshToken({
      userId: user.id,
      organizationId,
      workspaceId,
      tokenHash: hashRefreshToken(refreshToken),
      familyId,
      expiresAt: new Date(now.getTime() + REFRESH_TOKEN_TTL_MS),
      userAgent: meta?.userAgent?.slice(0, 512),
      ipAddress: meta?.ipAddress?.slice(0, 128),
    });

    return {
      accessToken,
      refreshToken,
      expiresInSeconds: ACCESS_TOKEN_TTL_SECONDS,
    };
  }

  async register(input: RegisterInput, meta?: RequestMeta) {
    const parsed = RegisterSchema.parse(input);
    const existing = await this.store.findUserByEmail(parsed.email);
    if (existing) {
      throw new AuthError(409, 'Email is already registered');
    }

    const profile = getRegulationProfile(parsed.country);
    const orgName = parsed.organizationName ?? `${parsed.name}'s Organization`;
    const wsName = parsed.workspaceName ?? `${orgName} Studio`;
    const passwordHash = await hashPassword(parsed.password);

    let created: Awaited<ReturnType<AuthStore['createRegistration']>>;
    try {
      created = await this.store.createRegistration({
        organization: {
          name: orgName,
          slug: buildSlug(orgName, 'org'),
          dataRegion: profile.dataRegion,
          billingCountry: parsed.country,
          primaryCurrency: profile.currency,
        },
        workspace: {
          name: wsName,
          slug: buildSlug(wsName, 'workspace'),
          country: parsed.country,
          currency: profile.currency,
          timezone: profile.defaultTimezone,
          locale: profile.defaultLocale,
          dataRegion: profile.dataRegion,
        },
        user: {
          email: parsed.email,
          passwordHash,
          name: parsed.name,
        },
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new AuthError(409, 'Email is already registered');
      }
      throw err;
    }

    const tokens = await this.issueSessionTokens(
      created.user,
      created.organization.id,
      created.workspace.id,
      randomUUID(),
      meta
    );

    return {
      ...tokens,
      user: sanitizeUser(created.user),
      organization: created.organization,
      workspace: created.workspace,
    };
  }

  async login(input: LoginInput, meta?: RequestMeta) {
    const parsed = LoginSchema.parse(input);
    const user = await this.store.findUserByEmail(parsed.email);

    if (!user) {
      const dummyHash = await getDummyHash();
      await verifyPassword(parsed.password, dummyHash);
      throw new AuthError(401, 'Invalid email or password');
    }

    const passwordValid = await verifyPassword(parsed.password, user.passwordHash);
    if (!passwordValid) {
      throw new AuthError(401, 'Invalid email or password');
    }

    if (user.status !== 'active') {
      throw new AuthError(403, 'Account is not active');
    }

    const workspaces = await this.store.listUserWorkspaces(user.id);
    const activeWorkspace =
      workspaces.find((ws) => ws.workspaceId === user.defaultWorkspaceId) ?? workspaces[0];

    if (!activeWorkspace) {
      throw new AuthError(403, 'No active workspace membership found');
    }

    await this.store.updateUserLastLogin(user.id, this.now());

    const tokens = await this.issueSessionTokens(
      user,
      activeWorkspace.organizationId,
      activeWorkspace.workspaceId,
      randomUUID(),
      meta
    );

    return {
      ...tokens,
      user: sanitizeUser(user),
      workspace: activeWorkspace,
    };
  }

  async refresh(rawRefreshToken: string, meta?: RequestMeta) {
    const parsed = RefreshTokenSchema.parse({ refreshToken: rawRefreshToken });
    const oldTokenHash = hashRefreshToken(parsed.refreshToken);
    const now = this.now();

    const existing = await this.store.findRefreshTokenByHash(oldTokenHash);
    if (!existing) {
      throw new AuthError(401, 'Invalid refresh token');
    }

    // Reuse detection: presenting an already-rotated/revoked token revokes the whole family.
    if (existing.revokedAt) {
      await this.store.revokeRefreshTokenFamily(existing.familyId, now);
      throw new AuthError(401, 'Refresh token reuse detected');
    }

    if (existing.expiresAt.getTime() <= now.getTime()) {
      await this.store.revokeRefreshTokenByHash(oldTokenHash, now);
      throw new AuthError(401, 'Refresh token expired');
    }

    const user = await this.store.findUserById(existing.userId);
    if (!user || user.status !== 'active') {
      await this.store.revokeRefreshTokenFamily(existing.familyId, now);
      throw new AuthError(401, 'Account is no longer active');
    }

    if (existing.workspaceId) {
      const membership = await this.store.resolveMembership({
        userId: existing.userId,
        workspaceId: existing.workspaceId,
      });
      if (
        !membership ||
        membership.status !== 'active' ||
        membership.organizationId !== existing.organizationId ||
        (membership.organizationStatus && membership.organizationStatus !== 'active') ||
        (membership.workspaceStatus && membership.workspaceStatus !== 'active')
      ) {
        await this.store.revokeRefreshTokenFamily(existing.familyId, now);
        throw new AuthError(403, 'Workspace membership is no longer active');
      }
    }

    const newRefreshToken = generateOpaqueRefreshToken();
    const newRecord: StoredRefreshToken = {
      userId: existing.userId,
      organizationId: existing.organizationId,
      workspaceId: existing.workspaceId,
      tokenHash: hashRefreshToken(newRefreshToken),
      familyId: existing.familyId,
      expiresAt: new Date(now.getTime() + REFRESH_TOKEN_TTL_MS),
      userAgent: meta?.userAgent?.slice(0, 512),
      ipAddress: meta?.ipAddress?.slice(0, 128),
    };

    const rotated = await this.store.rotateRefreshToken({
      oldTokenHash,
      newRecord,
      now,
    });

    if (!rotated) {
      await this.store.revokeRefreshTokenFamily(existing.familyId, now);
      throw new AuthError(401, 'Refresh token reuse detected');
    }

    const accessToken = await signAccessToken(
      {
        userId: user.id,
        organizationId: existing.organizationId,
        defaultWorkspaceId: existing.workspaceId,
        email: user.email,
      },
      this.jwtSecret
    );

    return {
      accessToken,
      refreshToken: newRefreshToken,
      expiresInSeconds: ACCESS_TOKEN_TTL_SECONDS,
    };
  }

  async logout(rawRefreshToken?: string, authenticatedUserId?: string): Promise<{ ok: true }> {
    if (rawRefreshToken) {
      const tokenHash = hashRefreshToken(rawRefreshToken);
      const existing = await this.store.findRefreshTokenByHash(tokenHash);
      if (existing && (!authenticatedUserId || existing.userId === authenticatedUserId)) {
        await this.store.revokeRefreshTokenFamily(existing.familyId, this.now());
      }
    }
    return { ok: true };
  }

  async listWorkspaces(userId: string): Promise<UserWorkspaceSummary[]> {
    return this.store.listUserWorkspaces(userId);
  }
}
