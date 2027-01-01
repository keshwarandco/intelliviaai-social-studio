# IntelliviaAI 360° Marketing OS — Phase 3 (Unified Inbox, Visual Journey Builder, Funnels, White-Label CNAMEs & SEO) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans or superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver Phase 3 of IntelliviaAI Social Studio — Unified Omnichannel Inbox (`WhatsApp`, `IG/FB DMs`, Comments, GBP Reviews, `Reply-To` MX Email, Website Chatbot, SSE + AI draft assist), Visual Drag-and-Drop Journey Builder, Block Landing & Booking Funnels (`go.intelliviaai.com/:slug`, `go.intelliviaai.com/r/:code`, automated white-label CNAMEs via Cloudflare for SaaS / Vercel Domains API), AI SEO Blog CMS + GBP Review Responder + outbound `web_push` VAPID adapter, and Multi-Touch Attribution BI (`First-Touch`, `Last-Touch`, `Linear`).

**Architecture:** Extends the merged Phase 1 + Phase 2 Turborepo (`@intellivia/shared`, `@intellivia/api`, `@intellivia/worker`, `@intellivia/web`, `@intellivia/mobile`). Every tenant collection attaches fail-closed `tenantPlugin`, all public funnel/short-link/MX-inbound endpoints authenticate via signed webhook secrets or public-slug/token resolution without exposing sibling workspaces, delayed journey steps schedule durably through `OutboxEventModel` + BullMQ + `CompliancePreflight`, and all frontend rendering stays offloaded onto Next.js Edge/React within the `<= 250 MB` Lightsail backend RAM cap.

**Tech Stack:** TypeScript 5.9, Node >= 20 LTS (`--max-old-space-size=128`), Fastify 5, Mongoose 8.9.7 + MongoDB Atlas, BullMQ + Redis DB `2` (`noeviction`), Next.js 15 App Router + SSE, Vitest 2.1.

**Spec:** [2027-01-01-intelliviaai-360-marketing-saas-design.md](../specs/2027-01-01-intelliviaai-360-marketing-saas-design.md) (§4, §6.2, §6.6.5–6.6.9, §7 Phase 3)

## Global Constraints

- Lightsail `1.9 GiB` safety: combined `apps/api` + `apps/worker` baseline RSS `<= 250 MB` (`--max-old-space-size=128` each, `WORKER_CONCURRENCY <= 2`, zero heavy Puppeteer/Chromium/image buffers on API/worker).
- Outbound customer push uses standard browser **`web_push` (VAPID)** cleanly separated from internal team mobile **`expo_push`** alerts; personal Gmail/M365 OAuth mailbox sync remains deferred to Phase 4 — Phase 3 uses **`reply+<token>@inbound.intelliviaai.com`** MX webhooks.
- Zero `simulated_success` fakes; failed webhook/CNAME/CMS/GBP API calls mark honest error states with bounded retry.
- Tenant isolation (`tenantPlugin`), RBAC (`inbox:*`, `journeys:*`, `funnels:*`, `seo:*`, `analytics:read`), EU AI Act disclosures (`isAiGenerated`), GDPR/Turnstile cookie & form consent banners on hosted funnels, and recipient quiet hours in `CompliancePreflight` apply to every automated journey step.
- Modular file caps: `< 380` lines in `apps/api` / `apps/worker` files (`< 300` lines in `apps/web`), zero Node `>= 20.19`/`>= 22` dependencies, zero reuse/overlap with Bharat Properties CRM repos.

## Review Focus

1. **Cross-Tenant Reply-To MX Token Hijack Prevention:** Inbound email webhooks posting to `/api/v1/inbox/webhooks/inbound-email` with `reply+<token>@inbound.intelliviaai.com` MUST validate webhook HMAC + resolve the thread strictly from the cryptographic `replyToken` index, never accepting an arbitrary caller-supplied `workspaceId` to inject messages into another tenant's inbox.
2. **Journey Quiet-Hours Deferral & Cycle Prevention:** `JourneyCreateSchema` / `JourneysService` MUST reject cyclic graphs (DFS cycle check) and unreachable broken edges; `executeJourneyStepJob` MUST defer `Delay / Wait Until Local Window` sends using `CompliancePreflight` instead of dropping messages or sending during DLT/TCPA quiet hours.
3. **White-Label Custom CNAME SSRF / Host Injection Prevention:** Custom domain registration (`promo.clientbrand.com`, `portal.agency.com`) MUST reject IP literals, localhost/internal hosts, CRLF/path characters, and `.intelliviaai.com` spoofing, verifying ownership via DNS TXT/CNAME API before serving tenant traffic.
4. **Private Internal Inbox Notes Leak Guard:** Internal team notes (`isInternal: true`) on `InboxThread` MUST NEVER be dispatched to external channels (`WhatsApp`, `IG/FB`, `Email`, `GBP`) or returned on unauthenticated portal/chatbot views.
5. **Linear Attribution Integer Remainder Fairness:** `Linear` attribution splits of `conversion.valueMinor` across `N` touchpoints must distribute integer minor-unit remainders cleanly (`sum(attributedMinor) === valueMinor`) so BI revenue totals never drift from ledger totals.

