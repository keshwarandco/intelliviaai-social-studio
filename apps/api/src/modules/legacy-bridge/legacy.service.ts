import type { WorkspaceRole } from '@intellivia/shared';
import {
  enqueueOutboxEvent,
  type EnqueueOutboxEventInput,
} from '../../models/outbox-event.model.js';
import { OrganizationModel } from '../../models/organization.model.js';
import { UserModel } from '../../models/user.model.js';
import { WorkspaceModel } from '../../models/workspace.model.js';
import {
  resolveMembershipFromMongo,
  signAccessToken,
  type WorkspaceMembershipRecord,
} from '../../plugins/auth-guard.js';
import { verifyDummyPassword, verifyPassword } from '../auth/auth.crypto.js';
import type { StoredUser } from '../auth/auth.store.js';
import { createLegacyContentOps } from './legacy.content-ops.js';
import {
  LegacyBridgeError,
  type FlagshipWorkspaceRef,
  type LegacyChatResponder,
  type LegacyOpsContext,
} from './legacy.errors.js';
import { createLegacyIntakeOps } from './legacy.intake-ops.js';
import { LegacyLoginBodySchema } from './legacy.schemas.js';
import { createMongoLegacyStore, type LegacyStore } from './legacy.store.js';

export { LegacyBridgeError };
export type { FlagshipWorkspaceRef, LegacyChatResponder };

export interface LegacyServiceOptions {
  jwtSecret: string;
  store?: LegacyStore;
  resolveFlagshipWorkspace?: () => Promise<FlagshipWorkspaceRef>;
  findUserByEmail?: (email: string) => Promise<StoredUser | null>;
  findUserById?: (userId: string) => Promise<StoredUser | null>;
  resolveMembership?: (input: {
    userId: string;
    workspaceId: string;
  }) => Promise<WorkspaceMembershipRecord | null>;
  enqueueOutbox?: (input: EnqueueOutboxEventInput) => Promise<unknown>;
  chatResponder?: LegacyChatResponder;
  bullMqStatsProvider?: () => Promise<{ waiting?: number; active?: number; failed?: number }>;
  now?: () => Date;
}

async function defaultResolveFlagshipWorkspace(): Promise<FlagshipWorkspaceRef> {
  const ws = await WorkspaceModel.findOne({ slug: 'intellivia-hq', status: 'active' }).lean();
  if (!ws) {
    throw new LegacyBridgeError(503, 'Flagship workspace intellivia-hq is not provisioned');
  }
  const org = await OrganizationModel.findById(ws.organizationId).lean();
  return {
    organizationId: ws.organizationId.toHexString(),
    workspaceId: ws._id.toHexString(),
    ownerUserId: org?.ownerUserId?.toHexString(),
  };
}

function mapUserDoc(doc: {
  _id: { toHexString(): string };
  email: string;
  passwordHash: string;
  name: string;
  defaultOrganizationId?: { toHexString(): string };
  defaultWorkspaceId?: { toHexString(): string };
  status: StoredUser['status'];
  lastLoginAt?: Date;
} | null): StoredUser | null {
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
}

export class LegacyService {
  private readonly jwtSecret: string;
  private readonly resolveFlagshipWorkspace: () => Promise<FlagshipWorkspaceRef>;
  private readonly findUserByEmail: (email: string) => Promise<StoredUser | null>;
  private readonly findUserById: (userId: string) => Promise<StoredUser | null>;
  private readonly resolveMembership: (input: {
    userId: string;
    workspaceId: string;
  }) => Promise<WorkspaceMembershipRecord | null>;
  private readonly contentOps: ReturnType<typeof createLegacyContentOps>;
  private readonly intakeOps: ReturnType<typeof createLegacyIntakeOps>;

  constructor(options: LegacyServiceOptions) {
    this.jwtSecret = options.jwtSecret;
    this.resolveFlagshipWorkspace = options.resolveFlagshipWorkspace ?? defaultResolveFlagshipWorkspace;
    this.findUserByEmail =
      options.findUserByEmail ??
      (async (email) =>
        mapUserDoc(await UserModel.findOne({ email: email.toLowerCase() }).select('+passwordHash').lean()));
    this.findUserById =
      options.findUserById ??
      (async (userId) => mapUserDoc(await UserModel.findById(userId).select('+passwordHash').lean()));
    this.resolveMembership = options.resolveMembership ?? resolveMembershipFromMongo;

    const ctx: LegacyOpsContext = {
      store: options.store ?? createMongoLegacyStore(),
      resolveFlagshipWorkspace: this.resolveFlagshipWorkspace,
      enqueueOutbox: options.enqueueOutbox ?? enqueueOutboxEvent,
      chatResponder: options.chatResponder,
      bullMqStatsProvider: options.bullMqStatsProvider,
      now: options.now ?? (() => new Date()),
    };

    this.contentOps = createLegacyContentOps(ctx);
    this.intakeOps = createLegacyIntakeOps(ctx);
  }

