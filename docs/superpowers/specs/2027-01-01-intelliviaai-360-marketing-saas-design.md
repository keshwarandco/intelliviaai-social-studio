# IntelliviaAI 360° Marketing Operating System — Enterprise SaaS Design Document

**Date:** 2027-01-01  
**Status:** Approved (`2027-01-01` — Ready for Implementation Planning)  
**Target Repository:** `https://github.com/keshwarandco/intelliviaai-social-studio.git`  
**Target Markets:** United Kingdom (UK), United States (US), Australia (AU), Canada (CA), Europe (EU), New Zealand (NZ), and India (IN)  
**Target Users:** Businesses, Agencies, E-Commerce/D2C Brands, Individual Professionals (Doctors, Lawyers, Consultants, Coaches, Architects, Realtors), and Multi-Brand Enterprises across **Web** and **Mobile (iOS & Android)**.

---

## 1. Intent & Why

IntelliviaAI currently operates a static marketing agency website (`https://intelliviaai.com` on Vercel) backed by a single-file, unauthenticated, JSON-backed prototype (`/home/ubuntu/intellivia-api/server.js` on AWS Lightsail `api.intelliviaai.com`), while the GitHub repository `keshwarandco/intelliviaai-social-studio` is empty (`0 KB`). Meanwhile, an existing internal CRM (`bharat-properties-crm`) demonstrated strong patterns for BullMQ queuing, truthful social publishing lifecycles, omnichannel messaging, and AI creative generation, but is single-tenant and hardcoded to Indian real estate.

The objective is to build **IntelliviaAI Social Studio** from the ground up as a **standalone, multi-tenant, enterprise-grade 360° Marketing SaaS platform**—completely decoupled from the existing CRM codebase—capable of running end-to-end marketing for **any product, profession, or business** globally (UK, US, AU, CA, EU, NZ, and India) on **Web and Mobile**.

---

## 2. Goals, Non-Goals, and Anti-Goals

### 2.1 Goals
1. **Clean-Slate Enterprise Multi-Tenant SaaS:** Complete workspace/tenant isolation (`organizationId` + `workspaceId`) on every database model, queue job, cache key, media folder, and encrypted OAuth integration.
2. **True 360° Marketing Coverage:** Strategy & AI Copy -> Creative Image/Video Studio -> Content Calendar & Approvals -> Organic Social -> Paid Ads + Closed-Loop CAPI -> Omnichannel Direct Messaging (WhatsApp, Email, SMS, RCS, Push) -> Funnels/Landing Pages & SEO -> Unified Social Inbox -> Journey Automation -> Multi-Touch Revenue Attribution.
3. **Industry-Agnostic Universal Catalog:** Polymorphic `MarketingSubject` + `BrandKit` + `IndustryPack` allowing E-Commerce SKUs, Medical/Legal consultations, Coaching packages, SaaS products, Restaurants, Agencies, or Real Estate listings to be marketed seamlessly without hardcoded vertical assumptions.
4. **Global + India Regional Compliance & Billing:** Native compliance, channel routing, quiet hours, tax, and currency support for UK, US, AU, CA, EU, NZ, and India.
5. **Web + Mobile Companion Parity:** Responsive Next.js SaaS Web App + Expo React Native Mobile App sharing a single Zod-typed contract layer.
6. **Seamless `api.intelliviaai.com` Continuity:** Replace the existing `intellivia-api` prototype behind `api.intelliviaai.com` while preserving 100% backwards-compatibility for live `intelliviaai.com` website routes.
7. **Zero-Rewrite Infrastructure Portability:** Develop safely within the current Lightsail server's memory envelope (`1.9 GiB` RAM) during Phase 1 via offloaded web/DB/storage/media, with Docker + 12-factor readiness for one-step migration to a dedicated server once functional.

### 2.2 Non-Goals
- Modifying, importing code from, or sharing a runtime database, MongoDB Atlas organization/cluster, URI, or credentials with `bharat-properties-crm` or `mobile-crm-repo`. (IntelliviaAI uses a brand-new dedicated `keshwarandco` MongoDB Atlas project; Bharat Properties may later onboard purely as a standard SaaS tenant via public APIs/OAuth.)
- Installing or running a local `mongod` instance on the shared `1.9 GiB` Lightsail host (excluded to protect host RAM/I/O stability).
- Rebuilding deep ERP/CRM back-office workflows (property inventory unit management, rent ledgers, conveyance deeds, sales commissions) inside IntelliviaAI.
- Supporting unofficial/TOS-violating WhatsApp scraping (Baileys) as the primary multi-tenant enterprise SaaS messaging transport in Western markets; official **Meta WhatsApp Business Cloud API (Embedded Signup)** is the canonical multi-tenant transport.

### 2.3 Anti-Goals (Failure Conditions)
- **No Global Singleton Configs:** Never store OAuth tokens, AI keys, or brand settings in unscoped global key-value records.
- **No Silent Mock Successes:** Never return `simulated_success`, fake `Math.random()` integration health checks, or auto-seed sample campaigns inside production GET endpoints.
- **No Hardcoded Local Dev Links or Brand Strings:** Never hardcode `localhost:5173`, specific cities, or single-company brand names in core services or templates.
- **No Monolithic 10k+ Line UI Files:** Enforce modular feature-sliced components and strict route-level code splitting.
- **No Lightsail OOM Regressions:** Never run RAM-heavy local video/FFmpeg transcoding, headless browsers, or unbounded worker concurrency on the shared `1.9 GiB` Lightsail host.

