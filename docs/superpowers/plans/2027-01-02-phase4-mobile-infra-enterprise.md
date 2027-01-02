# Phase 4: Full Mobile App, Dedicated AWS Cluster & Enterprise Scale Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver the complete Phase 4 Enterprise Release across `@intellivia/shared`, `apps/api`, `apps/worker`, `apps/mobile`, and `infra/`: full team-facing Expo mobile workflows backed by real `expo_push` delivery, optional 2-way Gmail/Microsoft 365 OAuth mailbox sync, multi-region MongoDB `dataRegion` routing, Stripe Connect / Razorpay Route agency split-billing, and dedicated AWS cluster + zero-downtime cutover tooling.

**Architecture:** Extends the existing Turborepo modular monolith without touching Bharat Properties CRM repos. Dedicated Phase 4 wiring lives in `apps/api/src/config/server-phase4-wiring.ts` so existing composition files stay under the 380-line cap, while `apps/mobile` consumes `@intellivia/shared` contracts directly alongside modular screen controllers, session/RBAC guards, and push registration. Production container/Terraform manifests and cutover preflight checks isolate `DEPLOYMENT_MODE=dedicated` scaling from the shared 1.9 GiB Lightsail budget.

**Tech Stack:** TypeScript 5.7, Turborepo + pnpm 9, Node.js 20, Fastify 5, Mongoose 8, BullMQ + ioredis, Zod, Vitest, Docker multi-stage Alpine images, Terraform AWS ECS/ElastiCache templates.

**Spec:** `docs/superpowers/specs/2027-01-01-intelliviaai-360-marketing-saas-design.md` (§3, §6.7, §7 Phase 4)

## Global Constraints

- **Complete isolation from Bharat Properties CRM:** Zero shared code, DB URIs, secrets, or files with `bharat-properties-crm`, `bharatpropertiesWebsite`, or `mobile-crm-repo`.
- **Lightsail `1.9 GiB` backward safety:** `DEPLOYMENT_MODE=shared` still caps `WORKER_CONCURRENCY <= 2` and combined `apps/api` + `apps/worker` baseline RSS `<= 250 MB` (`--max-old-space-size=128` each); `DEPLOYMENT_MODE=dedicated` unlocks worker scaling (`> 2` up to `64`).
- **Strict `expo_push` vs `web_push` separation:** `expo_push` (`INTERNAL_MOBILE_PUSH_PROVIDER`) MUST NEVER be accepted inside `WorkspaceIntegration` or used for customer marketing blasts; it is restricted to internal team alerts on verified workspace members via `MobileDeviceTokenModel`.
- **Zero `simulated_success` fakes:** Live external HTTP calls (Expo Push API, Gmail REST API, Microsoft Graph, Stripe Connect, Razorpay Route) propagate honest upstream failures (`502`/`504`) with `AbortSignal.timeout(15_000)` and handle permanent token revocation (`DeviceNotRegistered`, `401` OAuth invalidation) by marking honest DB error/revoked states.
- **Tenant & data residency isolation:** Every new workspace-scoped Mongo model attaches `tenantPlugin`; 2-way mailbox sync tokens are AES-256-GCM encrypted at rest via `vault-crypto.ts`; `Organization.dataRegion` (`uk-eu`, `us-ca`, `ap-au`, `in`) fails closed under `DATA_REGION_STRICT=true` if the regional Mongo URI is missing.
- **Integer minor-unit billing precision & global tax integrity:** Agency split fees (`splitAgencyFeeMinor`) use integer basis-point arithmetic (`platformFeeBps`, `merchantMinor + platformFeeMinor === totalAmountMinor`) alongside global Stripe Tax and India 18% GST/SAC compliance.
- **Modular file caps & CI parity:** `< 380` lines in all new/modified `apps/api/src` and `apps/worker/src` `.ts` files; `< 300` lines in `apps/web/src` and `apps/mobile/src` `.ts`/`.tsx` files; zero Node `>= 20.19`/`>= 22` dependencies (`ci.yml` runs Node 20).

## Review Focus

