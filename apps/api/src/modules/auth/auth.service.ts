import { randomBytes, randomUUID } from 'node:crypto';
import {
  LoginSchema,
  RefreshTokenSchema,
  RegisterSchema,
  getRegulationProfile,
  type LoginInput,
  type RegisterInput,
} from '@intellivia/shared';
import { signAccessToken } from '../../plugins/auth-guard.js';
import {
  generateOpaqueRefreshToken,
  hashPassword,
  hashRefreshToken,
  verifyDummyPassword,
  verifyPassword,
} from './auth.crypto.js';
import {
  createMongoAuthStore,
  type AuthStore,
  type PublicUser,
  type RequestMeta,
  type StoredUser,
  type UserWorkspaceSummary,
} from './auth.store.js';

export { hashPassword, verifyPassword, generateOpaqueRefreshToken, hashRefreshToken };
export { createMongoAuthStore };
export type {
  AuthStore,
  PublicUser,
  RequestMeta,
  StoredOrganization,
  StoredRefreshToken,
  StoredUser,
  StoredWorkspace,
  StoredWorkspaceMember,
  UserWorkspaceSummary,
} from './auth.store.js';

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_SLUG_ATTEMPTS = 3;

export class AuthError extends Error {
  public readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'AuthError';
    this.statusCode = statusCode;
    Object.setPrototypeOf(this, new.target.prototype);
  }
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

export type DuplicateKeyTarget = 'email' | 'slug' | 'other';

export function classifyDuplicateKeyError(err: unknown): DuplicateKeyTarget | null {
  if (typeof err !== 'object' || err === null || (err as { code?: unknown }).code !== 11000) {
    return null;
  }

  const record = err as {
    keyPattern?: Record<string, unknown>;
    keyValue?: Record<string, unknown>;
    message?: unknown;
  };

  const keys = [
    ...(record.keyPattern && typeof record.keyPattern === 'object' ? Object.keys(record.keyPattern) : []),
    ...(record.keyValue && typeof record.keyValue === 'object' ? Object.keys(record.keyValue) : []),
  ];

  if (keys.includes('email')) return 'email';
  if (keys.includes('slug')) return 'slug';

  const message = typeof record.message === 'string' ? record.message : '';
  if (/\bemail\b/i.test(message)) return 'email';
  if (/\bslug\b/i.test(message)) return 'slug';
  return 'other';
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

    return { accessToken, refreshToken, expiresInSeconds: ACCESS_TOKEN_TTL_SECONDS };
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

    let created: Awaited<ReturnType<AuthStore['createRegistration']>> | undefined;
    for (let attempt = 1; attempt <= MAX_SLUG_ATTEMPTS; attempt += 1) {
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
        break;
      } catch (err) {
        const target = classifyDuplicateKeyError(err);
        if (target === 'email') {
          throw new AuthError(409, 'Email is already registered');
        }
        if (target === 'slug') {
          if (attempt < MAX_SLUG_ATTEMPTS) {
            continue;
          }
          throw new AuthError(409, 'Unable to allocate unique organization or workspace slug, please retry');
        }
        if (target === 'other') {
          throw new AuthError(409, 'Account creation conflict');
        }
        throw err;
      }
    }

    if (!created) {
      throw new AuthError(409, 'Unable to allocate unique organization or workspace slug, please retry');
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
      await verifyDummyPassword(parsed.password);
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

    return { ...tokens, user: sanitizeUser(user), workspace: activeWorkspace };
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
    const rotated = await this.store.rotateRefreshToken({
      oldTokenHash,
      newRecord: {
        userId: existing.userId,
        organizationId: existing.organizationId,
        workspaceId: existing.workspaceId,
        tokenHash: hashRefreshToken(newRefreshToken),
        familyId: existing.familyId,
        expiresAt: new Date(now.getTime() + REFRESH_TOKEN_TTL_MS),
        userAgent: meta?.userAgent?.slice(0, 512),
        ipAddress: meta?.ipAddress?.slice(0, 128),
      },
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

    return { accessToken, refreshToken: newRefreshToken, expiresInSeconds: ACCESS_TOKEN_TTL_SECONDS };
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
