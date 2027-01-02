export const MOBILE_PACKAGE_NAME = '@intellivia/mobile';

export {
  default as MobileApp,
  buildMobileShellSnapshot,
  createMobileWorkspaceModules,
  type MobileShellProps,
  type MobileWorkspaceContractSnapshot,
} from './App.js';

export * from './lib/mobile-api.js';
export * from './lib/mobile-state.js';
export * from './screens/home-command.screen.js';
export * from './screens/approvals-queue.screen.js';
export * from './screens/quick-studio.screen.js';
export * from './screens/mobile-inbox.screen.js';
export * from './screens/campaigns-control.screen.js';