1. **Stale / unregistered Expo push tokens causing repeated delivery loops:** `Expo Push` returns `details.error === 'DeviceNotRegistered'` inside HTTP 200 ticket payloads (`data[].status === 'error'`). Verify Task 2 transitions matching `MobileDeviceToken` documents to `DEVICE_NOT_REGISTERED` (instead of treating HTTP 200 as success or leaving dead tokens `ACTIVE`).
2. **Duplicate message ingestion during Gmail / M365 2-way OAuth polling:** Mailbox sync retries or overlapping worker polls for the same Gmail `messageId` or M365 `id` must deduplicate cleanly on `externalMessageId` in `InboxThreadModel` without inflating `unreadCount` or re-firing `expo_push` team alerts (tested in Task 4).
3. **Unauthorized `expo_push` channel registration or cross-workspace token hijack in `apps/mobile`:** A user submitting `POST /api/v1/mobile/devices/register` for a token already registered to another user/workspace must not leak cross-tenant notifications; token registration must bind `auth.userId` + `auth.workspaceId` and upsert safely only within scoped keys (tested in Task 2).
4. **Integer rounding drift & invalid fee bounds on Agency Split Billing:** Passing extreme amounts (e.g., `1` minor unit or odd `999` paise with `platformFeeBps = 333` or `> 5000` bounds) to Stripe Connect / Razorpay Route must never lose or invent 1 minor unit (`merchantMinor + platformFeeMinor === totalAmountMinor`), and negative/unbounded `platformFeeBps` must fail schema validation (tested in Tasks 1 & 5).
5. **Rapid workspace switching & RBAC mismatch in Mobile Screens (`CREATOR` vs `APPROVER` vs `ANALYST_READONLY`):** Switching active workspaces in `apps/mobile` while a Home Command / Approvals / Ads request is in flight must abort/discard stale workspace state (`AbortController` / request sequence guard) and gate Approve/Publish/Pause actions strictly by `@intellivia/shared` `roleHasPermission` (tested in Task 3).

---

### Task 1: Shared Phase 4 Contracts & Financial Split Math (`@intellivia/shared`)

**Files:**
- Create: `packages/shared/src/schemas/phase4.ts`
- Modify: `packages/shared/src/index.ts`
- Test: `packages/shared/tests/contracts.test.ts`

**Interfaces:**
- Consumes: `DataRegionSchema`, `SupportedCurrencySchema`, `WORKSPACE_ROLES`, `roleHasPermission` from `packages/shared/src/constants/markets.ts`.
- Produces:
  - `MOBILE_ALERT_CATEGORIES`, `MobileAlertCategorySchema`, `ExpoPushTokenSchema`, `MobilePushRegisterSchema`, `MobilePushDispatchSchema`
  - `MAILBOX_PROVIDERS`, `MailboxProviderSchema`, `MailboxConnectSchema`, `MailboxSyncTriggerSchema`
  - `REGION_RESIDENCY_PROFILES` (`Record<DataRegion, { cloudRegion: string; residencyNote: string; timezoneDefault: string }>`)
  - `AGENCY_PAYOUT_PROVIDERS`, `AgencyPayoutProviderSchema`, `AgencyConnectedAccountCreateSchema`, `AgencySplitCheckoutSchema`, `splitAgencyFeeMinor(totalAmountMinor: number, platformFeeBps: number): { platformFeeMinor: number; merchantNetMinor: number }`

- [ ] **Step 1: Write failing tests in `packages/shared/tests/contracts.test.ts`**
  Assert:
  - `ExpoPushTokenSchema` accepts `ExponentPushToken[abc123_XYZ-]` and `ExpoPushToken[token_1]` while rejecting `fcm:...`, `https://...`, and CRLF/whitespace tokens.
  - `MobilePushRegisterSchema` rejects invalid `platform` and unknown alert categories.
  - `MailboxConnectSchema` validates `gmail_oauth` and `m365_oauth` with encrypted/OAuth auth code + redirect URI (`https:` or custom app scheme blocked against `javascript:`/`data:`).
  - `splitAgencyFeeMinor(999, 333)` and `splitAgencyFeeMinor(1, 500)` conserve total minor units (`platformFeeMinor + merchantNetMinor === totalAmountMinor`) and throw on negative totals or `platformFeeBps < 0 || platformFeeBps > 5000`.
  - `REGION_RESIDENCY_PROFILES` covers all 4 `DATA_REGIONS` (`uk-eu`, `us-ca`, `ap-au`, `in`).