---

## 3. Architectural Constraints & Infrastructure Topology

### 3.1 Clean Isolation & Git Workflow
- All source code lives exclusively in `https://github.com/keshwarandco/intelliviaai-social-studio.git` (pushed directly to GitHub so development can continue cleanly from another MacBook without mixing into existing local CRM folders).
- Strict environment isolation: brand-new dedicated `keshwarandco` MongoDB Atlas organization/project (`intellivia_saas` database, M0 Free Dev/Staging → Flex/M10+ Production; zero shared CRM clusters/URIs and zero local `mongod` on Lightsail), separate Cloudflare R2 / AWS S3 bucket prefix (`intellivia-saas/`), and isolated Redis logical DB index `2` with `intellivia:*` key prefix (`[Architect's Call]`), verifying `maxmemory-policy = noeviction` on startup so BullMQ keys never evict and never collide with `bharat-crm-backend` queues (`bull:*`). Migration to Upstash/dedicated Redis requires only a `REDIS_URL` swap.

### 3.2 Initial Shared-Server Budget (`13.126.211.51` Lightsail) -> Dedicated Migration Path
The current Lightsail node has **2 vCPU and 1.9 GiB RAM** (with `bharat-crm-backend` consuming ~540 MB RSS and swap active). To keep `bharat-crm-backend` completely stable while developing IntelliviaAI:

| Tier | Where It Runs (Phase 1 Dev/Staging) | Lightsail RAM Impact | Migration Path (Dedicated Server) |
| :--- | :--- | :--- | :--- |
| **`apps/web` (SaaS Dashboard + Funnels)** | **Vercel** (`app.intelliviaai.com` + `go.intelliviaai.com`) | **0 MB** | Remains on Vercel CDN |
| **`apps/mobile` (iOS / Android)** | **Expo EAS / Native Builds** | **0 MB** | App Store / Play Store |
| **Database** | **Brand-New `keshwarandco` MongoDB Atlas Project** (`intellivia_saas` DB; M0 Free Dev → Flex/M10+ Prod; zero CRM reuse; co-located AWS region in Phase 1 `[Architect's Call]` + `dataRegion`) | **0 MB** | Dedicated Atlas M10+ / Global Regional Shards |
| **Media & Assets** | **Cloudflare R2 / AWS S3** (Presigned URLs) | **0 MB** | Same S3/R2 Bucket + CDN |
| **Creative & Video Rendering** | **Vercel Edge (`@vercel/og`/Satori) / Cloudinary** + Gemini / Runway `[Architect's Call]` | **0 MB** | Dedicated Worker Pool |
| **Redis (BullMQ + Rate Limits)** | **Lightsail Local Redis Logical DB `2`** (`intellivia:*`, `noeviction` checked) `[Architect's Call]` | **Shared (<15 MB)** | Dedicated Managed Redis / Upstash |
| **`apps/api` (Stateless HTTP + SSE)** | **Lightsail PM2** (port `3001`, `--max-old-space-size=128`) `[Architect's Call]` | **~80–110 MB** | Docker Container on New Host |
| **`apps/worker` (Lean BullMQ Consumers)** | **Lightsail PM2** (`--max-old-space-size=128`, concurrency `2`) `[Architect's Call]` | **~80–110 MB** | Auto-scaled Worker Containers |

Total Phase 1 Lightsail footprint (`~160–220 MB`) replaces the existing `intellivia-api` (`62 MB`) within a safe envelope while keeping `docker-compose.yml` + `Dockerfile` parity for instant migration to a dedicated 4–8 GiB+ AWS host.

---

## 4. Approaches Considered & Selected Architecture

### 4.1 Approaches Evaluated
1. **Approach A (Selected): TypeScript Turborepo Monorepo (`apps/web`, `apps/mobile`, `apps/api`, `apps/worker`, `packages/shared`)**
   - Single language (TypeScript) across Frontend, Mobile, API, Workers, and Shared Contracts.
   - Modular monolith API + isolated BullMQ worker process, containerized for zero-rewrite server migration.
   - **Trade-off:** Higher initial monorepo & strict tenant-scoping setup upfront, but prevents cross-runtime duplication, enables Web/Mobile schema parity, and scales cleanly on both constrained Phase 1 infra and dedicated clusters.
2. **Approach B (Rejected): Next.js Serverless API (Vercel) + Python FastAPI Worker Service (Lightsail)**
   - **Why rejected:** Splits business logic across TypeScript and Python, risks Vercel serverless timeouts on long-running webhooks/OAuth/streaming, and forces re-hosting the Next.js API layer when moving to a dedicated AWS server.
3. **Approach C (Rejected): Distributed Polyglot Microservices from Day 1 (5+ Services)**
   - **Why rejected:** Immediately exceeds the `1.9 GiB` Lightsail RAM budget during initial development and triples Phase 1 delivery latency without a large team.

---

## 5. System Architecture & Core Components