  async getFlagshipWorkspace(): Promise<FlagshipWorkspaceRef> {
    return this.resolveFlagshipWorkspace();
  }

  async checkMembership(userId: string): Promise<WorkspaceMembershipRecord | null> {
    const { workspaceId } = await this.resolveFlagshipWorkspace();
    return this.resolveMembership({ userId, workspaceId });
  }

  async login(rawBody: unknown): Promise<{
    success: true;
    token: string;
    user: { id: string; email: string; name: string; role: WorkspaceRole };
    workspaceId: string;
  }> {
    const input = LegacyLoginBodySchema.parse(rawBody);
    const ws = await this.resolveFlagshipWorkspace();

    const user = input.email
      ? await this.findUserByEmail(input.email)
      : ws.ownerUserId
        ? await this.findUserById(ws.ownerUserId)
        : null;

    if (!user || user.status !== 'active') {
      await verifyDummyPassword(input.password);
      throw new LegacyBridgeError(401, 'Invalid credentials');
    }

    const valid = await verifyPassword(input.password, user.passwordHash);
    if (!valid) {
      throw new LegacyBridgeError(401, 'Invalid credentials');
    }

    const membership = await this.resolveMembership({
      userId: user.id,
      workspaceId: ws.workspaceId,
    });
    if (
      !membership ||
      membership.status !== 'active' ||
      membership.organizationId !== ws.organizationId
    ) {
      throw new LegacyBridgeError(403, 'Forbidden: no active access to intellivia-hq');
    }

    const token = await signAccessToken(
      {
        userId: user.id,
        organizationId: ws.organizationId,
        defaultWorkspaceId: ws.workspaceId,
        email: user.email,
      },
      this.jwtSecret
    );

    return {
      success: true,
      token,
      user: { id: user.id, email: user.email, name: user.name, role: membership.role },
      workspaceId: ws.workspaceId,
    };
  }

  listBlogs = (includeDrafts: boolean) => this.contentOps.listBlogs(includeDrafts);
  createBlog = (rawBody: unknown) => this.contentOps.createBlog(rawBody);
  updateBlog = (id: string, rawBody: unknown) => this.contentOps.updateBlog(id, rawBody);
  deleteBlog = (id: string) => this.contentOps.deleteBlog(id);

  listPortfolio = (includeDrafts: boolean) => this.contentOps.listPortfolio(includeDrafts);
  createPortfolio = (rawBody: unknown) => this.contentOps.createPortfolio(rawBody);
  updatePortfolio = (id: string, rawBody: unknown) => this.contentOps.updatePortfolio(id, rawBody);
  deletePortfolio = (id: string) => this.contentOps.deletePortfolio(id);

  listLeads = () => this.intakeOps.listLeads();
  createLead = (rawBody: unknown) => this.intakeOps.createLead(rawBody);
  createChatbotLead = (rawBody: unknown) => this.intakeOps.createChatbotLead(rawBody);
  updateLead = (id: string, rawBody: unknown) => this.intakeOps.updateLead(id, rawBody);
  deleteLead = (id: string) => this.intakeOps.deleteLead(id);
  recordChatEvent = (rawBody: unknown) => this.intakeOps.recordChatEvent(rawBody);
  proxyChat = (rawBody: unknown) => this.intakeOps.proxyChat(rawBody);

  listForms = () => this.intakeOps.listForms();
  getForm = (tokenOrId: string, isAuthenticated: boolean) =>
    this.intakeOps.getForm(tokenOrId, isAuthenticated);
  createForm = (rawBody: unknown) => this.intakeOps.createForm(rawBody);
  updateForm = (id: string, rawBody: unknown) => this.intakeOps.updateForm(id, rawBody);
  createSubmission = (rawBody: unknown) => this.intakeOps.createSubmission(rawBody);

  listTemplates = () => this.contentOps.listTemplates();
  getTemplate = (id: string) => this.contentOps.getTemplate(id);
  createTemplate = (rawBody: unknown) => this.contentOps.createTemplate(rawBody);
  updateTemplate = (id: string, rawBody: unknown) => this.contentOps.updateTemplate(id, rawBody);
  deleteTemplate = (id: string) => this.contentOps.deleteTemplate(id);
  previewTemplate = (id: string, rawBody: unknown) => this.contentOps.previewTemplate(id, rawBody);

  listNotifications = () => this.contentOps.listNotifications();
  updateNotification = (id: string, rawBody: unknown) =>
    this.contentOps.updateNotification(id, rawBody);
  getSystemHealth = () => this.contentOps.getSystemHealth();
  retryAllDlq = () => this.contentOps.retryAllDlq();
  listEvents = () => this.contentOps.listEvents();
}
