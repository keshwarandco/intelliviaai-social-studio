import {
  ATTRIBUTION_MODELS,
  INBOX_CHANNELS,
  PUBLICATION_STATES,
  TARGET_COUNTRIES,
  WORKSPACE_ROLES,
  getRegulationProfile,
  roleHasPermission,
  type AttributionModel,
  type CountryRegulationProfile,
  type InboxChannel,
  type PublicationState,
  type TargetCountry,
  type WorkspaceRole,
} from '@intellivia/shared';
import type { MobileSessionController } from './lib/mobile-state.js';
import { HomeCommandScreen } from './screens/home-command.screen.js';
import { ApprovalsQueueScreen } from './screens/approvals-queue.screen.js';
import { QuickStudioScreen } from './screens/quick-studio.screen.js';
import { MobileInboxScreen } from './screens/mobile-inbox.screen.js';
import { CampaignsControlScreen } from './screens/campaigns-control.screen.js';

export interface MobileShellProps {
  workspaceName?: string;
  country?: TargetCountry;
  role?: WorkspaceRole;
  postState?: PublicationState;
}

export interface MobileWorkspaceContractSnapshot {
  appName: 'IntelliviaAI Studio';
  internalPushChannel: 'expo_push';
  workspaceName: string;
  role: WorkspaceRole;
  canApprovePosts: boolean;
  canManageAds: boolean;
  canReadAds: boolean;
  canReadInbox: boolean;
  canReplyInbox: boolean;
  canManageJourneys: boolean;
  canManageFunnels: boolean;
  canManageSeo: boolean;
  canReadAnalytics: boolean;
  canManageIntegrations: boolean;
  canManageBilling: boolean;
  postState: PublicationState;
  regulationProfile: CountryRegulationProfile;
  supportedCountries: readonly TargetCountry[];
  supportedRoles: readonly WorkspaceRole[];
  publicationStates: readonly PublicationState[];
  inboxChannels: readonly InboxChannel[];
  attributionModels: readonly AttributionModel[];
}

export function createMobileWorkspaceModules(session: MobileSessionController) {
  return {
    session,
    permissions: session.getCapabilities(),
    home: new HomeCommandScreen(session),
    approvals: new ApprovalsQueueScreen(session),
    quickStudio: new QuickStudioScreen(session),
    inbox: new MobileInboxScreen(session),
    campaigns: new CampaignsControlScreen(session),
  };
}

/**
 * Shared-contract snapshot aligned with @intellivia/shared across all 7 markets
 * and 7 RBAC roles for the Phase 4 Expo mobile app.
 */
export function buildMobileShellSnapshot(
  props: MobileShellProps = {}
): MobileWorkspaceContractSnapshot {
  const country = props.country ?? 'GB';
  const role = props.role ?? 'APPROVER';
  const postState = props.postState ?? 'PENDING_APPROVAL';

  return {
    appName: 'IntelliviaAI Studio',
    internalPushChannel: 'expo_push',
    workspaceName: props.workspaceName ?? 'Intellivia HQ',
    role,
    canApprovePosts: roleHasPermission(role, 'social:approve'),
    canManageAds: roleHasPermission(role, 'ads:manage'),
    canReadAds: roleHasPermission(role, 'ads:read'),
    canReadInbox: roleHasPermission(role, 'inbox:read'),
    canReplyInbox: roleHasPermission(role, 'inbox:reply'),
    canManageJourneys: roleHasPermission(role, 'journeys:manage'),
    canManageFunnels: roleHasPermission(role, 'funnels:manage'),
    canManageSeo: roleHasPermission(role, 'seo:manage'),
    canReadAnalytics: roleHasPermission(role, 'analytics:read'),
    canManageIntegrations: roleHasPermission(role, 'integrations:manage'),
    canManageBilling: roleHasPermission(role, 'billing:manage'),
    postState,
    regulationProfile: getRegulationProfile(country),
    supportedCountries: TARGET_COUNTRIES,
    supportedRoles: WORKSPACE_ROLES,
    publicationStates: PUBLICATION_STATES,
    inboxChannels: INBOX_CHANNELS,
    attributionModels: ATTRIBUTION_MODELS,
  };
}

export default function App(props: MobileShellProps = {}): MobileWorkspaceContractSnapshot {
  return buildMobileShellSnapshot(props);
}