```mermaid
flowchart TB
    subgraph Clients["Clients (Zero Lightsail RAM)"]
        WEB["apps/web (Next.js App Router on Vercel)<br/>app.intelliviaai.com"]
        MOB["apps/mobile (Expo React Native)<br/>iOS & Android"]
        PUB["Static Site & Public Funnels<br/>intelliviaai.com"]
    end

    subgraph Edge["API & Realtime Boundary (api.intelliviaai.com)"]
        NGINX["Nginx Reverse Proxy + TLS"]
        API["apps/api (Modular Fastify + TypeScript)<br/>Auth | RBAC | Tenant Guard | Public Legacy Routes | Webhooks"]
    end

    subgraph Async["Async Execution Fabric (apps/worker)"]
        OUTBOX["Transactional Outbox Poller"]
        Q_SOC["BullMQ: social-publish"]
        Q_ADS["BullMQ: ads-sync & CAPI"]
        Q_MSG["BullMQ: omnichannel-dispatch"]
        Q_AI["BullMQ: ai-studio & video"]
        Q_SEQ["BullMQ: journey-sequences"]
        Q_INB["BullMQ: webhook-inbox"]
    end

    subgraph Data["Isolated Data & Storage"]
        MONGO[("MongoDB Atlas<br/>intellivia_saas")]
        REDIS[("Redis<br/>prefix: intellivia:*")]
        R2[("Cloudflare R2 / AWS S3<br/>Tenant Media CDN")]
    end

    WEB & MOB & PUB --> NGINX --> API
    API --> MONGO & REDIS & R2
    API --> OUTBOX --> REDIS
    REDIS --> Q_SOC & Q_ADS & Q_MSG & Q_AI & Q_SEQ & Q_INB
    Q_SOC & Q_ADS & Q_MSG & Q_AI & Q_SEQ & Q_INB --> MONGO & R2
```

---

## 6. Detailed Subsystem Design

### 6.1 Multi-Tenant Identity, Organization & Workspace Hierarchy
- **Hierarchy:** `Organization` (Billing & Agency Owner) → `Workspace` (1 Brand / Business / Client Account) → `WorkspaceMember` (User ↔ Workspace role binding).
  - Supports **Solo Businesses/Professionals** (1 Org = 1 Workspace) and **Marketing Agencies** like IntelliviaAI (1 Org managing 50+ client Workspaces with client-viewer portals and consolidated/pass-through billing).
- **RBAC Roles:** `ORG_OWNER`, `WORKSPACE_ADMIN`, `MARKETING_MANAGER`, `CREATOR` (drafts only, cannot publish), `APPROVER` (approves content & ad spend), `INBOX_AGENT`, `ANALYST_READONLY`.
- **Mandatory Tenant Isolation:**
  - Every API request resolves `WorkspaceContext` (`organizationId`, `workspaceId`, `userId`, `role`, `permissions`) via JWT + `X-Workspace-Id` header membership check (verified against `WorkspaceMember`).
  - A centralized Mongoose `tenantPlugin` requires `workspaceId` (`ObjectId`, indexed) on all workspace-owned schemas and injects `{ workspaceId }` into `find`, `findOne`, `countDocuments`, `updateOne`, `deleteOne`, and `aggregate` pipelines—failing closed with an explicit error if `workspaceId` is missing (unless an explicit system-cron context iterates tenant-by-tenant).
  - **Authentication:** Access JWT (`15m`, RS256/HS256) + Rotating Refresh Token (`30d`, HttpOnly cookie on web, SecureStore on mobile) + OAuth2 social login (Google/Microsoft) + MFA readiness + per-workspace Scoped API Keys for webhooks/Zapier.

### 6.2 Encrypted Integration Vault (`WorkspaceIntegration`) & Dual-Mode Auth
Replaces global singletons with per-workspace encrypted credentials supporting **Hybrid Platform-Managed Defaults + Optional BYOK Overrides** and **Dual-Mode App Authorization** (locked product decision):
- **Schema:** `{ workspaceId, provider, authMode ('platform_managed' | 'oauth_managed' | 'byo_app_credentials' | 'system_user_token'), accountExternalId, accountName, status, encryptedSecrets (AES-256-GCM ciphertext, iv, authTag, keyVersion), tokenExpiresAt, refreshExpiresAt, scopes, healthStatus, lastCheckedAt, lastError }`.
- **Dual-Mode Onboarding (Zero App-Review Deadlock):** Every major social/messaging/ads provider supports both:
  1. **1-Click OAuth / Meta Embedded Signup** (using IntelliviaAI master apps once approved, usable Day-1 in sandbox/test accounts), AND
  2. **BYO App Credentials / Business Manager System User Token** fallback so agencies or early businesses (including Bharat Properties) can operate immediately without waiting 2–8 weeks for third-party App Review.
