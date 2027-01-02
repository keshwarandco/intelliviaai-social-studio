import {
  getRegulationProfile,
  roleHasPermission,
  type CountryRegulationProfile,
  type Permission,
  type TargetCountry,
  type WorkspaceRole,
} from '@intellivia/shared';
import { MobileApiClient, MobileApiError, type MobileAuthTokens } from './mobile-api.js';

export interface MobileWorkspaceDescriptor {
  workspaceId: string;
  workspaceName: string;
  country: TargetCountry;
  role: WorkspaceRole;
}

export interface MobileRoleCapabilities {
  canApprovePosts: boolean;
  canPublishSocial: boolean;
  canDraftSocial: boolean;
  canReadSocial: boolean;
  canGenerateAi: boolean;
  canReadInbox: boolean;
  canReplyInbox: boolean;
  canManageAds: boolean;
  canReadAds: boolean;
  canManageJourneys: boolean;
  canManageFunnels: boolean;
  canManageSeo: boolean;
  canReadAnalytics: boolean;
  canManageIntegrations: boolean;
  canManageBilling: boolean;
}

export function buildMobileRoleCapabilities(role: WorkspaceRole): MobileRoleCapabilities {
  return {
    canApprovePosts: roleHasPermission(role, 'social:approve'),
    canPublishSocial: roleHasPermission(role, 'social:publish'),
    canDraftSocial: roleHasPermission(role, 'social:draft'),
    canReadSocial: roleHasPermission(role, 'social:read'),
    canGenerateAi: roleHasPermission(role, 'ai:generate'),
    canReadInbox: roleHasPermission(role, 'inbox:read'),
    canReplyInbox: roleHasPermission(role, 'inbox:reply'),
    canManageAds: roleHasPermission(role, 'ads:manage'),
    canReadAds: roleHasPermission(role, 'ads:read'),
    canManageJourneys: roleHasPermission(role, 'journeys:manage'),
    canManageFunnels: roleHasPermission(role, 'funnels:manage'),
    canManageSeo: roleHasPermission(role, 'seo:manage'),
    canReadAnalytics: roleHasPermission(role, 'analytics:read'),
    canManageIntegrations: roleHasPermission(role, 'integrations:manage'),
    canManageBilling: roleHasPermission(role, 'billing:manage'),
  };
}

export interface MobileSessionControllerOptions {
  initialWorkspace: MobileWorkspaceDescriptor;
  baseUrl?: string;
  initialTokens?: MobileAuthTokens | null;
  onTokensUpdated?: (tokens: MobileAuthTokens) => void;
  fetchImpl?: typeof fetch;
  client?: MobileApiClient;
}

/**
 * Coordinates active workspace selection, RBAC capability checks, token refresh,
 * and AbortController cancellation across rapid workspace switches in apps/mobile.
 */
export class MobileSessionController {
  public readonly client: MobileApiClient;
  private workspace: MobileWorkspaceDescriptor;
  private tokens: MobileAuthTokens | null;
  private workspaceEpoch = 0;
  private inFlightControllers = new Set<AbortController>();
  private readonly onTokensUpdated?: (tokens: MobileAuthTokens) => void;

  constructor(options: MobileSessionControllerOptions) {
    this.workspace = { ...options.initialWorkspace };
    this.tokens = options.initialTokens ? { ...options.initialTokens } : null;
    this.onTokensUpdated = options.onTokensUpdated;
    this.client =
      options.client ??
      new MobileApiClient({
        baseUrl: options.baseUrl ?? 'https://api.intelliviaai.com',
        getTokens: () => this.tokens,
        getWorkspaceId: () => this.workspace.workspaceId,
        onTokensUpdated: (next) => {
          this.tokens = next;
          this.onTokensUpdated?.(next);
        },
        fetchImpl: options.fetchImpl,
      });
  }

  getWorkspace(): MobileWorkspaceDescriptor {
    return { ...this.workspace };
  }

  getEpoch(): number {
    return this.workspaceEpoch;
  }

  getCapabilities(): MobileRoleCapabilities {
    return buildMobileRoleCapabilities(this.workspace.role);
  }

  getRegulationProfile(): CountryRegulationProfile {
    return getRegulationProfile(this.workspace.country);
  }

  requirePermission(permission: Permission, actionLabel: string): void {
    if (!roleHasPermission(this.workspace.role, permission)) {
      throw new MobileApiError(
        403,
        `Missing permission '${permission}' for ${actionLabel}`,
        'FORBIDDEN_RBAC'
      );
    }
  }

  switchWorkspace(nextWorkspace: MobileWorkspaceDescriptor): void {
    this.workspaceEpoch += 1;
    for (const controller of this.inFlightControllers) {
      controller.abort();
    }
    this.inFlightControllers.clear();
    this.workspace = { ...nextWorkspace };
  }

  async runWorkspaceScoped<T>(
    executor: (signal: AbortSignal, workspace: MobileWorkspaceDescriptor) => Promise<T>
  ): Promise<{ stale: true } | { stale: false; data: T }> {
    const epoch = this.workspaceEpoch;
    const workspaceSnapshot = this.getWorkspace();
    const controller = new AbortController();
    this.inFlightControllers.add(controller);

    try {
      const data = await executor(controller.signal, workspaceSnapshot);
      if (controller.signal.aborted || epoch !== this.workspaceEpoch) {
        return { stale: true };
      }
      return { stale: false, data };
    } catch (err) {
      if (controller.signal.aborted || epoch !== this.workspaceEpoch) {
        return { stale: true };
      }
      throw err;
    } finally {
      this.inFlightControllers.delete(controller);
    }
  }
}