---

### Task 1: Shared Phase 3 Contracts (`@intellivia/shared`)

**Files:**
- Modify: `packages/shared/src/constants/markets.ts`
- Create: `packages/shared/src/schemas/phase3.ts`
- Modify: `packages/shared/src/index.ts`
- Test: `packages/shared/tests/contracts.test.ts`

**Interfaces:**
- Produces in `@intellivia/shared`:
  - Permissions `'journeys:manage'`, `'journeys:read'`, `'funnels:manage'`, `'funnels:read'`, `'seo:manage'`, `'seo:read'` added to `PERMISSIONS` and `ROLE_PERMISSIONS` (`INBOX_AGENT` already has `'inbox:read'`, `'inbox:reply'`; `APPROVER` / `ANALYST_READONLY` get read permissions cleanly).
  - Schemas & types: `INBOX_CHANNELS`, `InboxReplySchema`, `InboxNoteSchema`, `InboundEmailWebhookSchema`, `JOURNEY_TRIGGERS`, `JOURNEY_NODE_TYPES`, `JourneyCreateSchema`, `FUNNEL_BLOCK_TYPES`, `FunnelCreateSchema`, `ShortLinkCreateSchema`, `CustomDomainCreateSchema`, `WebPushSubscribeSchema`, `WebPushBroadcastSchema`, `SEO_PUBLISH_TARGETS`, `SeoArticleCreateSchema`, `GbpReviewReplySchema`, `ATTRIBUTION_MODELS`, `AttributionQuerySchema`, plus `hasJourneyCycle(nodes, edges)` and `splitLinearAttributionMinor(valueMinor, count)`.

- [ ] **Step 1: Write failing contract tests for Inbox, DAG cycle rejection, Custom CNAME hostname guard, Attribution models, and RBAC (`packages/shared/tests/contracts.test.ts`)**
- [ ] **Step 2: Run `pnpm --filter @intellivia/shared test` and confirm RED**
- [ ] **Step 3: Implement `packages/shared/src/schemas/phase3.ts`, update `markets.ts` RBAC, and export from `index.ts`**
- [ ] **Step 4: Run `pnpm --filter @intellivia/shared build test typecheck` (PASS) and commit**

---

### Task 2: Unified Omnichannel Inbox (`InboxThreadModel`, `Reply-To` MX Email Webhook, SSE & AI Reply Assist)

**Files:**
- Create: `apps/api/src/models/inbox-thread.model.ts`
- Create: `apps/api/src/modules/inbox/inbox.store.ts`
- Create: `apps/api/src/modules/inbox/inbox.sse.ts`
- Create: `apps/api/src/modules/inbox/inbox.service.ts`
- Create: `apps/api/src/modules/inbox/inbox.routes.ts`
- Modify: `apps/api/src/app.ts`
- Modify: `apps/api/src/config/server-wiring.ts`
- Modify: `apps/api/src/server.ts`
- Modify: `apps/api/tests/helpers/composition-deps.ts`
- Test: `apps/api/tests/inbox-omnichannel.test.ts`

**Interfaces:**
- Consumes `UnifiedAIService` (`generateReplyDraft` or `generateCopy` grounded in `BrandKit` + `Subject`), `MessagingService` (outbound WA/Email/SMS reply), `IntegrationsService` (`expo_push` optional notification hook), and signed webhook verification (`RESEND_INBOUND_WEBHOOK_SECRET` / `META_WEBHOOK_APP_SECRET`).
- Produces: `GET /api/v1/inbox/threads`, `GET /api/v1/inbox/threads/:id`, `POST /api/v1/inbox/threads/:id/reply` (`inbox:reply`), `POST /api/v1/inbox/threads/:id/notes` (`inbox:reply`, `isInternal: true` never sent externally), `POST /api/v1/inbox/threads/:id/ai-draft` (`inbox:reply`), `GET /api/v1/inbox/stream` (`SSE`, `inbox:read`), `POST /api/v1/inbox/webhooks/inbound-email` (signature-verified `reply+<token>@inbound.intelliviaai.com`), `POST /api/v1/inbox/webhooks/social`.