- **Supported Providers:**
  - **Social & Content:** `meta` (FB Page + IG Business + Threads), `linkedin` (Org/Member + Ads), `google_business`, `youtube`, `tiktok`, `x_twitter` (organic posting included Phase 1; analytics read gated behind X Basic+ API tier or BYO X credentials), `pinterest`.
  - **Paid Ads:** `meta_ads`, `google_ads`, `linkedin_ads`, `tiktok_ads`.
  - **Direct Messaging (Hybrid Platform-Managed + BYOK):** `meta_whatsapp_cloud` (Tech Provider / System Token), `resend_email`, `aws_ses`, `resend_inbound_mx` / `ses_inbound_mx` (`reply+<token>@inbound.intelliviaai.com` webhook), `twilio_sms` (ISV A2P 10DLC US/CA + Alphanumeric Sender ID UK/EU/AU/NZ), `smsgatewayhub_dlt`, `msg91_dlt`, `gupshup_rcs`, `web_push` (outbound customer VAPID push on hosted funnels/sites `[Architect's Call]`). *(IntelliviaAI's own internal team alerts use `expo_push` inside `apps/mobile`—kept separate from outbound marketing providers `[Architect's Call]`.)*
  - **E-Commerce / Booking / Web:** `shopify`, `woocommerce`, `cal_com`, `google_calendar`, `google_search_console`, `wordpress`, `webflow`. *(Optional personal `gmail_oauth` / `m365_oauth` mailbox sync deferred to Phase 4.)*
- **Real Health Checks Only:** `/api/v1/integrations/:id/health` performs real token expiry verification and lightweight provider API checks (never `Math.random()`).

### 6.3 Backwards-Compatible `api.intelliviaai.com` Public & Agency Bridge
To preserve `https://intelliviaai.com` without downtime:
- Configure a designated `IntelliviaAI Flagship Workspace` (`slug: intellivia-hq`) in MongoDB Atlas and migrate existing `db.json` records across all 12 collections via a one-time idempotent migration script (preserving legacy string IDs such as `L-...`, `form-...`, `tmpl-...`, `sub-...`).
- **Legacy Anti-Bot Compatibility Rule:** Live `https://intelliviaai.com/script.js` posts raw JSON payloads to `POST /api/leads`, `POST /api/leads/chatbot`, and `POST /api/chat-events` **without** a Cloudflare Turnstile token. Therefore, legacy public intake endpoints MUST NOT require Turnstile until `intelliviaai.com` adds a widget; they are secured via strict Origin verification, per-IP rate limiting, Zod payload validation, and an optional honeypot field (`company_website`). All newly created IntelliviaAI hosted funnels (`go.intelliviaai.com/:slug`) require Turnstile.
- CORS enforces an explicit allowlist (`https://intelliviaai.com`, `https://www.intelliviaai.com`, `https://app.intelliviaai.com`, `https://go.intelliviaai.com`, `https://admin.intelliviaai.com`; `localhost` strictly disabled when `NODE_ENV=production`) and rejects disallowed origins rather than silently echoing `ALLOWED_ORIGINS[0]`.

#### 6.3.1 Legacy `api.intelliviaai.com` 32-Route Contract & `db.json` Migration Spec
All **32 existing HTTP handlers** from `/home/ubuntu/intellivia-api/server.js` (and `db.json` collections: `leads`, `forms`, `submissions`, `templates`, `blogs`, `portfolio`, `events`, `queue`, `failed_webhooks`, `circuit_breakers`, `integration_checks`, `notifications`) map to `intellivia-hq` as follows:

| Route Group | Legacy Endpoints | Access & Security Policy | Contract & Behavioral Requirements |
| :--- | :--- | :--- | :--- |
| **Public Read-Only** | `GET /api/blogs`, `GET /api/portfolio`, `GET /api/forms/:tokenOrId` | Unauthenticated allowed (scoped to `intellivia-hq`); JWT exposes drafts | Anonymous requests return only `status === 'published'` (`blogs`, `portfolio`) or `status === 'active'` matched by `token` (`forms`). Authenticated `intellivia-hq` users see all statuses and `submissionCount`. |
| **Public Intake & Chat** | `POST /api/leads`, `POST /api/leads/chatbot`, `POST /api/chat-events`, `POST /api/submissions`, `POST /api/chat` | Unauthenticated + Strict Origin + Rate Limit + Zod (no Turnstile gate on legacy routes) | `POST /api/leads` (`201`) accepts `contact`, `company`, `email`, `phone`, `budget`, `systemInterest`, `market`, `value`, `source`, `location`, `flag`, `utm`, `role`, `brandAge`, `brandDesc`, `holdingBack`, `heardAbout` + stores unknown keys in `customFields`; computes `leadScore`; fires `lead.created` outbox event. `POST /api/leads/chatbot` (`201`) maps `brandName`/`company`, `stage`, `challenge`, `transcript`, `source: 'website-chatbot'`. `POST /api/chat-events` (`201`) logs `{ opened, exchanges, leadCreated, referrer }`. `POST /api/submissions` (`201`) records `answers`, applies `linkedRecord.mapping` (incl. `budget` -> `value` heuristic), cancels pending `intake_nudge_step1..3` jobs, fires `lead.form.completed`. `POST /api/chat` proxies `{ messages }` with bounded token/turn caps through `UnifiedAIService`. |
| **Protected Admin (`intellivia-hq`)** | `POST /api/auth/login`; `POST/PUT/DELETE /api/blogs/:id`; `POST/PUT/DELETE /api/portfolio/:id`; `GET/PUT/DELETE /api/leads/:id`; `GET/POST/PUT /api/forms/:id`; `GET/POST/PUT/DELETE /api/templates/:id` + `POST /api/templates/:id/preview`; `GET/PUT /api/notifications/:id`; `GET /api/system-health`; `POST /api/system-health/dlq/retry-all`; `GET /api/events` | Strictly **fail-closed JWT + RBAC** (`401`/`403`) on non-public routes | `POST /api/auth/login` verifies hashed workspace user credentials (replacing `CRM_PASSWORD` fallback) and issues JWT tokens. `DELETE /api/templates/:id` preserves `403` guard when `isDefault === true`. `POST /api/templates/:id/preview` preserves `{ leadId, clientId, session }` variable rendering. `GET /api/system-health` returns real MongoDB/BullMQ counts (`queue_depth`, `dead_letter_count`, real `integration_checks`, `circuit_breakers`) with **zero `Math.random()` simulation**. All new multi-tenant SaaS endpoints live under `/api/v1/*`. |

