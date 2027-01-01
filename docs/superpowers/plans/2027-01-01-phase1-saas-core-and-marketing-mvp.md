# IntelliviaAI 360° Marketing Operating System — Phase 1 SaaS Core & Marketing MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and deploy Phase 1 of the standalone, multi-tenant **IntelliviaAI 360° Marketing Operating System** (`packages/shared`, `apps/api`, `apps/worker`, `apps/web`, and `apps/mobile` workspace shell) supporting UK, US, Australia, Canada, Europe, New Zealand, and India with strict tenant isolation, dual Stripe/Razorpay billing, `CreditLedger` + BYOK integration vault, compliance preflight, AI copy/creative studio, truthful organic social + direct messaging execution, and zero-downtime backwards compatibility for `api.intelliviaai.com`.

**Architecture:** TypeScript Turborepo monorepo (`pnpm` + `turbo`) strictly isolated from `bharat-properties-crm`. Fastify REST/SSE backend (`apps/api`) and BullMQ worker (`apps/worker`) connect to a brand-new `keshwarandco` MongoDB Atlas project (`intellivia_saas`), isolated Lightsail Redis logical DB `2` (`intellivia:*`), and Cloudflare R2/S3, while `apps/web` (`app.intelliviaai.com`) and `@vercel/og` creative rendering run on Vercel (`0 MB` Lightsail RAM).

**Tech Stack:** TypeScript 5.x, Node >= 20 LTS, pnpm 9, Turborepo, Fastify 5, Mongoose 8, BullMQ 5 + ioredis, Zod 3, Jose/Argon2, Stripe + Stripe Tax, Razorpay, Next.js 15 (App Router) + Tailwind/shadcn, Vercel Edge `@vercel/og`/Cloudinary, OpenAI/Gemini/Anthropic SDKs, Vitest, Playwright, Expo SDK shell.

**Spec:** [2027-01-01-intelliviaai-360-marketing-saas-design.md](../specs/2027-01-01-intelliviaai-360-marketing-saas-design.md) *(Scope Note: This plan covers **Phase 1** end-to-end; Phases 2 [Paid Ads + CAPI + Video + TikTok/Pinterest], 3 [Unified Inbox + Journey Builder + `go.intelliviaai.com` Funnels + White-Label CNAMEs + Attribution BI], and 4 [`apps/mobile` full parity + Dedicated AWS Cluster] will receive subsequent dedicated plans once Phase 1 passes verification.)*

---

## Global Constraints

- Zero shared code, Mongoose models, MongoDB Atlas organization/cluster/URI, Redis queues (`bull:*`), or runtime dependencies with `bharat-properties-crm` or `mobile-crm-repo`.
- Brand-new dedicated `keshwarandco` MongoDB Atlas project (`intellivia_saas` DB; M0 Free Dev/Staging -> Flex/M10+ Prod) co-located in Phase 1 AWS region (`ap-south-1` default via `MONGODB_URI`); **no local `mongod` on Lightsail**.
- Isolated Redis logical DB `2` with `intellivia:*` key prefix and **mandatory startup assertion that `maxmemory-policy = noeviction`** (fail-fast boot error if misconfigured).
- Lightsail Phase 1 budget: `apps/api` and `apps/worker` each enforce `--max-old-space-size=128`, `apps/worker` concurrency capped at `2`, total host footprint `<= 250 MB` (`~160–220 MB` target); creative template rendering offloaded to Vercel Edge (`@vercel/og`) or Cloudinary (`0 MB` Lightsail RAM).
- Fail-closed `tenantPlugin` on every workspace-owned schema requiring indexed `workspaceId` on `find`, `findOne`, `countDocuments`, `updateOne`, `updateMany`, `deleteOne`, `deleteMany`, and `aggregate`.
- Per-workspace AES-256-GCM encrypted `WorkspaceIntegration` supporting Dual-Mode Auth (`oauth_managed`, `byo_app_credentials`, `system_user_token`) and Hybrid `platform_managed` + `BYOK` messaging/AI overrides; **never return `simulated_success` or `Math.random()` health checks**.
- Preserve all **32 existing HTTP handlers** on `api.intelliviaai.com` and migrate all **12 `db.json` collections** into `intellivia-hq` workspace; legacy `POST /api/leads`, `POST /api/leads/chatbot`, `POST /api/chat-events`, and `POST /api/submissions` must accept `intelliviaai.com/script.js` JSON **without a Turnstile token** while non-public admin routes fail closed (`401`/`403`) and CORS rejects unknown origins.
- Anti-hallucination `ClaimGuard` validates AI copy against `MarketingSubject.complianceFacts` and `BrandKit.prohibitedClaims`; every regional send passes `CompliancePreflight` for `GB`, `US`, `AU`, `CA`, `EU`, `NZ`, `IN`.

## Review Focus

1. **Cross-Tenant Context Missing or Forged Header (`X-Workspace-Id` / Aggregate Leak):** Request supplies valid JWT for Org A with Org B's `X-Workspace-Id`, or an `.aggregate()` query omits `$match.workspaceId` -> must fail closed (`403` in HTTP guard and `MissingTenantScopeError` in `tenantPlugin`) rather than leaking or returning empty silently *(pinned to Task 3)*.
2. **Concurrent `CreditLedger` Double-Spend & Pre-Flight Refund:** Two concurrent credit-consuming requests race when balance covers only one, OR `CompliancePreflight` blocks dispatch after reservation -> atomic debit must reject the second (`402`) without going negative, and blocked/failed pre-dispatch must idempotently refund once *(pinned to Task 5)*.
3. **Recipient Timezone Quiet-Hours & Missing Country/CASL Expiry:** Campaign spans `GB` (`Europe/London`), `US` (`America/Los_Angeles`), `IN` (`Asia/Kolkata` 09:00–21:00 IST curfew), expired `CA` CASL implied consent (>24 months), and a contact missing timezone/opt-in -> `CompliancePreflight` must evaluate the *recipient's* local clock (never server UTC/IST) and defer/block non-compliant recipients without calling provider APIs *(pinned to Task 7)*.
4. **Legacy `intelliviaai.com/script.js` Intake vs. Untrusted `/api/chat` Origin:** Live site submits `POST /api/leads` with no Turnstile token plus unknown quiz keys (`role`, `brandAge`, custom metadata), while an unauthorized origin `https://evil.example` calls `POST /api/chat` -> legacy lead intake must return `201` with unknown fields stored in `customFields`, while `/api/chat` rejects disallowed origins (`403`) instead of echoing `ALLOWED_ORIGINS[0]` *(pinned to Task 8)*.
5. **Ambiguous Social Provider Timeout & Multi-Target Partial Failure:** During `DISPATCHING`, provider request times out OR Meta Page succeeds while Instagram container fails -> lease lock prevents duplicate retry posts, timeout moves to `DELIVERY_UNKNOWN` (not `FAILED` or `PUBLISHED`), multi-target partial success moves to `PARTIAL` with only verified external post IDs recorded *(pinned to Task 10)*.

---

## File Structure Map

