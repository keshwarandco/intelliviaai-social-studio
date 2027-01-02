# Phase 4 Dedicated AWS Cluster Cutover & Security Hardening Runbook

## 1. Purpose & Strict CRM Isolation
Migrates `apps/api` and `apps/worker` (`api.intelliviaai.com`) from the temporary `1.9 GiB` shared AWS Lightsail node (`bharat-crm-backend` co-hosted, `--max-old-space-size=128`) onto a dedicated ECS Fargate + Managed ElastiCache Redis + MongoDB Atlas M10+ cluster with zero downtime and zero impact on `bharat-crm-backend`.

## 2. Pre-Cutover Checklist
1. **Dedicated Atlas M10+ & Multi-Region URIs:**
   - Provision dedicated clusters under the `keshwarandco` MongoDB Atlas project (`uk-eu`, `us-ca`, `ap-au`, `in`) — never reuse Bharat Properties CRM clusters or URIs.
   - Set `DATA_REGION_STRICT=true` and populate `MONGODB_URI_UK_EU`, `MONGODB_URI_US_CA`, `MONGODB_URI_AP_AU`, and `MONGODB_URI_IN`.
2. **Managed Redis (`noeviction`):**
   - Confirm ElastiCache parameter group enforces `maxmemory-policy = noeviction` and TLS (`rediss://`).
   - Run `node infra/scripts/cutover-verify.mjs` against target ECS environment variables; exit status must be `0`.
3. **Secrets & Webhook Readiness:**
   - Confirm `JWT_SECRET` (`>= 32` chars), `VAULT_MASTER_KEY` (`64` hex chars), `RESEND_INBOUND_WEBHOOK_SECRET`, `META_WEBHOOK_APP_SECRET`, `EXPO_ACCESS_TOKEN`, `STRIPE_SECRET_KEY`, `RAZORPAY_KEY_ID`, and `RAZORPAY_KEY_SECRET` are injected via AWS Secrets Manager.

## 3. Zero-Downtime Cutover Procedure (Blue / Green)
1. **Dual-Worker Freeze Window (60s):** On Lightsail PM2, pause new scheduled outbox polling (`pm2 stop intellivia-worker`), allowing in-flight BullMQ jobs to drain safely.
2. **Atlas Snapshot / Live Connection Switch:** Verify Atlas M10+ primary healthy and start dedicated ECS Fargate `api` (`desired_count >= 2`) and `worker` (`DEPLOYMENT_MODE=dedicated`, `WORKER_CONCURRENCY=8`).
3. **ALB `/healthz` Warmup & DNS Cutover:** Verify ALB target group reports healthy (`GET /healthz` returns `200` with `mongo: true, redis: true`), then switch `api.intelliviaai.com` DNS alias to the ALB (TTL `60s`).
4. **Lightsail Decommission:** Monitor ECS logs & BullMQ queues for 24h, then remove `intellivia-api` / `intellivia-worker` from Lightsail without restarting or disturbing `bharat-crm-backend`.

## 4. Load & Memory Regression Verification
- Shared fallback verification (before any deploy modifying backend): combined dry-boot RSS under `--max-old-space-size=128` must remain `<= 250 MB`.
- Dedicated ECS load target: ALB idle timeout `300s` for `/api/v1/inbox/stream` SSE connections; p95 API latency `< 200ms` at `250 RPS`.

## 5. GDPR / UK-GDPR / India DPDP Audit Verification
- Verify `tenantPlugin` active on all workspace-scoped models (`missingTenantScopeError` enforced).
- Confirm DSAR export (`/api/v1/compliance/dsar/export`) and erasure (`/api/v1/compliance/dsar/erase`) redact raw email/phone PII while retaining hashed consent provenance.
- Confirm outbound customer `web_push` remains isolated from internal team `expo_push` device tokens.