### 6.4 Universal Brand Kit, Industry Packs & Polymorphic Catalog
To market **any product, profession, or business** cleanly:
1. **`BrandKit` (per Workspace):**
   - Visual Identity: primary/secondary/accent colors, light/dark logos, typography pair, watermark rules, default aspect ratios.
   - Brand Voice & Positioning: tone (`authoritative`, `warm`, `luxury`, `playful`, `clinical`, `hinglish_conversational`), target audience personas, value propositions, proof points, CTA styles.
   - Compliance Guardrails: custom `prohibitedClaims[]`, mandatory disclaimers (e.g., medical disclaimer for clinics, financial disclaimer for CAs/advisors, RERA badge if real estate), AI-disclosure toggle.
   - Multi-Locale Preferences: primary language (`en-GB`, `en-US`, `en-AU`, `en-CA`, `en-NZ`, `en-IN`, `fr`, `de`, `es`, `hi`), spelling variant (`en-GB` vs `en-US`), currency (`GBP`, `USD`, `EUR`, `CAD`, `AUD`, `NZD`, `INR`).
2. **`MarketingSubject` (Universal Offer/Catalog Item):**
   - Polymorphic core: `subjectType` (`product` | `service` | `profession_consultation` | `course_event` | `saas_plan` | `property` | `brand_story`).
   - Normalized fields: `title`, `subtitle`, `description`, `category`, `pricing` (`amount`, `currency`, `billingPeriod`, `discountLabel`), `landingUrl`, `bookingUrl`, `mediaAssets[]` (verified S3/R2 URLs), `attributes` (flexible typed metadata by vertical—e.g. SKU/stock for D2C, qualification/clinic hours for doctors, area/RERA for real estate), `complianceFacts` (authoritative claims allowed in AI copy).
3. **`IndustryPack` Registry (Configuration, Not Hardcoded Branches):**
   - Seeded templates for: `ecommerce_d2c`, `healthcare_clinic`, `legal_finance_advisory`, `coaching_education`, `local_hospitality_retail`, `b2b_saas`, `agency`, `real_estate`.
   - Each pack provides default content pillars, suggested campaign sequences, AI system-prompt templates, poster archetypes, and pre-built funnel templates.