- [ ] **Step 2: Run test to confirm RED**
  Run: `pnpm --filter @intellivia/shared test -- tests/contracts.test.ts`
  Expected: FAIL (`Cannot find module '../src/schemas/phase4.js'` or missing exports).

- [ ] **Step 3: Implement `packages/shared/src/schemas/phase4.ts` and export from `packages/shared/src/index.ts`**
  Implement all schemas, integer `Math.round((totalAmountMinor * platformFeeBps) / 10_000)` clamping `[0, totalAmountMinor]` so remainder stays exact, and residency metadata map.

- [ ] **Step 4: Run `pnpm --filter @intellivia/shared build && pnpm --filter @intellivia/shared test && pnpm --filter @intellivia/shared typecheck && pnpm --filter @intellivia/shared lint`**
  Expected: PASS (exit 0, zero warnings).

- [ ] **Step 5: Commit**
  ```bash
  git add packages/shared/src/schemas/phase4.ts packages/shared/src/index.ts packages/shared/tests/contracts.test.ts
  git commit -m "feat(shared): add Phase 4 mobile push, mailbox OAuth, data residency, and agency split-billing contracts"
  ```

---

### Task 2: Internal Team `expo_push` Service, Device Token Registry, Inbox Hook Wiring & Mobile Home Command API (`apps/api`)

**Files:**
- Create: `apps/api/src/models/mobile-device-token.model.ts`
- Create: `apps/api/src/modules/mobile-push/mobile-push.types.ts`
- Create: `apps/api/src/modules/mobile-push/mobile-push.client.ts`
- Create: `apps/api/src/modules/mobile-push/mobile-push.store.ts`
- Create: `apps/api/src/modules/mobile-push/mobile-push.memory-store.ts`
- Create: `apps/api/src/modules/mobile-push/mobile-push.service.ts`
- Create: `apps/api/src/modules/mobile-push/mobile-push.routes.ts`
- Create: `apps/api/src/config/server-phase4-wiring.ts`
- Modify: `apps/api/src/config/server-wiring.ts`, `apps/api/src/app.ts`, `apps/api/src/server.ts`, `apps/api/tests/helpers/composition-deps.ts`
- Test: `apps/api/tests/mobile-expo-push.test.ts`

**Interfaces:**
- Consumes: `ExpoPushTokenSchema`, `MobilePushRegisterSchema`, `MobilePushDispatchSchema` from `@intellivia/shared`; Phase 2/3 stores (`AdCampaign`, `AdMetricsDaily`, `ScheduledPost` / `ContentItem`, `InboxThread`) for Home Command briefing metrics; Phase 3 `InboxService` (`notifyTeamPush?: (alert: TeamInboxPushAlert) => Promise<void>`).
- Produces:
  - `MobilePushService`: `registerDevice(...)`, `revokeDevice(...)`, `dispatchWorkspaceAlert(...)`, `notifyInboxTeamAlert(alert: TeamInboxPushAlert)`, `getMobileHomeCommand(...)`.
  - Routes:
    - `POST /api/v1/mobile/devices/register` (`workspace:read`, binds authenticated `userId` + `workspaceId`)
    - `DELETE /api/v1/mobile/devices/:id` (`workspace:read`, enforces caller ownership `userId === auth.userId` unless `workspace:manage`)
    - `GET /api/v1/mobile/home-command` (`workspace:read`, returns SLA count, pending approvals count, active spend/ROAS summary, and deterministic daily AI briefing flag)
    - `POST /api/v1/mobile/alerts/dispatch` (`workspace:manage`)
  - Wires `mobilePushService.notifyInboxTeamAlert` into `createInboxService` via `server-phase4-wiring.ts` + `server.ts`.