- [ ] **Step 1: Write failing tests in `apps/api/tests/inbox-omnichannel.test.ts` (HMAC-verified `reply+<token>` routing, private internal note isolation, SLA breach flagging, AI draft grounding, SSE stream headers, RBAC `CREATOR` denied `inbox:reply` while `INBOX_AGENT` allowed)**
- [ ] **Step 2: Run test to confirm RED**
- [ ] **Step 3: Implement model, store, SSE hub, service, routes, and compose into `app.ts` / `server-wiring.ts`**
- [ ] **Step 4: Run `pnpm --filter @intellivia/api test typecheck build` (PASS) and commit**

---

### Task 3: Visual Journey & Drip Automation Engine (`JourneyModel`, Evaluator & BullMQ Worker)

**Files:**
- Create: `apps/api/src/models/journey.model.ts`
- Create: `apps/api/src/models/journey-enrollment.model.ts`
- Create: `apps/api/src/modules/journeys/journeys.evaluator.ts`
- Create: `apps/api/src/modules/journeys/journeys.store.ts`
- Create: `apps/api/src/modules/journeys/journeys.service.ts`
- Create: `apps/api/src/modules/journeys/journeys.routes.ts`
- Create: `apps/worker/src/queues/journey-step.worker.ts`
- Modify: `apps/worker/src/poller/outbox-poller.ts` (map `'journey.step.due'` -> `'journey-step'`)
- Modify: `apps/worker/src/index.ts`
- Modify: `apps/api/src/app.ts`, `apps/api/src/config/server-wiring.ts`, `apps/api/src/server.ts`
- Create: `apps/api/src/worker-phase3-runtime.ts`
- Modify: `apps/api/src/worker-runtime.ts`
- Test: `apps/api/tests/journeys-engine.test.ts`
- Test: `apps/worker/tests/journey-step.test.ts`

**Interfaces:**
- Produces: `POST /api/v1/journeys` (`journeys:manage`), `GET /api/v1/journeys` (`journeys:read`), `PATCH /api/v1/journeys/:id/status`, `POST /api/v1/journeys/trigger` (`journeys:manage`), `GET /api/v1/journeys/:id/enrollments` (`journeys:read`).
- Evaluates `Delay` / `IfElse` (`country`, `tag`, `score`, `replyIntent`) / `SendMessage` (quiet-hours deferred via `CompliancePreflight`) / `Webhook` / `CreateTask` / `ExitGoal` (`converted | unsubscribed | replied`) cleanly without cyclic infinite loops (`maxStepsPerRun` guard).

- [ ] **Step 1: Write failing tests in `apps/api/tests/journeys-engine.test.ts` & `apps/worker/tests/journey-step.test.ts` (cycle rejection, `If/Else` branching, quiet-hours `nextAttemptAt` delay, exit-on-goal termination, RBAC)**
- [ ] **Step 2: Run tests to confirm RED**
- [ ] **Step 3: Implement models, evaluator, API service/routes, worker step executor, `worker-phase3-runtime.ts`, and outbox mapping**
- [ ] **Step 4: Run `pnpm --filter @intellivia/api build && pnpm --filter @intellivia/api test && pnpm --filter @intellivia/worker test typecheck build` (PASS) and commit**

---

### Task 4: Block Funnels, Calendar Booking, Tracked Short Links & Automated White-Label CNAMEs

**Files:**
- Create: `apps/api/src/models/funnel-page.model.ts`
- Create: `apps/api/src/models/short-link.model.ts`
- Create: `apps/api/src/models/custom-domain.model.ts`
- Create: `apps/api/src/modules/funnels/domains.providers.ts` (Cloudflare for SaaS Custom Hostnames + Vercel Domains API with `AbortSignal.timeout(15_000)` + SSRF hostname guard)
- Create: `apps/api/src/modules/funnels/funnels.store.ts`
- Create: `apps/api/src/modules/funnels/funnels.service.ts`
- Create: `apps/api/src/modules/funnels/funnels.routes.ts`
- Modify: `apps/api/src/app.ts`, `apps/api/src/config/server-wiring.ts`, `apps/api/src/server.ts`, `apps/api/tests/helpers/composition-deps.ts`
- Test: `apps/api/tests/funnels-cnames.test.ts`