- **Root & Infra:** `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `.env.example`, `tsconfig.base.json`, `docker-compose.yml`, `ecosystem.lightsail.config.cjs`, `.github/workflows/ci.yml`
- **`packages/shared` (`@intellivia/shared`):**
  - `src/constants/markets.ts` (countries, currencies, timezones, `CountryRegulationProfile`, RBAC roles)
  - `src/constants/industry-packs.ts` (8 vertical packs: prompts, content pillars, disclaimers, archetypes)
  - `src/schemas/auth.ts`, `src/schemas/catalog.ts`, `src/schemas/legacy-api.ts`, `src/schemas/social.ts`, `src/schemas/billing.ts`
  - `src/utils/lead-score.ts`, `src/utils/variables.ts`, `src/index.ts`
- **`apps/api` (`@intellivia/api`):**
  - `src/config/env.ts`, `src/config/redis.ts`, `src/config/mongo.ts`
  - `src/plugins/tenant-plugin.ts`, `src/plugins/auth-guard.ts`, `src/plugins/cors.ts`
  - `src/models/{organization,workspace,workspace-member,user,refresh-token,workspace-integration,credit-ledger,billing-event,brand-kit,marketing-subject,contact,consent-record,privacy-request,social-post,outbox-event,delivery-receipt,legacy-records}.model.ts`
  - `src/modules/auth/*`, `src/modules/integrations/*`, `src/modules/billing/*`, `src/modules/catalog/*`, `src/modules/compliance/*`, `src/modules/legacy-bridge/*`, `src/modules/ai-studio/*`, `src/modules/social/*`, `src/modules/messaging/*`
  - `src/scripts/migrate-db-json.ts`, `src/app.ts`, `src/server.ts`
- **`apps/worker` (`@intellivia/worker`):**
  - `src/index.ts`, `src/poller/outbox-poller.ts`, `src/queues/{social-publish,omnichannel-dispatch}.worker.ts`, `src/providers/{meta,linkedin,gbp,youtube,x,whatsapp-cloud,email,twilio-sms,dlt-sms}.adapter.ts`
- **`apps/web` (`@intellivia/web`):**
  - `src/app/layout.tsx`, `src/app/api/og/creative/route.tsx`, `src/lib/api-client.ts`, `src/components/{shell,workspace-switcher,guard}/*`
  - `src/app/(auth)/login/page.tsx`, `src/app/(dashboard)/{page,onboarding,brand-kit,catalog,studio,calendar,approvals,integrations,billing,compliance}/page.tsx`
- **`apps/mobile` (`@intellivia/mobile`):**
  - Workspace package scaffold (`package.json`, `tsconfig.json`, `app.json`, shared `@intellivia/shared` consumer smoke check; full Expo screens execute in Phase 4).

---

### Task 1: Turborepo Monorepo Scaffold, Env Guards & Lightsail Runtime Caps

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, `.env.example`, `ecosystem.lightsail.config.cjs`, `docker-compose.yml`, `.github/workflows/ci.yml`
- Create: `packages/shared/package.json`, `apps/api/package.json`, `apps/worker/package.json`, `apps/web/package.json`, `apps/mobile/package.json`
- Create: `apps/api/src/config/env.ts`, `apps/api/src/config/redis.ts`
- Test: `apps/api/tests/runtime-guards.test.ts`

**Interfaces:**
- Produces:
  - `parseApiEnv(rawEnv: Record<string, string | undefined>): ApiEnv` (`apps/api/src/config/env.ts`)
  - `assertRedisNoEviction(client: { config: (...args: string[]) => Promise<unknown> }): Promise<void>` (`apps/api/src/config/redis.ts`)
  - `apps/api` script `"start:lightsail": "node --max-old-space-size=128 dist/server.js"` and `apps/worker` script `"start:lightsail": "node --max-old-space-size=128 dist/index.js"`

- [ ] **Step 1: Write the failing test**

```ts
// apps/api/tests/runtime-guards.test.ts
import { describe, it, expect, vi } from 'vitest';
import { parseApiEnv } from '../src/config/env';
import { assertRedisNoEviction } from '../src/config/redis';

describe('runtime startup guards', () => {
  it('rejects startup when VAULT_MASTER_KEY is missing or wrong length', () => {
    expect(() =>
      parseApiEnv({ MONGODB_URI: 'mongodb+srv://user:pass@cluster/intellivia_saas', VAULT_MASTER_KEY: 'short' })
    ).toThrow(/VAULT_MASTER_KEY/);
  });

  it('defaults REDIS_DB to 2 and WORKER_CONCURRENCY to 2', () => {
    const env = parseApiEnv({
      NODE_ENV: 'production',
      MONGODB_URI: 'mongodb+srv://user:pass@cluster/intellivia_saas',
      JWT_SECRET: 'x'.repeat(32),
      VAULT_MASTER_KEY: 'a'.repeat(64),
    });
    expect(env.REDIS_DB).toBe(2);
    expect(env.REDIS_KEY_PREFIX).toBe('intellivia:');
    expect(env.WORKER_CONCURRENCY).toBe(2);
  });

  it('fails boot if Redis maxmemory-policy is not noeviction', async () => {
    const mockRedis = { config: vi.fn().mockResolvedValue(['maxmemory-policy', 'allkeys-lru']) };
    await expect(assertRedisNoEviction(mockRedis)).rejects.toThrow(/noeviction/i);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @intellivia/api test tests/runtime-guards.test.ts`
Expected: FAIL with missing workspace/module `@intellivia/api` or `env-and-redis`.

- [ ] **Step 3: Initialize monorepo workspace configs, Docker/PM2 memory caps, and implement `parseApiEnv` + `assertRedisNoEviction`**
  - Create root `pnpm-workspace.yaml` (`packages/*`, `apps/*`), `turbo.json` (`build`, `test`, `typecheck`, `lint`), `tsconfig.base.json`, `.gitignore`, `.env.example` (brand-new `keshwarandco` `MONGODB_URI`, `REDIS_URL`, `REDIS_DB=2`, `REDIS_KEY_PREFIX=intellivia:`, `VAULT_MASTER_KEY`, Stripe/Razorpay/R2/AI/social keys), `ecosystem.lightsail.config.cjs` (`node_args: "--max-old-space-size=128"` for `intellivia-api` port `3001` and `intellivia-worker` with `WORKER_CONCURRENCY=2`), `docker-compose.yml` for portable dedicated server parity, and `.github/workflows/ci.yml`.
  - Implement `apps/api/src/config/env.ts` & `apps/api/src/config/redis.ts` exporting `parseApiEnv` (Zod validation requiring 64-hex `VAULT_MASTER_KEY`, 32+ char `JWT_SECRET`, database URL, `REDIS_DB` default `2`, `REDIS_KEY_PREFIX` default `'intellivia:'`, `WORKER_CONCURRENCY` max `2` in shared mode) and `assertRedisNoEviction`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @intellivia/api test tests/runtime-guards.test.ts`
Expected: PASS (3 tests passed).

- [ ] **Step 5: Commit**

```bash
git add package.json pnpm-workspace.yaml turbo.json tsconfig.base.json .env.example .gitignore ecosystem.lightsail.config.cjs docker-compose.yml .github packages apps
git commit -m "chore(monorepo): initialize turborepo workspace and lightsail runtime guards"
```

---

### Task 2: `packages/shared` Multi-Region Compliance Matrix, RBAC, Industry Packs & Zod Contracts

**Files:**
- Create: `packages/shared/src/constants/markets.ts`
- Create: `packages/shared/src/constants/industry-packs.ts`
- Create: `packages/shared/src/schemas/{auth,catalog,legacy-api,social,billing}.ts`
- Create: `packages/shared/src/utils/{lead-score,variables}.ts`
- Create: `packages/shared/src/index.ts`
- Test: `packages/shared/tests/contracts.test.ts`

**Interfaces:**
- Produces:
  - `TargetCountry`, `SupportedCurrency`, `DataRegion`, `WorkspaceRole`, `Permission`, `roleHasPermission(role, permission): boolean`
  - `getRegulationProfile(country: TargetCountry): CountryRegulationProfile` (exact quiet hours, payment gateway `'stripe' | 'razorpay'`, consent model, SMS mode per `GB`, `US`, `AU`, `CA`, `EU`, `NZ`, `IN`)
  - `INDUSTRY_PACKS` (8 seeded packs: `ecommerce_d2c`, `healthcare_clinic`, `legal_finance_advisory`, `coaching_education`, `local_hospitality_retail`, `b2b_saas`, `agency`, `real_estate`)
  - `PublicationState`, `VALID_PUBLICATION_TRANSITIONS`, `LegacyLeadCreateSchema`, `LegacyChatbotLeadSchema`, `LegacyChatEventSchema`, `LegacyChatProxySchema`, `LegacySubmissionSchema`, `computeLegacyLeadScore`, `substituteTemplateVariables`, `BrandKitInputSchema`, `MarketingSubjectInputSchema`, `SocialPostCreateSchema`

- [ ] **Step 1: Write the failing test**

```ts
// packages/shared/tests/contracts.test.ts
import { describe, it, expect } from 'vitest';
import {
  getRegulationProfile,
  roleHasPermission,
  INDUSTRY_PACKS,
  LegacyLeadCreateSchema,
  computeLegacyLeadScore,
} from '../src/index';

describe('@intellivia/shared contracts', () => {
  it('routes India to Razorpay + TRAI DLT 09-21 IST and US to Stripe + A2P 10DLC 08-21', () => {
    const india = getRegulationProfile('IN');
    expect(india.paymentGateway).toBe('razorpay');
    expect(india.currency).toBe('INR');
    expect(india.quietHours).toEqual({ startHour: 9, endHour: 21 });
    expect(india.requiresDltSms).toBe(true);

    const us = getRegulationProfile('US');
    expect(us.paymentGateway).toBe('stripe');
    expect(us.currency).toBe('USD');
    expect(us.requiresA2p10Dlc).toBe(true);
    expect(us.quietHours).toEqual({ startHour: 8, endHour: 21 });
  });

  it('denies publish permission to CREATOR while allowing approve to APPROVER', () => {
    expect(roleHasPermission('CREATOR', 'social:draft')).toBe(true);
    expect(roleHasPermission('CREATOR', 'social:publish')).toBe(false);
    expect(roleHasPermission('APPROVER', 'social:approve')).toBe(true);
  });

  it('captures unknown legacy lead fields into customFields and scores budget/email/phone', () => {
    const parsed = LegacyLeadCreateSchema.parse({
      contact: 'Aarav',
      email: 'a@brand.co.uk',
      phone: '+447700900123',
      budget: '$100,000',
      extraQuizField: 'enterprise',
    });
    expect(parsed.customFields).toEqual({ extraQuizField: 'enterprise' });
    expect(computeLegacyLeadScore(parsed)).toBeGreaterThanOrEqual(40);
    expect(Object.keys(INDUSTRY_PACKS)).toHaveLength(8);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @intellivia/shared test`
Expected: FAIL with module `../src/index` not found.

- [ ] **Step 3: Implement shared constants, Zod contracts, lead scoring, and variable helpers**
  - Define `TARGET_COUNTRIES` (`GB`, `US`, `AU`, `CA`, `EU`, `NZ`, `IN`), regional quiet hours (`GB/EU`: `08:00–20:00`, `US/CA`: `08:00–21:00`, `AU/NZ`: `09:00–20:00`, `IN`: `09:00–21:00 IST`), tax/gateway mapping (`Stripe + Stripe Tax` vs `Razorpay + GST/SAC`), and consent rules (`GDPR`, `CCPA`, `CASL`, `APPs`, `DPDP`) in `markets.ts`.
  - Implement exact `LegacyLeadCreateSchema` preserving the 17 standard keys from `server.js` (`contact`, `company`, `email`, `phone`, `budget`, `systemInterest`, `market`, `value`, `source`, `location`, `flag`, `utm`, `role`, `brandAge`, `brandDesc`, `holdingBack`, `heardAbout`) and folding remaining keys into `customFields`.
  - Implement truthful `PublicationState` state-machine map and RBAC permission checks.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @intellivia/shared test && pnpm --filter @intellivia/shared typecheck`
Expected: PASS and exit 0.

- [ ] **Step 5: Commit**

```bash
git add packages/shared
git commit -m "feat(shared): add 7-country compliance matrix, RBAC, industry packs, and Zod contracts"
```

---

### Task 3: Multi-Tenant Core, Fail-Closed `tenantPlugin` & Auth/Workspace Guard *(Review Focus #1)*

**Files:**
- Create: `apps/api/src/plugins/tenant-plugin.ts`
- Create: `apps/api/src/plugins/auth-guard.ts`
- Create: `apps/api/src/models/{organization,workspace,workspace-member,user,refresh-token,consent-record,privacy-request}.model.ts`
- Create: `apps/api/src/modules/auth/{auth.service,auth.routes}.ts`
- Test: `apps/api/tests/tenant-isolation.test.ts`, `apps/api/tests/helpers/auth-test-app.ts`

**Interfaces:**
- Produces:
  - `MissingTenantScopeError`
  - `tenantPlugin(schema: mongoose.Schema): void`
  - `runWithSystemTenantBypass<T>(reason: string, fn: () => Promise<T>): Promise<T>` (uses `AsyncLocalStorage` strictly for explicit system cron jobs)
  - `WorkspaceContext`: `{ organizationId: string; workspaceId: string; userId: string; role: WorkspaceRole; dataRegion: DataRegion }`
  - Fastify `requireWorkspaceAuth(permissions?: Permission[])` preHandler
  - Auth routes: `POST /api/v1/auth/register`, `POST /api/v1/auth/login`, `POST /api/v1/auth/refresh`, `POST /api/v1/auth/logout`, `GET /api/v1/workspaces`

- [ ] **Step 1: Write the failing tests (including Review Focus #1 cross-tenant and aggregate leak tests)**

```ts
// apps/api/tests/tenant-isolation.test.ts
import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import { tenantPlugin, MissingTenantScopeError, runWithSystemTenantBypass } from '../src/plugins/tenant-plugin';
import { buildTestAppWithAuthMocks } from './helpers/auth-test-app';

describe('fail-closed tenant isolation & WorkspaceContext guard', () => {
  it('throws MissingTenantScopeError on find/updateOne/aggregate without workspaceId', async () => {
    const schema = new mongoose.Schema({ title: String });
    schema.plugin(tenantPlugin);
    const Model = mongoose.models.TenantProbe || mongoose.model('TenantProbe', schema);

    await expect(Model.find({})).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(Model.updateOne({ title: 'x' }, { title: 'y' })).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(Model.aggregate([{ $group: { _id: '$title' } }])).rejects.toBeInstanceOf(MissingTenantScopeError);
  });

  it('requires explicit workspaceId $match in aggregate unless wrapped in system bypass', async () => {
    const schema = new mongoose.Schema({ title: String });
    schema.plugin(tenantPlugin);
    const Model = mongoose.models.TenantProbe || mongoose.model('TenantProbe', schema);
    const wsId = new mongoose.Types.ObjectId();

    const agg = Model.aggregate([{ $match: { workspaceId: wsId } }]);
    await expect(runWithSystemTenantBypass('test-bypass', async () => agg.pipeline())).resolves.toBeDefined();
  });

  it('returns 403 when JWT user for Org A sends X-Workspace-Id belonging to Org B', async () => {
    const { app, tokenForUserA, workspaceBId } = await buildTestAppWithAuthMocks();
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/brand-kit',
      headers: { authorization: `Bearer ${tokenForUserA}`, 'x-workspace-id': workspaceBId },
    });
    expect(res.statusCode).toBe(403);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @intellivia/api test tests/tenant-isolation.test.ts`
Expected: FAIL with missing `tenant-plugin.ts` / `auth-guard.ts`.

- [ ] **Step 3: Implement `tenantPlugin`, core tenant/auth Mongoose models, Argon2/JWT rotation, and `requireWorkspaceAuth`**
  - Add indexed `workspaceId: ObjectId` in `tenantPlugin` and pre-hooks on `find`, `findOne`, `countDocuments`, `updateOne`, `updateMany`, `deleteOne`, `deleteMany`, `findOneAndUpdate`, `findOneAndDelete`, and `aggregate` that throw `MissingTenantScopeError` unless `workspaceId` filter/first-stage `$match.workspaceId` exists or `AsyncLocalStorage` system bypass is active.
  - Ensure `Organization` includes required `dataRegion` (`'uk-eu' | 'us-ca' | 'ap-au' | 'in'`) and `billingCountry` / `primaryCurrency` fields; verify `WorkspaceMember` membership before populating `req.workspaceContext`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @intellivia/api test tests/tenant-isolation.test.ts`
Expected: PASS (3 tests passed).

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/plugins apps/api/src/models apps/api/src/modules/auth apps/api/tests
git commit -m "feat(api): add fail-closed tenantPlugin, RBAC auth, and Organization/Workspace models"
```

---

### Task 4: AES-256-GCM Encrypted Integration Vault (`WorkspaceIntegration`), Dual-Mode Auth & Real Health Probe

**Files:**
- Create: `apps/api/src/models/workspace-integration.model.ts`
- Create: `apps/api/src/modules/integrations/{vault-crypto,integrations.service,integrations.routes}.ts`
- Test: `apps/api/tests/integration-vault.test.ts`

**Interfaces:**
- Produces:
  - `encryptSecrets(payload: Record<string, string>, hexMasterKey: string): EncryptedBlob` (`AES-256-GCM`, `{ ciphertext, iv, authTag, keyVersion }`)
  - `decryptSecrets(blob: EncryptedBlob, hexMasterKey: string): Record<string, string>`
  - `resolveProviderCredentials(workspaceId: string, provider: IntegrationProvider): Promise<{ mode: AuthMode; isByok: boolean; secrets: Record<string, string> }>`
  - `checkIntegrationHealth(workspaceId: string, integrationId: string, probeFn?: ProviderProbe): Promise<HealthResult>`
  - Routes: `GET /api/v1/integrations`, `POST /api/v1/integrations`, `POST /api/v1/integrations/:id/health`, `DELETE /api/v1/integrations/:id`

- [ ] **Step 1: Write the failing test**

```ts
// apps/api/tests/integration-vault.test.ts
import { describe, it, expect } from 'vitest';
import { encryptSecrets, decryptSecrets, evaluateIntegrationHealth } from '../src/modules/integrations/vault-crypto';

describe('AES-256-GCM integration vault & real health evaluation', () => {
  const key = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  it('encrypts secrets cleanly and detects authTag tampering', () => {
    const blob = encryptSecrets({ accessToken: 'EAAB-secret', appSecret: 'sec-123' }, key);
    expect(blob.ciphertext).not.toContain('EAAB-secret');
    expect(decryptSecrets(blob, key)).toEqual({ accessToken: 'EAAB-secret', appSecret: 'sec-123' });

    const tampered = { ...blob, authTag: '0'.repeat(blob.authTag.length) };
    expect(() => decryptSecrets(tampered, key)).toThrow();
  });

  it('deterministically flags expired tokens without Math.random()', () => {
    const expired = evaluateIntegrationHealth({
      tokenExpiresAt: new Date(Date.now() - 60_000),
      probeOk: true,
    });
    expect(expired.healthStatus).toBe('TOKEN_EXPIRED');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @intellivia/api test tests/integration-vault.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `WorkspaceIntegration` schema, AES-256-GCM `vault-crypto.ts`, Dual-Mode Auth resolver & health routes**
  - Support `authMode`: `'platform_managed' | 'oauth_managed' | 'byo_app_credentials' | 'system_user_token'` and `web_push` (VAPID) distinct from `expo_push` config; gate `x_twitter` analytics flag unless `tier === 'basic_plus' || authMode === 'byo_app_credentials'`.
  - Redact all secret fields in API list/get responses (never return plaintext keys to browser/mobile clients).

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @intellivia/api test tests/integration-vault.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/models/workspace-integration.model.ts apps/api/src/modules/integrations apps/api/tests/integration-vault.test.ts
git commit -m "feat(integrations): add AES-256-GCM vault, dual-mode auth, and deterministic health check"
```

---

### Task 5: Atomic `CreditLedger` Reservation/Refund & Dual Stripe/Razorpay Billing Router *(Review Focus #2)*

**Files:**
- Create: `apps/api/src/models/{credit-ledger,billing-event}.model.ts`
- Create: `apps/api/src/modules/billing/{credit-ledger.service,billing-router.service,gst-invoice.ts,billing.routes}.ts`
- Test: `apps/api/tests/billing-and-credits.test.ts`

**Interfaces:**
- Produces:
  - `InsufficientCreditsError` (`402`)
  - `reserveCredits(params: { organizationId: string; workspaceId: string; idempotencyKey: string; amount: number; category: CreditCategory; byokBypass?: boolean }): Promise<ReservationResult>`
  - `settleReservation(idempotencyKey: string): Promise<void>`
  - `refundReservation(idempotencyKey: string, reason: string): Promise<void>`
  - `selectPaymentGateway(country: TargetCountry): 'stripe' | 'razorpay'`
  - `buildIndiaGstInvoiceSummary(amountInrPaise: number, gstin?: string)` (18% GST SAC `998314`)
  - Routes: `GET /api/v1/billing/summary`, `POST /api/v1/billing/checkout`, `POST /api/v1/webhooks/stripe`, `POST /api/v1/webhooks/razorpay`

- [ ] **Step 1: Write the failing test (including Review Focus #2 concurrency & pre-flight refund)**

```ts
// apps/api/tests/billing-and-credits.test.ts
import { describe, it, expect } from 'vitest';
import { InMemoryAtomicCreditStore, CreditLedgerService } from '../src/modules/billing/credit-ledger.service';
import { selectPaymentGateway, buildIndiaGstInvoiceSummary } from '../src/modules/billing/billing-router.service';

describe('CreditLedger atomic reservations & dual billing router', () => {
  it('allows only one winner on concurrent spend and refunds cleanly on preflight failure', async () => {
    const ledger = new CreditLedgerService(new InMemoryAtomicCreditStore({ org1: 100 }));
    const [r1, r2] = await Promise.allSettled([
      ledger.reserveCredits({ organizationId: 'org1', workspaceId: 'ws1', idempotencyKey: 'job-1', amount: 80, category: 'ai_image' }),
      ledger.reserveCredits({ organizationId: 'org1', workspaceId: 'ws1', idempotencyKey: 'job-2', amount: 80, category: 'ai_image' }),
    ]);

    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
    const rejected = [r1, r2].filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(await ledger.getBalance('org1')).toBe(20);

    await ledger.refundReservation('job-1', 'CompliancePreflight blocked quiet hours');
    await ledger.refundReservation('job-1', 'duplicate refund call'); // idempotent
    expect(await ledger.getBalance('org1')).toBe(100);
  });

  it('routes India to Razorpay + 18% GST SAC 998314 and UK/US/EU/CA/AU/NZ to Stripe', () => {
    expect(selectPaymentGateway('IN')).toBe('razorpay');
    for (const c of ['GB', 'US', 'EU', 'CA', 'AU', 'NZ'] as const) {
      expect(selectPaymentGateway(c)).toBe('stripe');
    }
    const gst = buildIndiaGstInvoiceSummary(100000, '07ABCDE1234F1Z5'); // ₹1,000 base
    expect(gst.gstAmountPaise).toBe(18000);
    expect(gst.totalPaise).toBe(118000);
    expect(gst.sacCode).toBe('998314');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @intellivia/api test tests/billing-and-credits.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement atomic conditional MongoDB `findOneAndUpdate({ creditBalance: { $gte: amount } })` `CreditLedgerService`, Stripe/Razorpay checkout + webhook signature verification, and GST summary**
  - Enforce Organization-level credit pooling (`organizationId`), zero deduction when `byokBypass === true` (tenant uses BYOK keys), and idempotent Stripe/Razorpay webhook deduplication via `BillingEvent.providerEventId` unique index.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @intellivia/api test tests/billing-and-credits.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/models/credit-ledger.model.ts apps/api/src/models/billing-event.model.ts apps/api/src/modules/billing apps/api/tests/billing-and-credits.test.ts
git commit -m "feat(billing): implement atomic org CreditLedger and dual Stripe/Razorpay router"
```

---

### Task 6: Universal `BrandKit`, `IndustryPack` Seeding & Polymorphic `MarketingSubject` Catalog API

**Files:**
- Create: `apps/api/src/models/{brand-kit,marketing-subject}.model.ts`
- Create: `apps/api/src/modules/catalog/{brand-kit.service,subject.service,catalog.routes}.ts`
- Test: `apps/api/tests/catalog.test.ts`

**Interfaces:**
- Produces:
  - Routes: `GET/PUT /api/v1/brand-kit`, `GET /api/v1/industry-packs`, `POST /api/v1/brand-kit/apply-pack`
  - Routes: `GET/POST /api/v1/subjects`, `GET/PATCH/DELETE /api/v1/subjects/:id`

- [ ] **Step 1: Write the failing test**

```ts
// apps/api/tests/catalog.test.ts
import { describe, it, expect } from 'vitest';
import { buildCatalogPayload, validateSubjectByType } from '../src/modules/catalog/subject.service';

describe('BrandKit + polymorphic MarketingSubject catalog', () => {
  it('supports healthcare consultation in UK and D2C SKU in India with verified complianceFacts', () => {
    const clinic = validateSubjectByType({
      subjectType: 'profession_consultation',
      title: 'Private Dental Implant Consult',
      pricing: { amount: 150, currency: 'GBP', billingPeriod: 'one_time' },
      attributes: { practitioner: 'Dr. Smith', clinicCity: 'London' },
      complianceFacts: ['GDC registered clinic'],
    });
    const sku = validateSubjectByType({
      subjectType: 'product',
      title: 'Ayurvedic Hair Serum',
      pricing: { amount: 899, currency: 'INR', billingPeriod: 'one_time' },
      attributes: { sku: 'AHS-100', stock: 45 },
      complianceFacts: ['Dermatologically tested batch #42'],
    });
    expect(buildCatalogPayload(clinic).currency).toBe('GBP');
    expect(buildCatalogPayload(sku).attributes.sku).toBe('AHS-100');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @intellivia/api test tests/catalog.test.ts`
Expected: FAIL with missing `subject.service`.

- [ ] **Step 3: Implement `BrandKit` & `MarketingSubject` tenant-scoped schemas, Industry Pack bootstrapper, and CRUD endpoints**
  - Enforce `CREATOR` / `MARKETING_MANAGER` / `WORKSPACE_ADMIN` RBAC permissions on mutations and attach `tenantPlugin` to both models.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @intellivia/api test tests/catalog.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/models/brand-kit.model.ts apps/api/src/models/marketing-subject.model.ts apps/api/src/modules/catalog apps/api/tests/catalog.test.ts
git commit -m "feat(catalog): add BrandKit, IndustryPack apply-pack, and polymorphic MarketingSubject API"
```

---

### Task 7: 7-Market `CompliancePreflight` Engine & GDPR/DPDP/CCPA Consent/DSAR Service *(Review Focus #3)*

**Files:**
- Create: `apps/api/src/models/contact.model.ts` (uses `ConsentRecord` / `PrivacyRequest` from Task 3)
- Create: `apps/api/src/modules/compliance/{preflight.service,dsar.service,compliance.routes}.ts`
- Test: `apps/api/tests/compliance-preflight.test.ts`

**Interfaces:**
- Produces:
  - `checkRecipientCompliance(input: { workspace: WorkspaceComplianceConfig; contact: ContactComplianceState; channel: DirectChannel; nowUtc: Date; dltTemplateId?: string }): ComplianceDecision` (`{ allowed: boolean; code?: string; deferUntilUtc?: Date }`)
  - Routes: `POST /api/v1/contacts/import`, `POST /api/v1/contacts/:id/consent`, `POST /api/v1/compliance/dsar/export`, `POST /api/v1/compliance/dsar/erase`

- [ ] **Step 1: Write the failing test (including Review Focus #3 recipient timezone, CASL expiry, DLT, and DSAR erasure)**

```ts
// apps/api/tests/compliance-preflight.test.ts
import { describe, it, expect } from 'vitest';
import { checkRecipientCompliance } from '../src/modules/compliance/preflight.service';

describe('Global + India CompliancePreflight gate', () => {
  const baseWs = { country: 'IN', dltEntityId: '1701123456', a2p10dlcApproved: true, emailDkimVerified: true };

  it('blocks India promotional SMS after 21:00 IST even if UTC is afternoon', () => {
    // 16:30 UTC === 22:00 IST (outside 09:00-21:00 IST)
    const res = checkRecipientCompliance({
      workspace: baseWs,
      contact: { country: 'IN', timezone: 'Asia/Kolkata', smsOptIn: true, emailOptIn: true, whatsappOptIn: true },
      channel: 'sms',
      dltTemplateId: '11079988',
      nowUtc: new Date('2027-01-01T16:30:00Z'),
    });
    expect(res.allowed).toBe(false);
    expect(res.code).toBe('QUIET_HOURS_DEFERRED');
    expect(res.deferUntilUtc).toBeDefined();
  });

  it('fails closed when US SMS lacks A2P 10DLC, IN SMS lacks DLT templateId, CA implied consent >24mo, or timezone missing', () => {
    const missingTz = checkRecipientCompliance({
      workspace: baseWs,
      contact: { country: 'GB', timezone: '', smsOptIn: true, emailOptIn: true, whatsappOptIn: true },
      channel: 'sms',
      nowUtc: new Date('2027-01-01T12:00:00Z'),
    });
    expect(missingTz.allowed).toBe(false);
    expect(missingTz.code).toBe('MISSING_RECIPIENT_TIMEZONE');

    const caslExpired = checkRecipientCompliance({
      workspace: { ...baseWs, country: 'CA' },
      contact: {
        country: 'CA',
        timezone: 'America/Toronto',
        emailOptIn: true,
        caslConsentType: 'implied',
        caslConsentedAt: new Date('2024-01-01T00:00:00Z'),
      },
      channel: 'email',
      nowUtc: new Date('2027-01-01T16:00:00Z'),
    });
    expect(caslExpired.allowed).toBe(false);
    expect(caslExpired.code).toBe('CASL_IMPLIED_EXPIRED');

    const missingDlt = checkRecipientCompliance({
      workspace: baseWs,
      contact: { country: 'IN', timezone: 'Asia/Kolkata', smsOptIn: true },
      channel: 'sms',
      nowUtc: new Date('2027-01-01T08:00:00Z'),
    });
    expect(missingDlt.code).toBe('MISSING_DLT_TEMPLATE_ID');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @intellivia/api test tests/compliance-preflight.test.ts`
Expected: FAIL with missing `preflight.service`.

- [ ] **Step 3: Implement recipient-local timezone calculation (`Intl.DateTimeFormat`), 7-country rules, and DSAR export/erasure**
  - Enforce global opt-out suppression lists (`suppressedChannels[]`), US A2P 10DLC status, India TRAI DLT (`dltEntityId` + `dltTemplateId`), CASL 24-month implied consent window, and anonymizing DSAR erasure with immutable `PrivacyRequest` audit log.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @intellivia/api test tests/compliance-preflight.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/models/contact.model.ts apps/api/src/modules/compliance apps/api/tests/compliance-preflight.test.ts
git commit -m "feat(compliance): add 7-country CompliancePreflight and GDPR/DPDP DSAR engine"
```

---

### Task 8: `api.intelliviaai.com` Legacy 32-Route Bridge & Idempotent `db.json` Migration *(Review Focus #4)*

**Files:**
- Create: `apps/api/src/plugins/cors.ts`
- Create: `apps/api/src/models/legacy-records.model.ts` (maps `blogs`, `portfolio`, `leads`, `forms`, `submissions`, `templates`, `notifications`, `events`, `queue`, `failed_webhooks`, `circuit_breakers`, `integration_checks` scoped to `workspaceId` with legacy string `id` index)
- Create: `apps/api/src/modules/legacy-bridge/{legacy.service,legacy.routes}.ts`
- Create: `apps/api/src/scripts/migrate-db-json.ts`
- Test: `apps/api/tests/legacy-bridge.test.ts`, `apps/api/tests/helpers/legacy-test-app.ts`

**Interfaces:**
- Produces:
  - `migrateLegacyDbJson(params: { snapshot: Record<string, unknown[]>; organizationId: string; workspaceId: string; store: LegacyStore }): Promise<{ migratedCounts: Record<string, number> }>`
  - All 32 legacy HTTP endpoints under `/api/*` (`blogs` x4, `portfolio` x4, `auth/login` x1, `leads` x4, `chat`/`leads/chatbot`/`chat-events` x3, `forms` x4, `submissions` x1, `templates` x6, `notifications` x2, `system-health` x2, `events` x1)

- [ ] **Step 1: Write the failing test (including Review Focus #4 & idempotent migration)**

```ts
// apps/api/tests/legacy-bridge.test.ts
import { describe, it, expect } from 'vitest';
import { buildLegacyTestApp, createEmptyMigrationFixture } from './helpers/legacy-test-app';
import { migrateLegacyDbJson } from '../src/scripts/migrate-db-json';

describe('api.intelliviaai.com 32-route bridge & db.json migration', () => {
  it('accepts POST /api/leads from https://intelliviaai.com without Turnstile and preserves customFields', async () => {
    const app = await buildLegacyTestApp();
    const res = await app.inject({
      method: 'POST',
      url: '/api/leads',
      headers: { origin: 'https://intelliviaai.com' },
      payload: {
        contact: 'Jane Doe',
        company: 'Acme UK',
        email: 'jane@acme.co.uk',
        budget: '$100k',
        brandAge: '2 years',
        customQuizQ: 'brand scaling',
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.id).toMatch(/^L-/);
    expect(body.customFields.customQuizQ).toBe('brand scaling');
    expect(typeof body.leadScore).toBe('number');
  });

  it('rejects untrusted Origin on POST /api/chat and requires JWT on GET /api/leads & GET /api/system-health', async () => {
    const app = await buildLegacyTestApp();
    const badChat = await app.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { origin: 'https://evil.example' },
      payload: { messages: [{ role: 'user', content: 'hi' }] },
    });
    expect(badChat.statusCode).toBe(403);

    expect((await app.inject({ method: 'GET', url: '/api/leads' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/system-health' })).statusCode).toBe(401);
  });

  it('idempotently migrates all 12 db.json collections into intellivia-hq without duplicating on re-run', async () => {
    const { store, orgId, wsId } = await createEmptyMigrationFixture();
    const snapshot = { leads: [{ id: 'L-1', contact: 'A' }], templates: [{ id: 'tmpl-1', isDefault: true, name: 'T' }] };
    const first = await migrateLegacyDbJson({ snapshot, organizationId: orgId, workspaceId: wsId, store });
    const second = await migrateLegacyDbJson({ snapshot, organizationId: orgId, workspaceId: wsId, store });
    expect(first.migratedCounts.leads).toBe(1);
    expect(second.migratedCounts.leads).toBe(0); // upserted cleanly, zero duplicates
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @intellivia/api test tests/legacy-bridge.test.ts`
Expected: FAIL with missing `legacy.routes.ts` / `migrate-db-json.ts`.

- [ ] **Step 3: Implement strict CORS plugin, all 32 legacy HTTP route handlers scoped to `intellivia-hq`, and CLI/importable `migrate-db-json.ts`**
  - Verify `POST /api/submissions` applies `linkedRecord.mapping`, updates `lead.value`, cancels pending `intake_nudge_step1..3` jobs, and fires `lead.form.completed`.
  - Verify `DELETE /api/templates/:id` returns `403` when `isDefault === true`; `GET /api/system-health` reads real MongoDB/BullMQ counts (`queue_depth`, `dead_letter_count`, real `integration_checks`) with zero `Math.random()`; `POST /api/auth/login` verifies real user credentials against `User`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @intellivia/api test tests/legacy-bridge.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/plugins/cors.ts apps/api/src/models/legacy-records.model.ts apps/api/src/modules/legacy-bridge apps/api/src/scripts/migrate-db-json.ts apps/api/tests/legacy-bridge.test.ts
git commit -m "feat(legacy): add 32-route api.intelliviaai.com bridge and idempotent db.json migrator"
```

---

### Task 9: `UnifiedAIService`, `ClaimGuard` & Zero-RAM Creative Visual Service

**Files:**
- Create: `apps/api/src/modules/ai-studio/{unified-ai.service,claim-guard,creative-studio.service,ai-studio.routes}.ts`
- Create: `apps/web/src/app/api/og/creative/route.tsx` (`@vercel/og` edge template renderer)
- Test: `apps/api/tests/ai-claim-guard.test.ts`

**Interfaces:**
- Produces:
  - `auditGeneratedCopy(text: string, rules: { prohibitedClaims: string[]; complianceFacts: string[]; disclaimer?: string }): { passed: boolean; violations: string[]; outputWithDisclaimer: string }`
  - `UnifiedAIService.generatePostVariations({ workspaceId, organizationId, brandKit, subject, channel, locale, prompt }): Promise<GeneratedVariation>` (reserves `CreditLedger` unless BYOK; refunds if LLM fails)
  - `buildEdgeRenderUrl(params: { webBaseUrl: string; headline: string; subhead?: string; primaryColor: string; format: '1:1' | '4:5' | '9:16' | '16:9' }): string` + `CreativeStudioService` (`generateGeminiVisual`, `createR2PresignedUpload`)
  - Routes: `POST /api/v1/ai/copy`, `POST /api/v1/ai/image`, `POST /api/v1/media/presign`

- [ ] **Step 1: Write the failing test**

```ts
// apps/api/tests/ai-claim-guard.test.ts
import { describe, it, expect } from 'vitest';
import { auditGeneratedCopy } from '../src/modules/ai-studio/claim-guard';
import { buildEdgeRenderUrl } from '../src/modules/ai-studio/creative-studio.service';

describe('ClaimGuard & Vercel Edge creative URL builder', () => {
  it('flags prohibited claims case-insensitively and appends mandatory disclaimer', () => {
    const res = auditGeneratedCopy('100% guaranteed cure for joint pain!', {
      prohibitedClaims: ['guaranteed cure', 'miracle'],
      complianceFacts: ['Physiotherapy consultation in London'],
      disclaimer: 'Results vary. Consult a clinician.',
    });
    expect(res.passed).toBe(false);
    expect(res.violations).toContain('guaranteed cure');
    expect(res.outputWithDisclaimer).toContain('Results vary. Consult a clinician.');
  });

  it('offloads poster rendering to Vercel Edge @vercel/og URL with explicit aspect ratio dimensions', () => {
    const url = buildEdgeRenderUrl({
      webBaseUrl: 'https://app.intelliviaai.com',
      headline: 'Spring Checkup',
      primaryColor: '#0F172A',
      format: '4:5',
    });
    expect(url).toMatch(/^https:\/\/app\.intelliviaai\.com\/api\/og\/creative\?/);
    expect(url).toContain('w=1080');
    expect(url).toContain('h=1350');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @intellivia/api test tests/ai-claim-guard.test.ts`
Expected: FAIL with missing `claim-guard` / `creative-studio.service`.

- [ ] **Step 3: Implement `ClaimGuard`, multi-provider `UnifiedAIService`, R2 presigned uploads, and `@vercel/og` edge route in `apps/web`**
  - Set `@vercel/og` `export const runtime = 'edge'` in `apps/web/src/app/api/og/creative/route.tsx` covering `1:1` (`1080x1080`), `4:5` (`1080x1350`), `9:16` (`1080x1920`), and `16:9` (`1200x675`).

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @intellivia/api test tests/ai-claim-guard.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/ai-studio apps/web/src/app/api/og apps/api/tests/ai-claim-guard.test.ts
git commit -m "feat(ai-studio): add ClaimGuard, UnifiedAIService, R2 presign, and @vercel/og offload"
```

---

### Task 10: Outbox, BullMQ `apps/worker`, Truthful Social Publishers & Direct Messaging Dispatch *(Review Focus #5)*

**Files:**
- Create: `apps/api/src/models/{social-post,outbox-event,delivery-receipt}.model.ts`
- Create: `apps/api/src/modules/social/{social-post.service,social.routes}.ts`
- Create: `apps/api/src/modules/messaging/{messaging.service,messaging.routes}.ts`
- Create: `apps/worker/src/{index,poller/outbox-poller}.ts`
- Create: `apps/worker/src/queues/{social-publish,omnichannel-dispatch}.worker.ts`
- Create: `apps/worker/src/providers/{meta,linkedin,gbp,youtube,x,whatsapp-cloud,email,twilio-sms,dlt-sms}.adapter.ts`
- Test: `apps/worker/tests/truthful-publishing.test.ts`

**Interfaces:**
- Produces:
  - `SocialPostStateMachine.transition(current, next, evidence?)` (throws unless `PUBLISHED` includes non-empty `externalPostId`)
  - `executeSocialDispatchJob(jobData, adapters, repo): Promise<DispatchOutcome>` (`PUBLISHED | PARTIAL | DELIVERY_UNKNOWN | FAILED`)
  - `executeDirectMessageJob(jobData, preflight, creditLedger, sender): Promise<DeliveryReceiptRecord>` (never `simulated_success`)
  - Routes: `GET/POST /api/v1/social/posts`, `POST /api/v1/social/posts/:id/submit`, `POST /api/v1/social/posts/:id/approve`, `POST /api/v1/social/posts/:id/schedule`, `POST /api/v1/messaging/send`

- [ ] **Step 1: Write the failing test (including Review Focus #5 timeout & multi-target partial outcomes)**

```ts
// apps/worker/tests/truthful-publishing.test.ts
import { describe, it, expect, vi } from 'vitest';
import { executeSocialDispatchJob } from '../src/queues/social-publish.worker';
import { executeDirectMessageJob } from '../src/queues/omnichannel-dispatch.worker';

describe('Truthful social publication & direct message execution', () => {
  it('marks DELIVERY_UNKNOWN on network timeout and PARTIAL when Meta succeeds but IG fails', async () => {
    const timeoutOutcome = await executeSocialDispatchJob({
      postId: 'p1',
      workspaceId: 'ws1',
      targets: [{ provider: 'meta_fb', integrationId: 'i1' }],
      leaseToken: 'lease-1',
    }, {
      meta_fb: { publish: vi.fn().mockRejectedValue(Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' })) },
    });
    expect(timeoutOutcome.nextState).toBe('DELIVERY_UNKNOWN');

    const partialOutcome = await executeSocialDispatchJob({
      postId: 'p2',
      workspaceId: 'ws1',
      targets: [{ provider: 'meta_fb', integrationId: 'i1' }, { provider: 'meta_ig', integrationId: 'i2' }],
      leaseToken: 'lease-2',
    }, {
      meta_fb: { publish: vi.fn().mockResolvedValue({ externalPostId: 'fb_999' }) },
      meta_ig: { publish: vi.fn().mockRejectedValue(new Error('IG container error')) },
    });
    expect(partialOutcome.nextState).toBe('PARTIAL');
    expect(partialOutcome.targetResults[0].externalPostId).toBe('fb_999');
  });

  it('records real FAILED DeliveryReceipt without simulated_success when SMS provider errors', async () => {
    const receipt = await executeDirectMessageJob({
      workspaceId: 'ws1',
      organizationId: 'org1',
      channel: 'sms',
      contactId: 'c1',
      dltTemplateId: '110799',
    }, {
      preflight: () => ({ allowed: true }),
      send: vi.fn().mockRejectedValue(new Error('Twilio 21610 unsubscribed')),
      refundCredit: vi.fn(),
    });
    expect(receipt.status).toBe('FAILED');
    expect(receipt.errorMessage).toContain('Twilio 21610');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @intellivia/worker test tests/truthful-publishing.test.ts`
Expected: FAIL with missing worker files.

- [ ] **Step 3: Implement Outbox poller, BullMQ `apps/worker` (`--max-old-space-size=128`, concurrency `2`), social state machine, and Phase 1 social/messaging adapters**
  - Enforce Redis lease lock (`intellivia:lease:post:${postId}`) during `DISPATCHING`, require `APPROVER` / `WORKSPACE_ADMIN` / `ORG_OWNER` RBAC for `/approve` & `/schedule`, and verify `CompliancePreflight` + `CreditLedger` before every direct message send.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @intellivia/worker test tests/truthful-publishing.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/models/social-post.model.ts apps/api/src/models/outbox-event.model.ts apps/api/src/models/delivery-receipt.model.ts apps/api/src/modules/social apps/api/src/modules/messaging apps/worker
git commit -m "feat(worker): add transactional outbox, truthful social state machine, and omnichannel dispatch"
```

---

### Task 11: Modular `apps/web` SaaS Shell on Vercel (`app.intelliviaai.com`) & `apps/mobile` Workspace Skeleton

**Files:**
- Create: `apps/web/src/app/{layout.tsx,(auth)/login/page.tsx,(dashboard)/page.tsx,(dashboard)/onboarding/page.tsx,(dashboard)/brand-kit/page.tsx,(dashboard)/catalog/page.tsx,(dashboard)/studio/page.tsx,(dashboard)/calendar/page.tsx,(dashboard)/approvals/page.tsx,(dashboard)/integrations/page.tsx,(dashboard)/billing/page.tsx,(dashboard)/compliance/page.tsx}`
- Create: `apps/web/src/components/{shell/app-shell.tsx,workspace-switcher/workspace-switcher.tsx,guard/role-gate.tsx}`
- Create: `apps/web/src/lib/api-client.ts`
- Create: `apps/mobile/app.json`, `apps/mobile/src/App.tsx` (imports `@intellivia/shared` contracts cleanly so mobile monorepo CI builds without error ahead of Phase 4 UI parity)
- Test: `apps/web/tests/shell-rbac.test.tsx`

**Interfaces:**
- Consumes: `@intellivia/shared` (`WORKSPACE_ROLES`, `roleHasPermission`, `INDUSTRY_PACKS`, `getRegulationProfile`) and `apps/api` `/api/v1/*` endpoints (forwarding `X-Workspace-Id` from selected workspace).

- [ ] **Step 1: Write the failing test**

```tsx
// apps/web/tests/shell-rbac.test.tsx
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ApprovalActionBar } from '../src/components/guard/role-gate';

describe('Modular Web Shell RBAC & Branded Client Approver View', () => {
  it('hides destructive publish buttons for CREATOR and shows 1-click Approve for client APPROVER', () => {
    render(<ApprovalActionBar role="CREATOR" postStatus="PENDING_APPROVAL" onApprove={() => {}} />);
    expect(screen.queryByRole('button', { name: /Approve & Schedule/i })).toBeNull();

    render(<ApprovalActionBar role="APPROVER" postStatus="PENDING_APPROVAL" onApprove={() => {}} />);
    expect(screen.getByRole('button', { name: /Approve & Schedule/i })).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @intellivia/web test tests/shell-rbac.test.tsx`
Expected: FAIL with missing `role-gate.tsx`.

- [ ] **Step 3: Implement modular App Router pages (`< 300 lines` per component file — zero monoliths), `X-Workspace-Id` API client, Client Approval Queue, Billing (`Stripe`/`Razorpay`), Integrations Dual-Mode setup, and `apps/mobile` shared-contract smoke entry**

- [ ] **Step 4: Run web tests, typecheck, and production Next.js build**

Run: `pnpm --filter @intellivia/web test && pnpm turbo typecheck build --filter=@intellivia/shared --filter=@intellivia/api --filter=@intellivia/worker --filter=@intellivia/web`
Expected: All unit/integration tests pass, TypeScript clean, and Next.js production bundle builds cleanly (`0` errors).

- [ ] **Step 5: Commit**

```bash
git add apps/web apps/mobile
git commit -m "feat(web,mobile): add modular SaaS web shell, branded approval queue, and mobile contract skeleton"
```

---

## End-of-Plan Verification Checklist

Before declaring Phase 1 complete:
1. Run full monorepo suite: `pnpm turbo test typecheck lint build` — all packages & apps exit `0`.
2. Start local integration smoke test (without touching CRM databases or installing local `mongod` on Lightsail) verifying:
   - `assertRedisNoEviction` fails fast on `allkeys-lru` and boots on `noeviction` DB `2`.
   - Idempotent `migrate-db-json.ts` run imports `db.json` cleanly into `intellivia-hq` workspace.
   - `POST /api/leads` on legacy route succeeds without Turnstile, while `GET /api/leads` fails closed (`401`) without JWT.
3. Verify `apps/api` and `apps/worker` heap headroom under `--max-old-space-size=128` stays within the `<= 250 MB` Lightsail budget.