- [ ] **Step 1: Write failing tests in `apps/api/tests/mobile-expo-push.test.ts`**
  Cover:
  - `MobileDeviceTokenModel` attaches `tenantPlugin` and rejects unscoped queries (`MissingTenantScopeError`).
  - `POST /api/v1/mobile/devices/register` rejects invalid Expo tokens (`400`), binds `auth.userId` + `workspaceId`, and rejects cross-workspace hijacking of another user's token unless the authenticated user matches.
  - `ExpoPushClient` handles real HTTP 200 tickets where one ticket returns `{ status: 'error', details: { error: 'DeviceNotRegistered' } }` by updating that token's status to `'DEVICE_NOT_REGISTERED'` (Review Focus #1), and wraps timeouts/network errors as `502`/`504` (`AbortSignal.timeout(15_000)`).
  - `GET /api/v1/mobile/home-command` returns workspace-scoped approvals count, inbox SLA breach count, and ad spend pacing without cross-tenant leakage.
  - `notifyInboxTeamAlert` delivers `expo_push` alerts to subscribed workspace agents and integrates cleanly when called from `InboxService` webhook ingestion.

- [ ] **Step 2: Run test to confirm RED**
  Run: `pnpm --filter @intellivia/api exec vitest run tests/mobile-expo-push.test.ts`
  Expected: FAIL (`mobile-device-token.model.js` not found).

- [ ] **Step 3: Implement model, Expo Push HTTP client, stores, service, routes, and `server-phase4-wiring.ts`**
  Keep every `.ts` file under `apps/api/src` strictly `< 380` lines. Verify `INTERNAL_MOBILE_PUSH_PROVIDER` (`expo_push`) remains strictly forbidden in `WorkspaceIntegration`.

- [ ] **Step 4: Run `pnpm --filter @intellivia/api test && pnpm --filter @intellivia/api typecheck && pnpm --filter @intellivia/api lint && pnpm --filter @intellivia/api build`**
  Expected: PASS (exit 0).

- [ ] **Step 5: Commit**
  ```bash
  git add apps/api/src/models/mobile-device-token.model.ts apps/api/src/modules/mobile-push apps/api/src/config/server-phase4-wiring.ts apps/api/src/config/server-wiring.ts apps/api/src/app.ts apps/api/src/server.ts apps/api/tests/helpers/composition-deps.ts apps/api/tests/mobile-expo-push.test.ts
  git commit -m "feat(api): add MobileDeviceToken, Expo team push dispatcher, and Mobile Home Command API"
  ```

---

### Task 3: Full `apps/mobile` Expo Companion App (`Home`, `Approvals`, `Quick Studio`, `Inbox`, `Campaigns & Ads`)

**Files:**
- Modify: `apps/mobile/app.json`, `apps/mobile/src/App.tsx`, `apps/mobile/tests/contract-smoke.test.ts`
- Create: `apps/mobile/src/lib/mobile-api.ts`
- Create: `apps/mobile/src/lib/mobile-state.ts`
- Create: `apps/mobile/src/screens/home-command.screen.ts`
- Create: `apps/mobile/src/screens/approvals-queue.screen.ts`
- Create: `apps/mobile/src/screens/quick-studio.screen.ts`
- Create: `apps/mobile/src/screens/mobile-inbox.screen.ts`
- Create: `apps/mobile/src/screens/campaigns-control.screen.ts`
- Test: `apps/mobile/tests/mobile-workflows.test.ts`