**Interfaces:**
- Produces:
  - Authenticated (`funnels:read` / `funnels:manage`): `POST/GET /api/v1/funnels`, `POST/GET /api/v1/short-links`, `POST/GET /api/v1/domains`, `POST /api/v1/domains/:id/verify`, `POST /api/v1/funnels/:id/book` (Cal.com / Google Calendar integration + conversion/attribution trigger).
  - Public (`go.intelliviaai.com` / tenant custom CNAME rewrite): `GET /api/v1/public/funnels/:slug`, `POST /api/v1/public/funnels/:slug/submit` (validates Turnstile when configured + GDPR consent flag, captures UTMs, creates `ConversionEvent` + `AttributionTouchpoint`), `GET /api/v1/public/r/:code` (increments click count + returns safe redirect URL + logs short-link click touchpoint), `GET /api/v1/public/domain-resolve?host=...` (resolves verified custom CNAME `portal.agency.com` / `promo.clientbrand.com`).

- [ ] **Step 1: Write failing tests in `apps/api/tests/funnels-cnames.test.ts` (SSRF/internal host rejection on custom CNAME, Cloudflare/Vercel domain provisioning + verify, public funnel lead/booking submission recording UTM + consent + CAPI conversion, short-link safe redirect)**
- [ ] **Step 2: Run test to confirm RED**
- [ ] **Step 3: Implement models, domain providers, store, service, routes, and compose into `app.ts` / `server-wiring.ts`**
- [ ] **Step 4: Run `pnpm --filter @intellivia/api test typecheck build` (PASS) and commit**

---

### Task 5: AI SEO Blog CMS, GBP Review Responder & Outbound Customer `web_push` (VAPID) Worker

**Files:**
- Create: `apps/api/src/models/seo-article.model.ts`
- Create: `apps/api/src/models/gbp-review.model.ts`
- Create: `apps/api/src/models/web-push-subscription.model.ts`
- Create: `apps/api/src/modules/seo/seo.publishers.ts` (WordPress, Webflow, Shopify Blog, Webhook + deterministic JSON-LD schema builder)
- Create: `apps/api/src/modules/seo/seo.store.ts`
- Create: `apps/api/src/modules/seo/seo.service.ts`
- Create: `apps/api/src/modules/seo/seo.routes.ts`
- Create: `apps/worker/src/providers/web-push.adapter.ts` (outbound customer `web_push` VAPID delivery; excludes `expo_push`)
- Modify: `apps/worker/src/providers/registry.ts` (wire `web_push` channel dispatch inside `createDefaultWorkerDeps`)
- Modify: `apps/api/src/app.ts`, `apps/api/src/config/server-wiring.ts`, `apps/api/src/server.ts`, `apps/api/tests/helpers/composition-deps.ts`
- Test: `apps/api/tests/seo-gbp-webpush.test.ts`
- Test: `apps/worker/tests/web-push-adapter.test.ts`

**Interfaces:**
- Produces:
  - SEO CMS: `POST /api/v1/seo/articles` (AI brief + structured JSON-LD schema + multi-target publish), `GET /api/v1/seo/articles`, `GET /api/v1/public/blog/:workspaceSlug/:articleSlug`.
  - GBP Review Desk: `POST /api/v1/seo/gbp-reviews/sync`, `GET /api/v1/seo/gbp-reviews`, `POST /api/v1/seo/gbp-reviews/:id/ai-draft`, `POST /api/v1/seo/gbp-reviews/:id/approve-reply` (fails closed without human approval / GBP integration!).
  - Outbound `web_push`: `POST /api/v1/public/web-push/subscribe` + `POST /api/v1/messaging/send` (`channel: 'web_push'`) dispatched via `WebPushAdapter` in worker.

- [ ] **Step 1: Write failing tests in `apps/api/tests/seo-gbp-webpush.test.ts` & `apps/worker/tests/web-push-adapter.test.ts`**
- [ ] **Step 2: Run tests to confirm RED**
- [ ] **Step 3: Implement SEO models, JSON-LD & CMS publishers, GBP review approval flow, VAPID `WebPushAdapter`, and compose into API & Worker**
- [ ] **Step 4: Run `pnpm --filter @intellivia/api test typecheck build && pnpm --filter @intellivia/worker test typecheck build` (PASS) and commit**

---

### Task 6: Multi-Touch Attribution BI Engine (`First-Touch`, `Last-Touch`, `Linear`) & Worker Extension

