# IntelliviaAI 360° Marketing OS — Phase 2 (Paid Ads Engine, Video Studio & Conversions API) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver Phase 2 of IntelliviaAI Social Studio — unified Paid Ads Management (`Meta Ads`, `Google Ads`, `LinkedIn Ads`), hourly ad metrics & gated X analytics sync, closed-loop server-side **Meta CAPI** & **Google Enhanced Conversions**, **Runway `seedance2_5`** Image-to-Video + multi-format (`9:16`, `4:5`, `1:1`, `16:9`) studio + **TikTok**/**Pinterest** organic adapters — plus the Phase 1 carryover `saveDeliveryReceipt` `receiptId` lookup fix.

**Architecture:** Extends the merged Phase 1 Turborepo (`@intellivia/shared`, `@intellivia/api`, `@intellivia/worker`, `@intellivia/web`, `@intellivia/mobile`) with fail-closed `tenantPlugin` models, SHA-256 PII normalization for CAPI/Enhanced Conversions, strict separation between paid ad account spend (billed on client's Meta/Google/LinkedIn Ad Account) and platform `CreditLedger` credits (used for Runway video / AI generation), Transactional Outbox + repeatable BullMQ hourly sync, and Vercel Edge offloaded multi-ratio rendering. All API routes remain backwards-compatible with `api.intelliviaai.com`.

**Tech Stack:** TypeScript 5.9, Node >= 20 LTS (`--max-old-space-size=128`), Fastify 5, Mongoose 8.9.7 + MongoDB Atlas, BullMQ + Redis DB `2` (`noeviction`), Next.js 15 App Router + `@vercel/og`, Vitest 2.1.

**Spec:** [2027-01-01-intelliviaai-360-marketing-saas-design.md](../specs/2027-01-01-intelliviaai-360-marketing-saas-design.md) (§4, §6.2, §6.5–6.6, §7 Phase 2)

## Global Constraints

- Stay strictly within `1.9 GiB` Lightsail host envelope: combined `api` + `worker` baseline RSS `<= 250 MB` (`--max-old-space-size=128` each, `WORKER_CONCURRENCY <= 2`, zero heavy image/video binary buffers in API/worker RAM).
- Paid Ad Spend **always** bills directly to the client's Meta/Google/LinkedIn Ad Account — never deduct ad spend from IntelliviaAI `CreditLedger`.
- AI/Video Studio (`Runway seedance2_5`) uses **Hybrid CreditLedger + BYOK (`runway` in `WorkspaceIntegration`)** and records `isAiGenerated: true` + `provider` + `costCredits` asset provenance for EU AI Act transparency.
- Fail closed on tenant scope (`tenantPlugin`), RBAC (`ads:read`, `ads:manage`, `analytics:read`, `ai:generate`, `social:publish`), X analytics gating (`X Basic+ tier` or BYO X credentials), and `CountryRegulationProfile` currencies (`GBP`, `USD`, `EUR`, `CAD`, `AUD`, `NZD`, `INR`).
- Keep files modular and readable: target `< 380` lines in API/worker files and `< 300` lines in `apps/web`. Never mock external provider success (`simulated_success`) and never log raw PII before SHA-256 hashing.
- Node >= 20.11 LTS lockfile safety: no dependency requiring `node >= 20.19` or `>= 22`, and zero overlap/reuse with `bharat-properties-crm`, `bharatpropertiesWebsite`, or `mobile-crm-repo`.

## Review Focus

1. **`saveDeliveryReceipt` `receiptId` Lookup on Outbox Messages:** When `OutboxPoller` dispatches `messaging.dispatch.requested`, `job.idempotencyKey` is overwritten by `event.idempotencyKey`, so `saveDeliveryReceipt` MUST match `{ _id: receipt.receiptId, workspaceId }` first when `receipt.receiptId` is a valid ObjectId (instead of upserting a duplicate row).
2. **Ad Account Spend Boundary vs `CreditLedger`:** `AdsService` must validate positive integer minor-unit `dailyBudgetMinor` / `maxCpaMinor` caps and enforce paid-ad credentials on the workspace's client ad account (`meta_ads` / `google_ads` / `linkedin_ads`), never touching `Organization.creditBalance`.
3. **PII Hashing & Idempotency in Conversions (`Meta CAPI` & `Google Enhanced Conversions`):** Email, phone, first name, and last name MUST be trimmed, lowercased (E.164 digits-only for phone), and SHA-256 hashed (`em`, `ph`, `fn`, `ln`) before hitting outbox payloads logs or external APIs; duplicate `(workspaceId, idempotencyKey)` conversion webhooks must not double-fire CAPI.
4. **Gated `X` Analytics Tier Enforcement:** Fetching X post analytics with free-tier `appTier` (`free`) must fail closed with `403 X_BASIC_TIER_REQUIRED` unless `authMode === 'byo_app_credentials'` or `metadata.xApiTier` is `'basic'` / `'pro'` / `'enterprise'`.
5. **Runway `seedance2_5` Credit Settlement & Refund:** Failed preflight or Runway 4xx/5xx submission before remote `taskId` confirmation must refund reserved platform credits; once remote `taskId` is accepted, settle credits and return `queued`/`processing` status truthfully rather than blocking API threads or marking completed early.

---

### Task 1: Shared Phase 2 Contracts (`@intellivia/shared`) & Phase 1 `saveDeliveryReceipt` Fix

**Files:**
- Modify: `packages/shared/src/constants/markets.ts`
- Create: `packages/shared/src/schemas/ads.ts`
- Modify: `packages/shared/src/schemas/social.ts`
- Modify: `packages/shared/src/index.ts`
- Modify: `apps/api/src/worker-runtime.ts:302-329`
- Test: `packages/shared/tests/contracts.test.ts`
- Test: `apps/api/tests/worker-runtime.test.ts`

**Interfaces:**
- Produces in `@intellivia/shared`:
  - `AD_PLATFORMS`, `CAMPAIGN_OBJECTIVES`, `AD_CAMPAIGN_STATUSES`, `CONVERSION_SOURCES`
  - `AdCampaignCreateSchema`, `BoostPostSchema`, `AdCampaignStatusPatchSchema`, `ConversionEventCreateSchema`, `RunwayVideoRequestSchema`, `MultiRatioCreativeSchema`
  - RBAC permissions `'ads:manage'`, `'ads:read'` added to `PERMISSIONS` and granted appropriately in `ROLE_PERMISSIONS` (`OWNER`, `ADMIN`, `MARKETING_MANAGER` manage+read; `CREATOR`, `APPROVER`, `ANALYST_READONLY` read-only).

- [ ] **Step 1: Write failing shared contract & worker-runtime tests**

```ts
// In packages/shared/tests/contracts.test.ts
it('validates Phase 2 AdCampaignCreate, BoostPost, ConversionEvent, and RunwayVideo schemas + ads RBAC', () => {
  expect(roleHasPermission('MARKETING_MANAGER', 'ads:manage')).toBe(true);
  expect(roleHasPermission('CREATOR', 'ads:manage')).toBe(false);
  expect(roleHasPermission('ANALYST_READONLY', 'ads:read')).toBe(true);
  expect(() =>
    AdCampaignCreateSchema.parse({
      platform: 'meta_ads',
      name: 'Q2 UK Buyers',
      objective: 'LEAD_GENERATION',
      currency: 'GBP',
      dailyBudgetMinor: 5000,
      targetCountries: ['GB'],
    })
  ).not.toThrow();
});
```

```ts
// In apps/api/tests/worker-runtime.test.ts
it('updates existing outbox DeliveryReceipt by receiptId instead of duplicating by event idempotencyKey', async () => {
  // Mocks DeliveryReceiptModel.findOneAndUpdate and calls saveDeliveryReceipt with
  // receiptId: '507f1f77bcf86cd799439099', idempotencyKey: 'messaging.dispatch.requested:orig-key'
  // Expects filter { _id: '507f1f77bcf86cd799439099', workspaceId } with upsert: false fallback handling
});
```

- [ ] **Step 2: Run tests to verify failure**

Run: `pnpm --filter @intellivia/shared test && pnpm --filter @intellivia/api exec vitest run tests/worker-runtime.test.ts`
Expected: FAIL (`ads:manage` / `AdCampaignCreateSchema` missing; `saveDeliveryReceipt` ignores `receiptId`).

- [ ] **Step 3: Implement shared Phase 2 schemas, RBAC updates, and `saveDeliveryReceipt` fix**

- Add `'ads:manage'`, `'ads:read'` to `PERMISSIONS` & `ROLE_PERMISSIONS` in `packages/shared/src/constants/markets.ts`.
- Create `packages/shared/src/schemas/ads.ts` (`AD_PLATFORMS`, `CAMPAIGN_OBJECTIVES`, `AD_CAMPAIGN_STATUSES`, `CONVERSION_SOURCES`, `AdCampaignCreateSchema`, `BoostPostSchema`, `AdCampaignStatusPatchSchema`, `ConversionEventCreateSchema`, `RunwayVideoRequestSchema`, `MultiRatioCreativeSchema`) and re-export from `packages/shared/src/index.ts`.
- Add `'tiktok'` and `'pinterest'` to organic social platform enums in `packages/shared/src/schemas/social.ts` if not already included.
- Update `saveDeliveryReceipt` in `apps/api/src/worker-runtime.ts`: when `isValidObjectIdValue(receipt.receiptId)`, call `DeliveryReceiptModel.findOneAndUpdate({ _id: receipt.receiptId, workspaceId: receipt.workspaceId }, { $set: setFields, ...unset }, { upsert: false, new: true })`; if null (or invalid/missing `receiptId`), execute the `{ workspaceId: receipt.workspaceId, idempotencyKey: receipt.idempotencyKey }` upsert.

- [ ] **Step 4: Run tests to verify pass & commit**

Run: `pnpm --filter @intellivia/shared build test typecheck && pnpm --filter @intellivia/api exec vitest run tests/worker-runtime.test.ts`
Expected: PASS

```bash
git add packages/shared apps/api/src/worker-runtime.ts apps/api/tests/worker-runtime.test.ts
git commit -m "feat(shared,api): add Phase 2 ads/capi/video contracts and fix saveDeliveryReceipt receiptId lookup"
```

---

### Task 2: Runway `seedance2_5` Video Studio, Multi-Ratio Batch Cards & TikTok/Pinterest Adapters

**Files:**
- Create: `apps/api/src/modules/ai-studio/video-studio.service.ts`
- Modify: `apps/api/src/modules/ai-studio/ai-studio.routes.ts`
- Modify: `apps/api/src/modules/ai-studio/claim-guard.ts` (if `CREDIT_ACTIONS` / shared helpers needed)
- Modify: `apps/api/src/models/creative-asset.model.ts` (or create if creative assets were ephemeral — check `ai-studio` routes first; store lightweight `AiMediaJob` metadata if needed)
- Create: `apps/worker/src/providers/tiktok.adapter.ts`
- Create: `apps/worker/src/providers/pinterest.adapter.ts`
- Modify: `apps/worker/src/providers/registry.ts`
- Modify: `apps/api/src/modules/integrations/live-probe.ts`
- Test: `apps/api/tests/ai-claim-guard.test.ts`
- Test: `apps/worker/tests/truthful-publishing.test.ts`

**Interfaces:**
- Produces `VideoStudioService`:
  - `generateVideo(input: { workspaceId: string; organizationId: string; userId: string; subjectId?: string; imageUrl: string; prompt: string; durationSec: 5 | 10; ratio: '9:16' | '16:9' | '1:1' }): Promise<{ taskId: string; status: 'queued' | 'processing'; provider: 'runway'; model: 'seedance2_5'; isAiGenerated: true; byokBypass: boolean; creditsUsed: number }>`
  - `getVideoStatus(input: { workspaceId: string; taskId: string }): Promise<{ taskId: string; status: 'queued' | 'processing' | 'succeeded' | 'failed'; videoUrl?: string; errorMessage?: string }>`
  - `generateMultiRatioPack(input: { webBaseUrl: string; brandKit: BrandKitSnapshot; subject?: SubjectSnapshot; headline?: string; subhead?: string; ratios?: AspectRatio[] }): Array<{ format: AspectRatio; url: string; width: number; height: number }>`
- Routes in `ai-studio.routes.ts`:
  - `POST /api/v1/ai/video` (`ai:generate`)
  - `GET /api/v1/ai/video/:taskId` (`ai:generate`)
  - `POST /api/v1/ai/creative-pack` (`ai:generate`) — returns all 4 (`1:1`, `4:5`, `9:16`, `16:9`) zero-RAM Vercel Edge card URLs in one response.
- Produces `TikTokAdapter.publish(...)` and `PinterestAdapter.publish(...)` registered in `createDefaultSocialAdapters`.

- [ ] **Step 1: Write failing Runway video, creative-pack, and TikTok/Pinterest adapter tests**

- Test in `apps/api/tests/ai-claim-guard.test.ts`:
  - `POST /api/v1/ai/video` reserves Runway credits (`durationSec === 10 ? 25 : 15`), passes `BYOK` `runway` key when configured at `0` credits, refunds credits on upstream Runway `502` failure, and returns `isAiGenerated: true` + `model: 'seedance2_5'` on success.
  - `POST /api/v1/ai/creative-pack` returns `1:1`, `4:5`, `9:16`, and `16:9` Edge render URLs with sanitized truncated headline/subhead.
- Test in `apps/worker/tests/truthful-publishing.test.ts`:
  - `TikTokAdapter` (`publish_id` -> `PUBLISHED`) & `PinterestAdapter` (`id` -> `PUBLISHED`); missing video/media URL or API error marks `FAILED` / `DELIVERY_UNKNOWN` truthfully.

- [ ] **Step 2: Run tests to verify failure**

Run: `pnpm --filter @intellivia/api exec vitest run tests/ai-claim-guard.test.ts && pnpm --filter @intellivia/worker exec vitest run tests/truthful-publishing.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement `VideoStudioService`, routes, `TikTokAdapter`, and `PinterestAdapter`**

- Implement `VideoStudioService` (`apps/api/src/modules/ai-studio/video-studio.service.ts`) using `reserveCreditsAllowingRefundRetry`, `resolveCredential('runway')`, `postProviderJson` (`https://api.runwayml.com/v1/image_to_video` with `X-Runway-Version: 2024-11-06`), `redactApiSecrets`, and `generateMultiRatioPack`.
- Wire `POST /api/v1/ai/video`, `GET /api/v1/ai/video/:taskId`, and `POST /api/v1/ai/creative-pack` in `ai-studio.routes.ts` and `buildApiApp` / `server-wiring.ts`.
- Implement `TikTokAdapter` (`https://open.tiktokapis.com/v2/post/publish/video/init/`) and `PinterestAdapter` (`https://api.pinterest.com/v5/pins`) using `executeProviderRequest`, plus live probes for `tiktok` / `pinterest` / `runway` in `live-probe.ts`.

- [ ] **Step 4: Run tests & commit**

Run: `pnpm --filter @intellivia/api exec vitest run tests/ai-claim-guard.test.ts && pnpm --filter @intellivia/worker exec vitest run tests/truthful-publishing.test.ts`
Expected: PASS

```bash
git add apps/api apps/worker
git commit -m "feat(studio,worker): add Runway seedance2_5 video studio, multi-ratio pack, and TikTok/Pinterest adapters"
```

---

### Task 3: Paid Ads Engine — Models, Unified Campaign/Boost Service & Automated CPA Guardrails

**Files:**
- Create: `apps/api/src/models/ad-campaign.model.ts`
- Create: `apps/api/src/models/ad-metrics-daily.model.ts`
- Create: `apps/api/src/modules/ads/ads.store.ts`
- Create: `apps/api/src/modules/ads/ads.service.ts`
- Create: `apps/api/src/modules/ads/ads.routes.ts`
- Modify: `apps/api/src/app.ts`
- Modify: `apps/api/src/config/server-wiring.ts`
- Test: `apps/api/tests/ads-engine.test.ts`

**Interfaces:**
- Produces `AdCampaignModel` (`tenantPlugin`, fields: `workspaceId`, `organizationId`, `subjectId?`, `boostedSocialPostId?`, `platform: AdPlatform`, `name`, `objective`, `currency`, `dailyBudgetMinor`, `lifetimeBudgetMinor?`, `maxCpaMinor?`, `targetCountries`, `targeting`, `creative`, `status: AdCampaignStatus`, `externalCampaignId?`, `externalAdSetId?`, `externalAdId?`, `lastSyncError?`, `latestMetrics: { spendMinor, impressions, clicks, conversions, revenueMinor, cpcMinor, cpmMinor, ctrPercent, cplMinor, roas }`).
- Produces `AdMetricsDailyModel` (`tenantPlugin`, unique index `{ workspaceId: 1, platform: 1, externalCampaignId: 1, dateKey: 1 }`).
- Produces `AdsService`:
  - `createCampaign(ctx, input)` — validates platform integration (`meta_ads` / `google_ads` / `linkedin_ads` — fails closed `412 INTEGRATION_NOT_CONFIGURED` if missing), never touches `CreditLedger`, saves `'LAUNCH_QUEUED'` campaign + enqueues `ads.campaign.launch` outbox event.
  - `boostOrganicPost(ctx, input)` — loads `SocialPostModel` (`workspaceId`-scoped, requires `status === 'PUBLISHED'` and verified external post ID for matching channel), copies creative + enqueues `ads.campaign.launch`.
  - `toggleStatus(ctx, campaignId, status: 'PAUSED' | 'ACTIVE')` — validates transition & enqueues `ads.campaign.status_update`.
  - `evaluateAutoPauseRules(workspaceId, campaignId, latestMetrics)` — sets `'AUTO_PAUSED_CPA'` & enqueues pause when `maxCpaMinor > 0 && latestMetrics.cplMinor > maxCpaMinor && latestMetrics.spendMinor >= dailyBudgetMinor * 0.5`.

- [ ] **Step 1: Write failing Paid Ads unit & route tests (`apps/api/tests/ads-engine.test.ts`)**

- Assert tenant isolation (`tenantPlugin`), zero credit deduction from `Organization.creditBalance`, `boostOrganicPost` rejects non-`PUBLISHED` posts (`409`), `CREATOR` denied `POST /api/v1/ads/campaigns` (`403`), `MARKETING_MANAGER` succeeds (`201`) and creates outbox event `ads.campaign.launch`, and `evaluateAutoPauseRules` triggers `'AUTO_PAUSED_CPA'` accurately.

- [ ] **Step 2: Run test to verify failure**

Run: `pnpm --filter @intellivia/api exec vitest run tests/ads-engine.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement Paid Ads models, store, service, routes, and wire into `app.ts` + `server-wiring.ts`**

- Keep every new file modular and `< 380` lines.

- [ ] **Step 4: Run test & commit**

Run: `pnpm --filter @intellivia/api exec vitest run tests/ads-engine.test.ts`
Expected: PASS

```bash
git add apps/api
git commit -m "feat(ads): add AdCampaign models, unified campaign/boost service, and auto-pause CPA rules"
```

---

### Task 4: Closed-Loop Conversions API (`Meta CAPI` + `Google Enhanced Conversions`)

**Files:**
- Create: `apps/api/src/models/conversion-event.model.ts`
- Create: `apps/api/src/modules/conversions/conversions.hasher.ts`
- Create: `apps/api/src/modules/conversions/conversions.service.ts`
- Create: `apps/api/src/modules/conversions/conversions.routes.ts`
- Modify: `apps/api/src/app.ts`
- Modify: `apps/api/src/config/server-wiring.ts`
- Modify: `apps/api/src/modules/billing/billing.webhooks.ts` (optional hook on qualifying conversion if workspaceId metadata present)
- Test: `apps/api/tests/conversions-capi.test.ts`

**Interfaces:**
- Produces `hashPiiForCapi({ email?, phone?, firstName?, lastName?, country? })`:
  - Trims & lowercases `email` -> SHA-256 hex (`em`); strips non-digits from `phone` (or normalizes leading `+` to digits) -> SHA-256 hex (`ph`); lowercase trimmed alpha `fn`/`ln` -> SHA-256 hex. Returns ONLY hashed fields + safe non-PII attribution (`fbp`, `fbc`, `gclid`, `valueMinor`, `currency`, `eventName`, `eventTimeUnix`). Raw PII is never written into `ConversionEventModel` or `OutboxEventModel`!
- Produces `ConversionsService`:
  - `recordAndQueueConversion(ctx, input)` — atomic `{ workspaceId, idempotencyKey }` dedup check, stores hashed payload in `ConversionEventModel`, enqueues `'conversion.dispatch.requested'` outbox event for configured `meta_ads` (Pixel + CAPI token) / `google_ads` (Customer ID + Conversion Action) workspace integrations.
  - Endpoints: `POST /api/v1/conversions` (`ads:manage` or `analytics:read`? Require `ads:manage`), `GET /api/v1/conversions` (`ads:read`).

- [ ] **Step 1: Write failing CAPI hashing & deduplication tests (`apps/api/tests/conversions-capi.test.ts`)**

- Verify exact SHA-256 hashes match Meta CAPI test vectors (`user@Example.com` -> normalized lowercase SHA-256), raw email/phone are stripped from stored `ConversionEvent` and outbox payload, duplicate `(workspaceId, idempotencyKey)` is idempotent (`deduped: true`), and multi-workspace isolation holds.

- [ ] **Step 2: Run test to verify failure**

Run: `pnpm --filter @intellivia/api exec vitest run tests/conversions-capi.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement `ConversionEventModel`, `conversions.hasher.ts`, `ConversionsService`, routes, and wiring**

- Keep each file `< 300` lines.

- [ ] **Step 4: Run test & commit**

Run: `pnpm --filter @intellivia/api exec vitest run tests/conversions-capi.test.ts`
Expected: PASS

```bash
git add apps/api
git commit -m "feat(conversions): add SHA-256 PII CAPI/Enhanced Conversions pipeline and outbox emission"
```

---

### Task 5: Worker Ads Adapters, Hourly Metrics Sync, Gated X Analytics & CAPI Queue Execution

**Files:**
- Create: `apps/worker/src/providers/meta-ads.adapter.ts`
- Create: `apps/worker/src/providers/google-ads.adapter.ts`
- Create: `apps/worker/src/providers/linkedin-ads.adapter.ts`
- Create: `apps/worker/src/providers/capi.adapter.ts` (Meta CAPI `graph.facebook.com/v21.0/{pixelId}/events` + Google Enhanced Conversions upload)
- Create: `apps/worker/src/providers/x-analytics.adapter.ts` (`xApiTier` / `byo_app_credentials` fail-closed gate)
- Create: `apps/worker/src/queues/ads-dispatch.worker.ts`
- Create: `apps/worker/src/queues/ads-sync.worker.ts`
- Create: `apps/worker/src/queues/capi-dispatch.worker.ts`
- Modify: `apps/worker/src/poller/outbox-poller.ts` (map `ads.campaign.launch`, `ads.campaign.status_update`, `conversion.dispatch.requested`)
- Modify: `apps/worker/src/index.ts` (register Phase 2 queues within `WORKER_CONCURRENCY <= 2` + hourly `ads-sync` repeatable job when `ENABLE_HOURLY_ADS_SYNC !== 'false'`)
- Modify: `apps/api/src/worker-runtime.ts` (split cleanly into `worker-runtime.ts` + `worker-ads-runtime.ts` to keep both files `< 350` lines!)
- Test: `apps/worker/tests/ads-capi-sync.test.ts`

**Interfaces:**
- Consumes `createMongoWorkerRuntimeDeps` (`apps/api/src/worker-runtime.ts` + `apps/api/src/worker-ads-runtime.ts`) for decrypted ad/CAPI credentials, `AdCampaignModel` / `AdMetricsDailyModel` updates, `evaluateAutoPauseRules`, and `ConversionEventModel` delivery state (`sent` / `failed`).
- Strictly preserves Lightsail `--max-old-space-size=128` RSS budget (`WORKER_RSS_MB <= 125 MB`, combined API + Worker `<= 250 MB`).

- [ ] **Step 1: Write failing worker ads, CAPI, X analytics gating, and hourly sync tests (`apps/worker/tests/ads-capi-sync.test.ts`)**

- Test Meta/Google/LinkedIn ad launch + verified remote ID update (`ACTIVE`), Meta CAPI & Google Enhanced Conversions hashed payload POST, `XAnalyticsAdapter` rejecting Free tier with `X_BASIC_TIER_REQUIRED` while allowing BYOK or `xApiTier: 'basic'`, and hourly sync computing `CPL`/`ROAS` and triggering auto-pause on CPA breach.

- [ ] **Step 2: Run test to verify failure**

Run: `pnpm --filter @intellivia/worker exec vitest run tests/ads-capi-sync.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement Phase 2 worker adapters, queue handlers, outbox mapping, and `worker-ads-runtime.ts`**

- Run `pnpm turbo build` first so `@intellivia/api` exports compile before `@intellivia/worker` typechecks.

- [ ] **Step 4: Run tests & Lightsail RSS check, then commit**

Run: `pnpm --filter @intellivia/api build && pnpm --filter @intellivia/worker test typecheck lint build`
Expected: PASS

```bash
git add apps/api apps/worker
git commit -m "feat(worker): add Meta/Google/LinkedIn Ads adapters, hourly metrics sync, CAPI dispatch, and gated X analytics"
```

---

### Task 6: Modular `apps/web` Phase 2 UI (`/ads`, `/studio` Video & Multi-Ratio, `/calendar` Boost) & `apps/mobile` Contract Sync

**Files:**
- Modify: `apps/web/src/lib/types.ts`
- Modify: `apps/web/src/lib/api-client.ts`
- Modify: `apps/web/src/lib/provider-credentials.ts` (add `meta_ads`, `google_ads`, `linkedin_ads`, `tiktok`, `pinterest`, `xApiTier` metadata)
- Modify: `apps/web/src/components/shell/app-shell.tsx` (add `Ads` nav item `/ads`)
- Create: `apps/web/src/components/ads/campaign-form.tsx`
- Create: `apps/web/src/components/ads/metrics-summary.tsx`
- Create: `apps/web/src/app/(dashboard)/ads/page.tsx`
- Modify: `apps/web/src/components/studio/creative-panel.tsx` (or extract `video-studio-tab.tsx` to stay `< 300` lines!)
- Modify: `apps/web/src/app/(dashboard)/calendar/page.tsx` (Boost button on `PUBLISHED` posts)
- Modify: `apps/mobile/tests/contract-smoke.test.ts`
- Test: `apps/web/tests/ads-ui.test.tsx`

**Interfaces:**
- Consumes Phase 2 API endpoints (`/api/v1/ads/campaigns`, `/api/v1/ads/boost`, `/api/v1/ads/campaigns/:id/status`, `/api/v1/conversions`, `/api/v1/ai/video`, `/api/v1/ai/creative-pack`) through `api-client.ts` with `AbortController` and `<Component key={activeWorkspace.workspaceId} />` isolation.
- Enforces file length `< 300` lines across `apps/web`.

- [ ] **Step 1: Write failing Web UI & Mobile contract smoke tests**

- `apps/web/tests/ads-ui.test.tsx`: renders `/ads`, enforces `ANALYST_READONLY` read-only view vs `MARKETING_MANAGER` campaign launch & pause controls, tests `/studio` Video (`seedance2_5`) & Multi-Ratio (`9:16`, `4:5`, `1:1`, `16:9`) tab calls, and verifies workspace-switch reset + `AbortController`.
- `apps/mobile/tests/contract-smoke.test.ts`: validates `AdCampaignCreateSchema`, `ConversionEventCreateSchema`, and `ads:manage` permission check.

- [ ] **Step 2: Run tests to verify failure**

Run: `pnpm --filter @intellivia/web exec vitest run tests/ads-ui.test.tsx && pnpm --filter @intellivia/mobile test`
Expected: FAIL

- [ ] **Step 3: Implement `/ads` page, components, `/studio` video/multi-ratio UI, `/calendar` boost action, and mobile smoke assertions**

- [ ] **Step 4: Run full monorepo verification, Lightsail RSS check, and commit**

Run: `pnpm turbo test typecheck lint build --force` + `node --max-old-space-size=128` RSS check (`api + worker <= 250 MB`).
Expected: `20/20` Turborepo tasks pass, `next build` builds `/ads` cleanly, combined RSS `<= 250 MB`.

```bash
git add apps/web apps/mobile
git commit -m "feat(web,mobile): add Paid Ads dashboard, Runway video & multi-ratio studio UI, and Phase 2 mobile contracts"
```