**Interfaces:**
- Consumes: `MobileWorkspaceContractSnapshot` + `@intellivia/shared` (`ExpoPushTokenSchema`, `roleHasPermission`, `getRegulationProfile`, `INBOX_CHANNELS`, `ATTRIBUTION_MODELS`); Phase 1–4 API endpoints (`/api/v1/mobile/home-command`, `/api/v1/mobile/devices/register`, `/api/v1/social/posts`, `/api/v1/social/posts/:id/approve`, `/api/v1/ai/copy`, `/api/v1/media/presign`, `/api/v1/inbox/threads`, `/api/v1/inbox/threads/:id/reply`, `/api/v1/inbox/threads/:id/ai-draft`, `/api/v1/ads/campaigns`, `/api/v1/ads/campaigns/:id/pause|resume`).
- Produces:
  - `MobileApiClient` (`AbortController` cancellation support, 401 `/api/v1/auth/refresh` single-retry, `Authorization: Bearer` + `X-Workspace-Id` headers).
  - 5 modular mobile screen controllers/renderers (< 300 lines each): Home Command + SLA/ROAS alerts, 1-Tap Approval Queue (approve/edit/reject gated on `social:approve`), Mobile Quick Studio (camera/gallery media presign + `BrandKit` template + localized AI caption + instant publish/schedule gated on `social:draft`/`social:publish`), Unified Inbox (1-tap AI draft + reply + internal note gated on `inbox:read`/`inbox:reply`), and Campaign & Ads Control (broadcasts + pause/resume gated on `ads:manage`).
  - `apps/mobile/app.json` updated with Expo push & camera/media permissions metadata (`"phase": "phase4-full-mobile"`).