**Files:**
- Create: `apps/api/src/models/attribution-touchpoint.model.ts`
- Create: `apps/api/src/modules/attribution/attribution.store.ts`
- Create: `apps/api/src/modules/attribution/attribution.service.ts`
- Create: `apps/api/src/modules/attribution/attribution.routes.ts`
- Modify: `apps/api/src/modules/conversions/conversions.service.ts` (record attribution touchpoint/conversion link if UTMs/`adCampaignId`/`shortLinkCode` present)
- Modify: `apps/api/src/app.ts`, `apps/api/src/config/server-wiring.ts`, `apps/api/src/server.ts`, `apps/api/tests/helpers/composition-deps.ts`
- Test: `apps/api/tests/attribution-bi.test.ts`

**Interfaces:**
- Produces:
  - `POST /api/v1/attribution/touchpoints` & internal `recordTouchpoint(...)` helper.
  - `GET /api/v1/attribution/summary?model=first_touch|last_touch|linear&from=...&to=...` (`analytics:read`) returning `currency`, `totalAdSpendMinor`, `totalMessagingSpendMinor`, `totalRevenueMinor`, `conversionsCount`, `cplMinor`, `cacMinor`, `roas`, `organicPipelineMinor`, `paidPipelineMinor`, and `channelBreakdown[]` (`channel`, `touches`, `attributedConversions`, `attributedRevenueMinor`, `roi`).

- [ ] **Step 1: Write failing tests in `apps/api/tests/attribution-bi.test.ts` (exact `First-Touch`, `Last-Touch`, `Linear` minor-unit conservation, Organic vs Paid split, currency consistency, `analytics:read` RBAC)**
- [ ] **Step 2: Run test to confirm RED**
- [ ] **Step 3: Implement `AttributionTouchpointModel`, store, `AttributionService`, routes, and wire into `app.ts`/`server-wiring.ts`**
- [ ] **Step 4: Run `pnpm --filter @intellivia/api test typecheck build` (PASS) and commit**

---

### Task 7: Modular `apps/web` Phase 3 UI (`/inbox`, `/journeys`, `/funnels`, `/seo`, `/attribution`, public `go/[slug]`) & `apps/mobile` Contract Sync

**Files:**
- Modify: `apps/web/src/lib/types.ts`, `apps/web/src/lib/api-client.ts`, `apps/web/src/components/shell/app-shell.tsx` (`Inbox`, `Journeys`, `Funnels`, `SEO`, `Attribution` nav links)
- Create: `apps/web/src/lib/phase3-types.ts`, `apps/web/src/lib/phase3-client.ts` (keeps `api-client.ts` `< 300` lines!)
- Create: `apps/web/src/app/(dashboard)/inbox/page.tsx` + `apps/web/src/components/inbox/thread-panel.tsx`
- Create: `apps/web/src/app/(dashboard)/journeys/page.tsx` + `apps/web/src/components/journeys/journey-builder.tsx`
- Create: `apps/web/src/app/(dashboard)/funnels/page.tsx` + `apps/web/src/components/funnels/domains-panel.tsx`
- Create: `apps/web/src/app/(dashboard)/seo/page.tsx`
- Create: `apps/web/src/app/(dashboard)/attribution/page.tsx`
- Create: `apps/web/src/app/go/[slug]/page.tsx` (public SSR/dynamic funnel & GDPR cookie banner view consuming `/api/v1/public/funnels/:slug`)
- Modify: `apps/mobile/src/App.tsx`, `apps/mobile/tests/contract-smoke.test.ts` (`canReplyInbox`, `canManageFunnels`, Phase 3 schema checks)
- Test: `apps/web/tests/phase3-ui.test.tsx`

**Interfaces:**
- Strictly maintains `< 300` lines per file across `apps/web`, `<Component key={activeWorkspace.workspaceId} />` resets, `AbortController` cancellation on rapid workspace switching, and RBAC `RoleGate` checks (`INBOX_AGENT` sees `/inbox` reply + internal notes; `ANALYST_READONLY` sees read-only `/attribution` & `/seo`).

- [ ] **Step 1: Write failing tests in `apps/web/tests/phase3-ui.test.tsx` & `apps/mobile/tests/contract-smoke.test.ts`**
- [ ] **Step 2: Run tests to confirm RED**
- [ ] **Step 3: Implement modular web pages/components (`< 300` lines each) and mobile contract updates**
- [ ] **Step 4: Run full monorepo suite (`pnpm turbo test typecheck lint build --force` + Lightsail 128 MB RSS `<= 250 MB` check) and commit**