### 6.5 Global + India Regional Compliance, Privacy & Dual Billing Engine
Driven by `CountryRegulationProfile` attached to each Workspace and each Contact's country/timezone (`GB`, `US`, `AU`, `CA`, `EU`, `NZ`, `IN`), plus **Single-Region Atlas + Application-Level Privacy Architecture** (`[Architect's Call]`):
- **Data Residency, Isolation & Privacy Readiness (`[Architect's Call]`):** Phase 1–3 runs on a **brand-new dedicated `keshwarandco` MongoDB Atlas cluster** (`intellivia_saas`, completely separate from any Bharat Properties CRM database/cluster), co-located with the Lightsail AWS region in Phase 1 (`ap-south-1`, `~2–5 ms` latency; configurable via `MONGODB_URI` to `eu-west-2` London at cutover if desired), encrypts sensitive fields/tokens at rest with AES-256-GCM, logs explicit consent/purpose (`ConsentRecord`), supports self-serve DSAR export and hard-delete/anonymization (`PrivacyRequest`), and stamps `Organization.dataRegion` (`uk-eu` | `us-ca` | `ap-au` | `in`) on creation so Phase 4 multi-region DB sharding requires no schema redesign.

| Market | Data Privacy & Consent | SMS / WhatsApp Transport & Rules | Email Rules | Billing & Tax (Locked Dual Router) |
| :--- | :--- | :--- | :--- | :--- |
| **UK & Europe (EU)** | UK GDPR / EU GDPR: lawful basis & timestamped opt-in audit, DSAR export & hard-delete/anonymization, EU AI transparency flag, cookie/pixel consent gate | Twilio / Telnyx Alphanumeric Sender ID + WhatsApp Cloud API; STOP/opt-out webhook auto-suppression; 08:00–20:00 recipient local quiet hours | PECR + GDPR explicit marketing consent; custom domain DKIM/SPF/DMARC; RFC 8058 1-click `List-Unsubscribe` | **Stripe Billing + Stripe Tax** (`GBP £`, `EUR €` — UK VAT / EU VAT + Reverse Charge VAT ID) |
| **United States (US)** | CCPA/CPRA opt-out link & deletion compliance | **Twilio ISV A2P 10DLC** (Brand/Campaign onboarding with EIN) & Toll-Free Verification; mandatory STOP/HELP handling; TCPA `08:00–21:00` local quiet hours | CAN-SPAM: verified sender domain, mandatory workspace physical postal address in footer, 1-click unsubscribe | **Stripe Billing + Stripe Tax** (`USD $` — US state sales tax) |
| **Canada (CA)** | PIPEDA + **CASL**: tracks `express` vs `implied` consent (24-month expiry alerts) | Twilio ISV A2P 10DLC / Toll-Free; bilingual EN/FR template support | CASL: explicit identification, physical address, instant working unsubscribe | **Stripe Billing + Stripe Tax** (`CAD C$` — GST/HST/PST) |
| **Australia & NZ** | Australian Privacy Act (APPs) + NZ Privacy Act 2020 | Spam Act 2003 / NZ Unsolicited Electronic Messages Act: registered Sender ID / functional opt-out | Mandatory unsubscribe within 5 business days (enforced immediately via webhook) | **Stripe Billing + Stripe Tax** (`AUD A$`, `NZD NZ$` — AU/NZ GST) |
| **India (IN)** | **DPDP Act 2023**: granular purpose consent, easy withdrawal, verifiable audit log | **TRAI DLT Engine** (SMSGatewayHub / MSG91): workspace `dltEntityId`, `senderHeader`, `dltTemplateId` validation + strict **09:00–21:00 IST** promotional curfew + WhatsApp Cloud + Gupshup RCS | Verified custom domain (Resend/SES), instant unsubscribe | **Razorpay Subscriptions + UPI Autopay** (`INR ₹`) + automated **18% GST & SAC Invoice PDFs** (with optional B2B `GSTIN`) |

- **Commercial Billing, Agency Pooling & Usage Metering (Locked Decisions):**
  - **Organization-Level Agency Billing (Phase 1–2):** Subscriptions and `CreditLedger` wallets pool at the `Organization` level (covering seats, workspaces, and platform messaging/AI/video usage); agencies bill their own clients off-platform, while Paid Ad Spend always bills directly to the client's Meta/Google/LinkedIn Ad Account. Optional **Stripe Connect / Razorpay Route** split-billing is deferred to Phase 4.
  - **Hybrid `CreditLedger` + BYOK:** Atomic MongoDB/Redis credit reservation before platform-managed operations (AI copy tokens, Gemini image renders, Runway video seconds, Email/SMS/WhatsApp sends) with automatic refund on pre-flight failure; workspaces configuring BYOK keys in `WorkspaceIntegration` bypass platform messaging/AI credit deductions at zero markup.

### 6.6 360° Marketing Execution Subsystems

1. **AI Strategy, Copy & Compliance Guard (`UnifiedAIService` + `ClaimGuard`):**
   - Multi-provider LLM router (`OpenAI`, `Google Gemini`, `Anthropic Claude`) with workspace-aware usage tracking, automatic failover, and deterministic structured JSON output (Zod validated).
   - **Zero-Hallucination Claim Guard:** Injects only verified `MarketingSubject.complianceFacts` and `BrandKit.prohibitedClaims` into prompts and runs a post-generation regex/semantic audit before saving drafts.
   - Multi-locale copy generator supporting UK/US/AU/CA/NZ English spelling, European languages (FR/DE/ES/NL/IT), and Indian English / Hinglish / Hindi.

2. **Creative Visual & Video Studio:**
   - **Zero-RAM Rendering Offload (`[Architect's Call]`):** Declarative template posters and multi-ratio brand cards render via **Vercel Edge (`@vercel/og`/Satori)** or **Cloudinary transformations** (`0 MB` Lightsail RAM), paired with **Gemini Image Generation** and **Runway `seedance2_5` Image-to-Video**.
   - **Multi-Format Aspect Ratios:** Auto-adapt creatives for `1:1` (Feed), `4:5` (IG/LinkedIn Portrait), `9:16` (Reels/TikTok/Shorts/Stories), and `16:9` (YouTube/Display Ads).
   - **Truthful Asset Provenance:** Every generated asset records `workspaceId`, `subjectId`, `provider`, `costCredits`, `mediaUrl` (R2/S3 CDN), and `isAiGenerated` metadata (for EU AI Act / platform transparency disclosures).

3. **Organic Social Engine & Truthful Publication Lifecycle:**
   - Retains the proven **truthful state machine**: `DRAFT` → `PENDING_APPROVAL` → `APPROVED` → `SCHEDULED` → `DISPATCHING` (lease-locked) → `PROVIDER_ACCEPTED` → `PUBLISHED` | `PARTIAL` | `DELIVERY_UNKNOWN` | `FAILED`.
   - Never marks a post `PUBLISHED` without a verified remote platform post ID (`postId`, `urn`, `tweetId`, `videoId`).
   - Supports multi-image carousels, Reels/Shorts video uploads, Stories, and first-comment scheduling across **Meta (FB + IG + Threads), LinkedIn, Google Business Profile, YouTube, TikTok, X/Twitter, Pinterest** *(X analytics reads gated behind X Basic+ or BYO X key)*.
   - **1-Tap Approval Flow & Client Portals:** Team creators draft/AI-generate posts; `APPROVER` / `ANALYST_READONLY` clients review via branded workspace login on `app.intelliviaai.com` (Phase 1) or custom-domain white-label portals (`portal.agency.com`, Phase 3) and mobile push notifications.

4. **Paid Ads Engine & Closed-Loop Conversions (CAPI):**
   - **Unified Ad Campaign Builder:** Create and manage campaigns across **Meta Marketing API** (`Objective -> Ad Set [Geo/Age/Interests/Lookalike] -> Ad Creative`), **Google Ads API** (Search/Performance Max/YouTube), and **LinkedIn Ads API** directly from IntelliviaAI.
   - **Boost Top Organic Winners:** One-click promotion of high-engagement organic posts into paid ads with workspace daily/lifetime spend caps and automatic pause rules if CPA exceeds threshold.
   - **Closed-Loop CAPI Feedback:** When a lead/contact converts in IntelliviaAI (via Funnel booking, Stripe/Razorpay checkout, or CRM webhook), `ads-sync` worker hashes PII (`SHA-256`) and fires **Meta Conversions API (CAPI)** and **Google Enhanced Conversions**, drastically lowering customer acquisition cost across UK/US/EU/AU/CA/NZ/IN ad auctions.

5. **Omnichannel Direct Messaging (`WhatsApp Cloud`, `Email`, `SMS`, `RCS`, `web_push`):**
   - Transactional Outbox + BullMQ worker with per-workspace rate limiters and provider circuit breakers.
   - Outbound marketing push uses standard browser **`web_push` (VAPID)** on tenant funnels/sites (`[Architect's Call]`), cleanly separated from internal team mobile notifications (`expo_push`).
   - **Fail-Closed Compliance Gates:** Before dispatching any recipient, `CompliancePreflight` checks: (a) non-suppressed/opt-in status, (b) country quiet hours in recipient timezone, (c) channel-specific prerequisites (Meta 24h window or approved template for WhatsApp; DLT IDs for India SMS; A2P 10DLC status for US/CA SMS; verified DKIM domain for Email).
   - **Strict Truthfulness:** Failed provider calls mark `DeliveryReceipt.status = 'FAILED'` with provider error code and trigger bounded backoff or dead-letter review — never `simulated_success`.

6. **Funnel, Landing Page, Booking, Custom CNAMEs & SEO Engine:**
   - **Hosted Funnels & Custom Domains (`[Architect's Call]`):** Publish visual block landing pages, lead-magnet pages, appointment booking pages (Cal.com / Google Calendar sync), and tracked short links on **`go.intelliviaai.com/:slug`** and **`go.intelliviaai.com/r/:code`** (plus optional `intelliviaai.com/p/*` rewrite), auto-injecting Meta Pixel, GA4, UTM capture, Cloudflare Turnstile, and GDPR cookie consent banner. Phase 3 unlocks automated tenant CNAME domains (`promo.clientbrand.com`, white-label `portal.agency.com`) via **Cloudflare for SaaS / Vercel Domains API**.
   - **SEO & Blog CMS:** AI keyword brief generator, structured JSON-LD schema generator, and multi-target publishing (native IntelliviaAI hosted blog, WordPress, Webflow, Shopify Blog, or Webhook).
   - **Local SEO & Review Desk:** Sync Google Business Profile reviews & ratings per location, draft brand-aligned replies via AI, and publish upon human approval.

7. **Visual Journey & Drip Automation Builder:**
   - Event-driven triggers: `contact.created`, `form.submitted`, `ad.lead_captured`, `tag.added`, `email.opened_or_clicked`, `whatsapp.replied`, `purchase.completed`, `inactivity.days`.
   - Flow nodes: `Delay / Wait Until Local Window`, `If/Else Condition (Country, Tag, Score, Reply Intent)`, `Send WhatsApp / Email / SMS`, `Publish Webhook / CRM Sync`, `Create Task`, `Exit Goal (Converted / Unsubscribed / Replied)`.

8. **Unified Omnichannel Social & Messaging Inbox:**
   - Aggregates WhatsApp conversations, Instagram/Facebook DMs, IG/FB/LinkedIn/YouTube public comments, Google Business reviews, **platform-hosted `Reply-To` MX inbound email replies (`reply+<token>@inbound.intelliviaai.com` via Resend/SES webhooks)**, and Website Chatbot transcripts in one real-time workspace inbox (`SSE` + Mobile `expo_push`). *(Personal Gmail/M365 OAuth mailbox sync is deferred to Phase 4.)*
   - Features: AI reply drafts grounded in `BrandKit` + `MarketingSubject`, sentiment tagging, lead qualification score, SLA breach alerts, and private internal team notes.

9. **Multi-Touch Revenue Attribution & Executive BI:**
   - Tracks UTM parameters, tracked short links (`go.intelliviaai.com/:code`), ad spend sync, and messaging cost against conversions (`Bookings`, `Orders`, `Deals`) using `First-Touch`, `Last-Touch`, and `Linear` attribution models.
   - Displays unified metrics in the workspace's chosen currency (`GBP`/`USD`/`EUR`/`CAD`/`AUD`/`NZD`/`INR`): `Total Ad + Msg Spend`, `CPL`, `CAC`, `ROAS`, `Organic vs Paid Pipeline`, and `Channel ROI`.

### 6.7 Mobile App (`apps/mobile` — Expo React Native)
Rather than stuffing a 12,000-line desktop UI onto a phone screen, `apps/mobile` focuses on **high-velocity mobile workflows**, powered by **`expo_push` exclusively for internal team alerts & approvals** (`[Architect's Call]`):
1. **Home Command & Live Alerts:** Spend pacing, ROAS alerts, overdue SLA inbox alerts, and daily AI briefing.
2. **1-Tap Approval Queue:** Push notification → swipe/tap to approve, edit caption, or reject scheduled social posts & ad creatives.
3. **Mobile Quick Studio:** Capture photo/video from device camera or gallery → auto-apply `BrandKit` template + generate localized AI caption/hashtags → publish or schedule immediately across channels.
4. **Unified Social & WhatsApp Inbox:** Real-time replies across WhatsApp, IG/FB DMs, comments, and GBP reviews with 1-tap AI draft assist.
5. **Campaign & Ads Control:** Launch quick audience broadcasts, view live progress, pause/resume/cancel campaigns or ad sets in an emergency.

---

## 7. Phased Delivery Roadmap (Architect-Sequenced)

### Phase 1: SaaS Control Plane, Global Compliance Core & Organic/Direct Execution
1. Initialize `keshwarandco/intelliviaai-social-studio` Turborepo (`apps/web`, `apps/mobile`, `apps/api`, `apps/worker`, `packages/shared`) + Docker & CI checks.
2. Multi-tenant `Organization` (`dataRegion`, org-level billing) / `Workspace` / `WorkspaceMember` RBAC + JWT/Refresh auth + `tenantPlugin` fail-closed isolation.
3. Encrypted `WorkspaceIntegration` vault with Dual-Mode Auth (OAuth + BYO/System Token fallback) + Hybrid `CreditLedger` (platform defaults + BYOK override) + Dual Billing Router (**Stripe + Stripe Tax** global `GBP/USD/EUR/CAD/AUD/NZD`, **Razorpay + 18% GST/SAC** India `INR`).
4. `BrandKit`, `IndustryPack` registry, and polymorphic `MarketingSubject` catalog.
5. `CountryRegulationProfile` compliance preflight (UK/EU GDPR, US A2P 10DLC/CAN-SPAM, CA CASL, AU/NZ Privacy, IN TRAI DLT/DPDP) + recipient timezone quiet hours + consent/DSAR erasure audit ledger.
6. Backwards-compatible 32-route `api.intelliviaai.com` legacy bridge for `intelliviaai.com` + idempotent migration of 12 `db.json` collections to single-region MongoDB Atlas on Lightsail (`--max-old-space-size=128` each for `api`/`worker` + Redis DB `2` `noeviction` verification).
7. Modular Web Shell (`app.intelliviaai.com` on Vercel + `@vercel/og`/Cloudinary offload): Workspace switcher, Branded client approval logins (`APPROVER`/`ANALYST_READONLY`), Brand Kit, Catalog, AI Copy & Image Studio, Content Calendar + Approval Queue, Meta/LinkedIn/GBP/YouTube/X Organic Publishing + Resend/SES Email & Meta WhatsApp Cloud / Twilio SMS / DLT SMS.

### Phase 2: Paid Ads Engine, Video Studio & Conversions API
1. Meta Ads, Google Ads, and LinkedIn Ads OAuth + Campaign/AdSet/Creative builder + organic post boosting.
2. Automated hourly Ad Spend & Metrics Sync (`CPC`, `CPM`, `CTR`, `CPL`, `ROAS`) + gated X Analytics (X Basic+ / BYO).
3. Server-side **Meta CAPI** & **Google Enhanced Conversions** closed-loop feedback on lead/checkout conversion.
4. Runway `seedance2_5` Image-to-Video integration + TikTok & Pinterest channel adapters + multi-format (`9:16`, `4:5`, `1:1`) visual generator.

### Phase 3: Unified Inbox, Visual Journey Builder, Funnels, White-Label CNAMEs & SEO
1. Unified Social & Messaging Inbox (WA + IG/FB DMs + Social Comments + GBP Reviews + `Reply-To` MX Email webhook `reply+<token>@inbound.intelliviaai.com` + Chatbot).
2. Visual Drag-and-Drop Journey Builder (branching conditions, quiet-hours wait, exit-on-goal).
3. Block Landing Page & Booking Funnel Builder (`go.intelliviaai.com/:slug` + automated custom CNAME domains `promo.clientbrand.com` and white-label client portals `portal.agency.com` via Cloudflare for SaaS / Vercel Domains API, Pixel/GA4, Turnstile, GDPR cookie banner) + AI SEO Blog CMS + GBP Review Responder + `web_push`.
4. Full-funnel Multi-Touch Attribution BI dashboard.

### Phase 4: Full Mobile Studio Parity, Dedicated Cluster & Enterprise Scale
1. Full `apps/mobile` Expo release (Approvals Queue, Camera-to-AI-Post Studio, Unified Inbox, Live Ads/Campaign Control, `expo_push` team notifications).
2. Provision dedicated AWS production cluster (separated API & Worker autoscaling + Managed Redis + Atlas M10+), zero-downtime cutover from the temporary Lightsail node, and load/security/GDPR audit hardening.
3. Enterprise add-ons: Multi-region MongoDB sharding via `Organization.dataRegion`, optional Gmail/M365 OAuth 2-way inbox sync, and optional Stripe Connect / Razorpay Route agency pass-through billing.

---

## 8. Items Left to the Builder

Unless overridden during review, the implementing team should settle:
- Specific UI component library choices inside `apps/web` (e.g., shadcn/ui + Tailwind tokens + Recharts/ApexCharts) and `apps/mobile` navigation structure (Expo Router tabs).
- Exact Zod validation schemas, MongoDB compound index definitions, and BullMQ backoff/concurrency numeric defaults within the Phase 1 Lightsail memory budget (`<= 250 MB` total for `api` + `worker`).
- Exact Playwright/Vitest/Node-test harness structure and CI lint/typecheck pipeline configuration.