- [ ] **Step 1: Write failing tests in `apps/mobile/tests/mobile-workflows.test.ts`**
  Cover:
  - RBAC enforcement across `CREATOR`, `APPROVER`, `INBOX_AGENT`, `MARKETING_MANAGER`, `ANALYST_READONLY` (Review Focus #5: `CREATOR` cannot approve posts or pause ads; `ANALYST_READONLY` is read-only across approvals/inbox/ads).
  - Rapid workspace switching aborts prior `AbortController` signal and discards stale responses so old workspace approvals/threads never overwrite the active workspace (Review Focus #5).
  - 1-Tap Approval approves/rejects posts; Quick Studio generates AI copy with EU AI Act `isAiGenerated: true`, preserves `BrandKit` binding, and uploads/schedules cleanly; Unified Inbox fetches `ai-draft` and submits reply/internal note; Campaign Control pauses/resumes live ad campaigns; `MobileApiClient` refreshes expired JWT once via `/api/v1/auth/refresh`.
  - Keep every file under `apps/mobile/src` strictly `< 300` lines and zero native-binary dependencies that break Node 20 CI.

- [ ] **Step 2: Run test to confirm RED**
  Run: `pnpm --filter @intellivia/mobile test`
  Expected: FAIL (`mobile-api.js` / screens not found).

- [ ] **Step 3: Implement `mobile-api.ts`, `mobile-state.ts`, 5 modular screen modules, `App.tsx`, and `app.json`**
  Verify line counts (`< 300` lines per file in `apps/mobile/src`).

- [ ] **Step 4: Run `pnpm --filter @intellivia/mobile test && pnpm --filter @intellivia/mobile typecheck && pnpm --filter @intellivia/mobile lint && pnpm --filter @intellivia/mobile build`**
  Expected: PASS (exit 0).

- [ ] **Step 5: Commit**
  ```bash
  git add apps/mobile/app.json apps/mobile/src apps/mobile/tests
  git commit -m "feat(mobile): build full Phase 4 Expo mobile workflow screens, API transport, and RBAC tests"
  ```

---

### Task 4: Enterprise Add-Ons — 2-Way Gmail / Microsoft 365 OAuth Mailbox Sync & Multi-Region `dataRegion` Router (`apps/api` + `apps/worker`)

**Files:**
- Create: `apps/api/src/models/mailbox-connection.model.ts`
- Create: `apps/api/src/modules/mailbox-sync/mailbox-sync.types.ts`
- Create: `apps/api/src/modules/mailbox-sync/mailbox-sync.providers.ts`
- Create: `apps/api/src/modules/mailbox-sync/mailbox-sync.store.ts`
- Create: `apps/api/src/modules/mailbox-sync/mailbox-sync.memory-store.ts`
- Create: `apps/api/src/modules/mailbox-sync/mailbox-sync.service.ts`
- Create: `apps/api/src/modules/mailbox-sync/mailbox-sync.routes.ts`
- Create: `apps/api/src/modules/residency/region-router.ts`
- Create: `apps/worker/src/queues/mailbox-sync.worker.ts`
- Modify: `apps/api/src/worker-phase3-runtime.ts`, `apps/api/src/config/server-phase4-wiring.ts`, `apps/api/src/config/env.ts`, `apps/api/src/app.ts`, `apps/api/src/server.ts`, `apps/worker/src/poller/outbox-poller.ts`, `apps/worker/src/index.ts`, `apps/api/tests/helpers/composition-deps.ts`
- Test: `apps/api/tests/mailbox-sync-residency.test.ts`
- Test: `apps/worker/tests/mailbox-sync-worker.test.ts`

**Interfaces:**
- Consumes: `MailboxConnectSchema`, `MailboxSyncTriggerSchema`, `DataRegionSchema`, `REGION_RESIDENCY_PROFILES` from `@intellivia/shared`; `encryptSecret` / `decryptSecret` from `apps/api/src/modules/integrations/vault-crypto.ts`; `InboxStore.appendInboundMessage` / `InboxService` for thread ingestion; `OutboxPoller` (`'mailbox.sync.due'` -> `'mailbox-sync'`).
- Produces:
  - `POST /api/v1/inbox/mailboxes/connect` (`integrations:manage`), `GET /api/v1/inbox/mailboxes` (`inbox:read`), `POST /api/v1/inbox/mailboxes/:id/sync` (`inbox:reply`).
  - `GET /api/v1/workspace/residency` (`workspace:read`) backed by `RegionConnectionRouter`: maps `Organization.dataRegion` to regional Atlas URIs (`MONGODB_URI_UK_EU`, `MONGODB_URI_US_CA`, `MONGODB_URI_AP_AU`, `MONGODB_URI_IN`), falling back cleanly in single-cluster dev/staging and failing closed (`503 REGION_URI_UNCONFIGURED`) when `DATA_REGION_STRICT=true`.
  - Worker `mailbox-sync` queue with bounded 3-attempt exponential retries + cursor persistence + deduplication on `externalMessageId` (Review Focus #2).

- [ ] **Step 1: Write failing tests in `apps/api/tests/mailbox-sync-residency.test.ts` and `apps/worker/tests/mailbox-sync-worker.test.ts`**
  Cover:
  - `MailboxConnectionModel` enforces `tenantPlugin` and stores encrypted OAuth refresh/access tokens via `vault-crypto.ts` (plaintext tokens never stored or returned in API responses).
  - Gmail / M365 provider fetch uses `AbortSignal.timeout(15_000)` and refreshes expired access tokens before polling delta messages; OAuth revocation marks connection `'NEEDS_REAUTH'` instead of faking success.
  - Overlapping/duplicate mailbox sync runs deduplicate on `externalMessageId` without duplicating inbox messages or re-firing `notifyTeamPush` (Review Focus #2).
  - `RegionConnectionRouter` resolves all 4 `DataRegion` targets (`uk-eu`, `us-ca`, `ap-au`, `in`) and fails closed when `DATA_REGION_STRICT=true` with missing regional URI.

- [ ] **Step 2: Run tests to confirm RED**
  Run: `pnpm --filter @intellivia/api exec vitest run tests/mailbox-sync-residency.test.ts ; pnpm --filter @intellivia/worker exec vitest run tests/mailbox-sync-worker.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement mailbox model/providers/stores/service/routes, `RegionConnectionRouter`, worker queue & outbox mapping**
  Keep every `.ts` file under `apps/api/src` and `apps/worker/src` strictly `< 380` lines (split worker runtime helper cleanly into `apps/api/src/worker-phase4-runtime.ts` if `worker-phase3-runtime.ts` approaches 380 lines!).

- [ ] **Step 4: Run `pnpm --filter @intellivia/api test typecheck lint build && pnpm --filter @intellivia/worker test typecheck lint build`**
  Expected: PASS (exit 0).

- [ ] **Step 5: Commit**
  ```bash
  git add apps/api/src/models/mailbox-connection.model.ts apps/api/src/modules/mailbox-sync apps/api/src/modules/residency apps/api/src/worker-* apps/api/src/config apps/api/src/app.ts apps/api/src/server.ts apps/api/tests apps/worker/src apps/worker/tests
  git commit -m "feat(enterprise): add 2-way Gmail/M365 OAuth mailbox sync worker and multi-region dataRegion router"
  ```

---

### Task 5: Agency Pass-Through & Split Billing (`Stripe Connect` + `Razorpay Route`) (`apps/api`)

**Files:**
- Create: `apps/api/src/models/agency-payout-account.model.ts`
- Create: `apps/api/src/modules/billing/agency-split.types.ts`
- Create: `apps/api/src/modules/billing/agency-split.providers.ts`
- Create: `apps/api/src/modules/billing/agency-split.store.ts`
- Create: `apps/api/src/modules/billing/agency-split.memory-store.ts`
- Create: `apps/api/src/modules/billing/agency-split.service.ts`
- Create: `apps/api/src/modules/billing/agency-split.routes.ts`
- Modify: `apps/api/src/config/server-phase4-wiring.ts`, `apps/api/src/app.ts`, `apps/api/src/server.ts`, `apps/api/tests/helpers/composition-deps.ts`
- Test: `apps/api/tests/agency-split-billing.test.ts`

**Interfaces:**
- Consumes: `AgencyConnectedAccountCreateSchema`, `AgencySplitCheckoutSchema`, `splitAgencyFeeMinor` from `@intellivia/shared`; `buildIndiaGstInvoiceSummary`, `resolvePlanQuote` from `apps/api/src/modules/billing/gst-invoice.ts` & `billing.providers.ts`.
- Produces:
  - `POST /api/v1/billing/agency-accounts` (`billing:manage`), `GET /api/v1/billing/agency-accounts` (`billing:read`), `POST /api/v1/billing/agency-split-checkout` (`billing:manage`).
  - Stripe Connect (`stripe_connect` for `GBP/USD/EUR/CAD/AUD/NZD` + Stripe Tax automatic tax + `payment_intent_data[application_fee_amount]` + `transfer_data[destination]`) and Razorpay Route (`razorpay_route` for India `INR` + 18% GST SAC summary + `transfers: [{ account, amount: merchantNetMinor, currency: 'INR' }]`), failing closed when connected account is not `ACTIVE` or provider secrets are unconfigured (`503`).

- [ ] **Step 1: Write failing tests in `apps/api/tests/agency-split-billing.test.ts`**
  Cover:
  - `AgencyPayoutAccountModel` enforces `tenantPlugin` and rejects unscoped queries.
  - RBAC: `ANALYST_READONLY` and `CREATOR` denied `billing:manage` (`403`); `ORG_OWNER` allowed.
  - Stripe Connect checkout computes exact integer `platformFeeMinor` + `merchantNetMinor` (`sum === totalAmountMinor` on odd amounts — Review Focus #4) and sends real Stripe form-encoded params (`application_fee_amount`, `transfer_data[destination]`, `automatic_tax[enabled]=true`); fails closed if account is `'PENDING_KYC'` or Stripe secret unset.
  - Razorpay Route India (`INR`) checkout includes 18% GST (`INDIA_SAAS_SAC_CODE` `998314`) and sends exact `transfers[0].amount === merchantNetMinor`.
  - Timeout/network errors wrap cleanly as `502`/`504` (`AbortSignal.timeout(15_000)`).

- [ ] **Step 2: Run test to confirm RED**
  Run: `pnpm --filter @intellivia/api exec vitest run tests/agency-split-billing.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement model, Stripe Connect / Razorpay Route clients, stores, service, routes, and wiring**
  Keep every `.ts` file `< 380` lines.

- [ ] **Step 4: Run `pnpm --filter @intellivia/api test typecheck lint build`**
  Expected: PASS (exit 0).

- [ ] **Step 5: Commit**
  ```bash
  git add apps/api/src/models/agency-payout-account.model.ts apps/api/src/modules/billing/agency-split* apps/api/src/config/server-phase4-wiring.ts apps/api/src/app.ts apps/api/src/server.ts apps/api/tests/helpers/composition-deps.ts apps/api/tests/agency-split-billing.test.ts
  git commit -m "feat(billing): add Stripe Connect and Razorpay Route agency split-billing with integer minor-unit conservation"
  ```

---

### Task 6: Dedicated AWS Cluster Infra, Zero-Downtime Cutover Preflight & Hardening (`infra/` + Final Monorepo Verification)

**Files:**
- Create: `infra/docker/Dockerfile.api`
- Create: `infra/docker/Dockerfile.worker`
- Create: `infra/aws/terraform/variables.tf`
- Create: `infra/aws/terraform/main.tf`
- Create: `infra/aws/terraform/ecs-cluster.tf`
- Create: `infra/aws/terraform/redis-elasticache.tf`
- Create: `infra/aws/terraform/alb-nginx.tf`
- Create: `infra/scripts/cutover-verify.mjs` (or `.ts` runnable under Node 20)
- Create: `docs/runbooks/phase4-aws-cutover-and-hardening.md`
- Test: `apps/api/tests/phase4-infra-cutover.test.ts`

**Interfaces:**
- Consumes: `parseApiEnv`, `assertRedisNoEviction`, `parseRegionUris` (`uk-eu`, `us-ca`, `ap-au`, `in`) from `apps/api`.
- Produces:
  - Production multi-stage Node 20 Alpine Dockerfiles for `apps/api` and `apps/worker` running non-root with healthchecks and configurable `NODE_OPTIONS` (`--max-old-space-size=128` in `shared`, `512`+ in `dedicated`).
  - Terraform AWS ECS Fargate + ElastiCache Redis (`maxmemory-policy = noeviction`) + ALB routing (`api.intelliviaai.com`) + multi-region Atlas URI variables.
  - Runnable preflight cutover verification (`validateDedicatedCutoverConfig` testable function + CLI `infra/scripts/cutover-verify.mjs`) and operational runbook covering zero-downtime migration from Lightsail, load test thresholds, and GDPR/DPDP erasure audit checklist.

- [ ] **Step 1: Write failing tests in `apps/api/tests/phase4-infra-cutover.test.ts`**
  Cover:
  - `parseApiEnv` permits `DEPLOYMENT_MODE='dedicated'` with `WORKER_CONCURRENCY=16`, while rejecting `DEPLOYMENT_MODE='shared'` with `WORKER_CONCURRENCY > 2`.
  - Dockerfiles, Terraform files (`ecs-cluster.tf`, `redis-elasticache.tf` with `noeviction`), cutover script, and runbook exist cleanly and pass structural/config checks (non-root user in Dockerfiles, `noeviction` parameter in Redis Terraform, zero Lightsail OOM regression).

- [ ] **Step 2: Run test to confirm RED**
  Run: `pnpm --filter @intellivia/api exec vitest run tests/phase4-infra-cutover.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Author `infra/docker/*`, `infra/aws/terraform/*`, `infra/scripts/cutover-verify.mjs`, and `docs/runbooks/phase4-aws-cutover-and-hardening.md`**

- [ ] **Step 4: Run Full Monorepo Verification & Lightsail Memory Regression Gate**
  Run:
  ```bash
  pnpm turbo test typecheck lint build --force && \
  NODE_OPTIONS='--max-old-space-size=128' node -e 'import("./apps/api/dist/server.js").then(()=>{console.log("API_RSS_MB",(process.memoryUsage().rss/1048576).toFixed(2));process.exit(0)})' && \
  NODE_OPTIONS='--max-old-space-size=128' node -e 'import("./apps/worker/dist/index.js").then(()=>{console.log("WORKER_RSS_MB",(process.memoryUsage().rss/1048576).toFixed(2));process.exit(0)})'
  ```
  Verify: All 20+ Turborepo tasks pass with exit 0, zero warnings, combined API + Worker dry-boot RSS `<= 250 MB` in 128 MB shared cap, all Phase 4 `apps/api/src` & `apps/worker/src` files `< 380` lines, and all `apps/mobile/src` files `< 300` lines.

- [ ] **Step 5: Commit**
  ```bash
  git add infra docs/runbooks/phase4-aws-cutover-and-hardening.md apps/api/tests/phase4-infra-cutover.test.ts
  git commit -m "feat(infra): add dedicated AWS ECS/ElastiCache Terraform, Dockerfiles, and zero-downtime cutover preflight"
  ```
