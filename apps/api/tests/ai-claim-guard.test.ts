import { createHmac } from 'node:crypto';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import mongoose from 'mongoose';
import { describe, expect, it, vi } from 'vitest';
import { CreditLedgerService, InMemoryAtomicCreditStore, InsufficientCreditsError } from '../src/modules/billing/credit-ledger.service.js';
import { BrandKitService, type BrandKitStore, type StoredBrandKit } from '../src/modules/catalog/brand-kit.service.js';
import { SubjectService, type StoredMarketingSubject, type SubjectStore } from '../src/modules/catalog/subject.service.js';
import { IntegrationError, type ResolvedProviderCredentials } from '../src/modules/integrations/integrations.service.js';
import { configureAuthGuard, signAccessToken } from '../src/plugins/auth-guard.js';
import { AiStudioError, auditGeneratedCopy } from '../src/modules/ai-studio/claim-guard.js';
import { buildEdgeRenderUrl, CreativeStudioService } from '../src/modules/ai-studio/creative-studio.service.js';
import { UnifiedAIService, type CredentialResolver } from '../src/modules/ai-studio/unified-ai.service.js';
import { registerAiStudioRoutes } from '../src/modules/ai-studio/ai-studio.routes.js';
import { VideoStudioService } from '../src/modules/ai-studio/video-studio.service.js';
import { InMemoryAiMediaJobStore } from '../src/modules/ai-studio/ai-media-job.store.js';
import { createLiveIntegrationProbe } from '../src/modules/integrations/live-probe.js';
import { createInMemoryAuthStore, TEST_JWT_SECRET } from './helpers/auth-test-app.js';

function makeInMemoryBrandKitStore(initial?: StoredBrandKit): BrandKitStore {
  const map = new Map<string, StoredBrandKit>();
  if (initial) map.set(initial.workspaceId, initial);
  return {
    async findByWorkspaceId(workspaceId) {
      return map.get(workspaceId) ?? null;
    },
    async upsertByWorkspaceId(workspaceId, data) {
      const now = new Date();
      const record = { ...(map.get(workspaceId) ?? {}), ...data, id: 'bk1', workspaceId, createdAt: now, updatedAt: now } as StoredBrandKit;
      map.set(workspaceId, record);
      return record;
    },
  };
}

function makeInMemorySubjectStore(initial?: StoredMarketingSubject): SubjectStore {
  const map = new Map<string, StoredMarketingSubject>();
  if (initial) map.set(initial.id, initial);
  return {
    async listByWorkspace(workspaceId) {
      return [...map.values()].filter((s) => s.workspaceId === workspaceId);
    },
    async findById(workspaceId, subjectId) {
      const found = map.get(subjectId);
      return found && found.workspaceId === workspaceId ? found : null;
    },
    async create(data) {
      const now = new Date();
      const created: StoredMarketingSubject = { ...data, id: 'subj-1', createdAt: now, updatedAt: now };
      map.set(created.id, created);
      return created;
    },
    async updateById() {
      return null;
    },
    async deleteById() {
      return false;
    },
  };
}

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

  it('escapes regex special characters in prohibited claims and avoids duplicate disclaimers', () => {
    const res = auditGeneratedCopy(
      'Get 100% (free)+ results today! Results vary. Consult a clinician.',
      {
        prohibitedClaims: ['100% (free)+', '[miracle]*'],
        complianceFacts: ['Physiotherapy consultation in London'],
        disclaimer: 'Results vary. Consult a clinician.',
      }
    );
    expect(res.passed).toBe(false);
    expect(res.violations).toEqual(['100% (free)+']);
    const occurrences = res.outputWithDisclaimer.split('Results vary. Consult a clinician.').length - 1;
    expect(occurrences).toBe(1);
  });

  it('checks complianceFacts alignment and passes clean copy', () => {
    const res = auditGeneratedCopy(
      'Book your Physiotherapy consultation in London with our licensed team.',
      {
        prohibitedClaims: ['guaranteed cure'],
        complianceFacts: ['Physiotherapy consultation in London', 'HCPC registered'],
        disclaimer: 'Clinical assessment required.',
      }
    );
    expect(res.passed).toBe(true);
    expect(res.violations).toEqual([]);
    expect(res.matchedFacts).toContain('Physiotherapy consultation in London');
    expect(res.unmatchedFacts).toContain('HCPC registered');
    expect(res.outputWithDisclaimer).toContain('Clinical assessment required.');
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

  it('maps all aspect ratios strictly and rejects unsafe webBaseUrl or invalid hex color', () => {
    expect(
      buildEdgeRenderUrl({
        webBaseUrl: 'https://app.intelliviaai.com',
        headline: 'Square',
        primaryColor: '#0F172A',
        format: '1:1',
      })
    ).toContain('w=1080&h=1080');

    expect(
      buildEdgeRenderUrl({
        webBaseUrl: 'https://app.intelliviaai.com',
        headline: 'Story',
        primaryColor: '#0F172A',
        format: '9:16',
      })
    ).toContain('w=1080&h=1920');

    expect(
      buildEdgeRenderUrl({
        webBaseUrl: 'https://app.intelliviaai.com',
        headline: 'Wide',
        primaryColor: '#0F172A',
        format: '16:9',
      })
    ).toContain('w=1200&h=675');

    expect(() =>
      buildEdgeRenderUrl({
        webBaseUrl: 'javascript:alert(1)',
        headline: 'Bad',
        primaryColor: '#0F172A',
        format: '1:1',
      })
    ).toThrow();

    expect(() =>
      buildEdgeRenderUrl({
        webBaseUrl: 'https://app.intelliviaai.com',
        headline: 'Bad Color',
        primaryColor: 'red',
        format: '1:1',
      })
    ).toThrow();
  });
});

describe('UnifiedAIService failover, credit ledger, BYOK & secret redaction', () => {
  it('fails over across providers, settles credits on success, and audits output', async () => {
    const ledger = new CreditLedgerService(new InMemoryAtomicCreditStore({ org1: 20 }));
    const integrationsService: CredentialResolver = {
      async resolveProviderCredentials(_ws, provider) {
        return { mode: 'platform_managed', isByok: false, secrets: { apiKey: `plat-${provider}-secret` } };
      },
    };

    const ai = new UnifiedAIService({
      integrationsService,
      creditLedgerService: ledger,
      adapters: {
        async openai() {
          throw new Error('upstream 503 with key plat-openai-secret');
        },
        async anthropic() {
          return {
            model: 'claude-3-5-haiku-latest',
            variations: [
              {
                headline: 'London Physio',
                body: 'Book a Physiotherapy consultation in London today.',
                cta: 'Book now',
                hashtags: ['#LondonPhysio'],
              },
            ],
          };
        },
      },
    });

    const result = await ai.generatePostVariations({
      workspaceId: 'ws1',
      organizationId: 'org1',
      channel: 'linkedin',
      locale: 'en-GB',
      brandKit: {
        brandName: 'CareClinic',
        prohibitedClaims: ['guaranteed cure'],
        mandatoryDisclaimers: ['Clinical assessment required.'],
      },
      subject: {
        id: 'sub1',
        title: 'Physiotherapy consultation in London',
        complianceFacts: ['Physiotherapy consultation in London'],
      },
      prompt: 'Promote spring appointments',
    });

    expect(result.isAiGenerated).toBe(true);
    expect(result.provider).toBe('anthropic');
    expect(result.costCredits).toBe(2);
    expect(result.claimAudit.passed).toBe(true);
    expect(result.claimAudit.outputWithDisclaimer).toContain('Clinical assessment required.');
    expect(result.attempts[0].ok).toBe(false);
    expect(result.attempts[0].error).not.toContain('plat-openai-secret');
    expect(await ledger.getBalance('org1')).toBe(18);
  });

  it('always refunds credits and redacts API keys when all providers fail', async () => {
    const ledger = new CreditLedgerService(new InMemoryAtomicCreditStore({ org1: 10 }));
    const integrationsService: CredentialResolver = {
      async resolveProviderCredentials(_ws, provider) {
        if (provider === 'openai') {
          return { mode: 'platform_managed', isByok: false, secrets: { apiKey: 'sk-super-secret-openai-key' } };
        }
        throw new IntegrationError(404, `No active integration for ${provider}`);
      },
    };

    const ai = new UnifiedAIService({
      integrationsService,
      creditLedgerService: ledger,
      adapters: {
        async openai() {
          throw new Error('401 invalid key sk-super-secret-openai-key');
        },
      },
    });

    let caught: Error | null = null;
    try {
      await ai.generatePostVariations({
        workspaceId: 'ws1',
        organizationId: 'org1',
        channel: 'meta_ig',
        prompt: 'Launch campaign',
      });
    } catch (err) {
      caught = err as Error;
    }

    expect(caught).not.toBeNull();
    expect(caught?.message).not.toContain('sk-super-secret-openai-key');
    expect(await ledger.getBalance('org1')).toBe(10);
  });

  it('bypasses credit deduction when using BYOK credentials and rejects empty balances otherwise', async () => {
    const ledger = new CreditLedgerService(new InMemoryAtomicCreditStore({ orgByok: 0, orgPaid: 1 }));
    const byokAi = new UnifiedAIService({
      integrationsService: {
        async resolveProviderCredentials() {
          return { mode: 'byo_app_credentials', isByok: true, secrets: { apiKey: 'sk-tenant-byok-key' } };
        },
      },
      creditLedgerService: ledger,
      adapters: {
        async openai() {
          return { model: 'gpt-4o-mini', variations: [{ body: 'BYOK copy output' }] };
        },
      },
    });

    const byokRes = await byokAi.generatePostVariations({
      workspaceId: 'ws1',
      organizationId: 'orgByok',
      channel: 'x_twitter',
      prompt: 'Announce feature',
    });
    expect(byokRes.isByok).toBe(true);
    expect(byokRes.costCredits).toBe(0);
    expect(await ledger.getBalance('orgByok')).toBe(0);

    const paidAi = new UnifiedAIService({
      integrationsService: {
        async resolveProviderCredentials() {
          return { mode: 'platform_managed', isByok: false, secrets: { apiKey: 'plat-key' } };
        },
      },
      creditLedgerService: ledger,
      adapters: {
        async openai() {
          throw new Error('Should not be called');
        },
      },
    });

    await expect(
      paidAi.generatePostVariations({
        workspaceId: 'ws1',
        organizationId: 'orgPaid',
        channel: 'x_twitter',
        prompt: 'Announce feature',
      })
    ).rejects.toBeInstanceOf(InsufficientCreditsError);
  });

  it('executes default fetch adapters across openai, anthropic, and google_gemini cleanly', async () => {
    const ledger = new CreditLedgerService(new InMemoryAtomicCreditStore({ org1: 30 }));
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify({ variations: [{ headline: 'OAI', body: 'OpenAI text' }] }) } }],
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            content: [{ type: 'text', text: JSON.stringify({ variations: [{ headline: 'ANT', body: 'Claude text' }] }) }],
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [
              { content: { parts: [{ text: JSON.stringify({ variations: [{ headline: 'GEM', body: 'Gemini text' }] }) }] } },
            ],
          }),
          { status: 200 }
        )
      );

    const ai = new UnifiedAIService({
      integrationsService: {
        async resolveProviderCredentials(_ws, provider) {
          return { mode: 'platform_managed', isByok: false, secrets: { apiKey: `key-${provider}` } };
        },
      },
      creditLedgerService: ledger,
      fetchImpl: fetchMock,
    });

    const r1 = await ai.generatePostVariations({ workspaceId: 'ws1', organizationId: 'org1', channel: 'meta_fb', prompt: 'p1', preferredProvider: 'openai' });
    const r2 = await ai.generatePostVariations({ workspaceId: 'ws1', organizationId: 'org1', channel: 'meta_fb', prompt: 'p2', preferredProvider: 'anthropic' });
    const r3 = await ai.generatePostVariations({ workspaceId: 'ws1', organizationId: 'org1', channel: 'meta_fb', prompt: 'p3', preferredProvider: 'google_gemini' });

    expect(r1.provider).toBe('openai');
    expect(r2.provider).toBe('anthropic');
    expect(r3.provider).toBe('google_gemini');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('retries generatePostVariations with the same idempotencyKey after a refunded failure', async () => {
    const ledger = new CreditLedgerService(new InMemoryAtomicCreditStore({ org1: 10 }));
    let calls = 0;
    const ai = new UnifiedAIService({
      integrationsService: {
        async resolveProviderCredentials(_ws, provider) {
          if (provider === 'openai') {
            return { mode: 'platform_managed', isByok: false, secrets: { apiKey: 'plat-key' } };
          }
          throw new IntegrationError(404, `No integration for ${provider}`);
        },
      },
      creditLedgerService: ledger,
      adapters: {
        async openai() {
          calls += 1;
          if (calls === 1) {
            throw new AiStudioError(502, 'Transient upstream timeout', 'AI_PROVIDER_HTTP_ERROR');
          }
          return {
            model: 'gpt-4o-mini',
            variations: [{ headline: 'Recovered', body: 'Clean post body after retry', cta: 'Book now' }],
          };
        },
      },
    });

    await expect(
      ai.generatePostVariations({
        workspaceId: 'ws1',
        organizationId: 'org1',
        channel: 'linkedin',
        prompt: 'Retry test',
        idempotencyKey: 'copy-retry-1',
      })
    ).rejects.toMatchObject({ statusCode: 502, code: 'AI_ALL_PROVIDERS_FAILED' });
    expect(await ledger.getBalance('org1')).toBe(10);

    const second = await ai.generatePostVariations({
      workspaceId: 'ws1',
      organizationId: 'org1',
      channel: 'linkedin',
      prompt: 'Retry test',
      idempotencyKey: 'copy-retry-1',
    });
    expect(second.provider).toBe('openai');
    expect(second.idempotencyKey).toMatch(/^copy-retry-1:retry:[0-9a-f-]+$/);
    expect(await ledger.getBalance('org1')).toBe(8);

    // Repeating with the already-settled key remains idempotent without double-charging.
    const replay = await ai.generatePostVariations({
      workspaceId: 'ws1',
      organizationId: 'org1',
      channel: 'linkedin',
      prompt: 'Retry test',
      idempotencyKey: second.idempotencyKey,
    });
    expect(replay.idempotencyKey).toBe(second.idempotencyKey);
    expect(await ledger.getBalance('org1')).toBe(8);
  });

  it('fails over past a 0-balance platform_managed candidate to a BYOK candidate', async () => {
    const ledger = new CreditLedgerService(new InMemoryAtomicCreditStore({ orgZero: 0 }));
    const openaiSpy = vi.fn();
    const ai = new UnifiedAIService({
      integrationsService: {
        async resolveProviderCredentials(_ws, provider) {
          if (provider === 'openai') {
            return { mode: 'platform_managed', isByok: false, secrets: { apiKey: 'plat-openai' } };
          }
          if (provider === 'anthropic') {
            return { mode: 'byo_app_credentials', isByok: true, secrets: { apiKey: 'byok-anthropic' } };
          }
          throw new IntegrationError(404, `No integration for ${provider}`);
        },
      },
      creditLedgerService: ledger,
      adapters: {
        openai: openaiSpy,
        async anthropic() {
          return {
            model: 'claude-3-5-haiku-latest',
            variations: [{ headline: 'BYOK Fallback', body: 'Generated with BYOK key' }],
          };
        },
      },
    });

    const result = await ai.generatePostVariations({
      workspaceId: 'ws1',
      organizationId: 'orgZero',
      channel: 'linkedin',
      prompt: 'Failover to BYOK',
    });

    expect(openaiSpy).not.toHaveBeenCalled();
    expect(result.provider).toBe('anthropic');
    expect(result.isByok).toBe(true);
    expect(result.costCredits).toBe(0);
    expect(result.attempts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ provider: 'openai', ok: false }),
        { provider: 'anthropic', ok: true },
      ])
    );
    expect(await ledger.getBalance('orgZero')).toBe(0);
  });

  it('filters out individual ClaimGuard violations and fails closed 422 when all variations violate', async () => {
    const ledger = new CreditLedgerService(new InMemoryAtomicCreditStore({ org1: 10 }));
    const integrationsService: CredentialResolver = {
      async resolveProviderCredentials(_ws, provider) {
        if (provider === 'openai') {
          return { mode: 'platform_managed', isByok: false, secrets: { apiKey: 'plat-key' } };
        }
        throw new IntegrationError(404, `No integration for ${provider}`);
      },
    };

    const partialAi = new UnifiedAIService({
      integrationsService,
      creditLedgerService: ledger,
      adapters: {
        async openai() {
          return {
            model: 'gpt-4o-mini',
            variations: [
              { headline: 'Bad', body: 'This is a guaranteed cure for back pain.' },
              { headline: 'Good', body: 'Book a physiotherapy consultation today.' },
            ],
          };
        },
      },
    });

    const partialRes = await partialAi.generatePostVariations({
      workspaceId: 'ws1',
      organizationId: 'org1',
      channel: 'linkedin',
      prompt: 'Partial test',
      brandKit: {
        brandName: 'CareClinic',
        prohibitedClaims: ['guaranteed cure'],
        mandatoryDisclaimers: ['Clinical assessment required.'],
      },
    });
    expect(partialRes.variations).toHaveLength(1);
    expect(partialRes.variations[0].headline).toBe('Good');
    expect(partialRes.claimAudit.passed).toBe(true);
    expect(partialRes.claimAudit.outputWithDisclaimer).toBe(partialRes.variations[0].outputWithDisclaimer);
    expect(await ledger.getBalance('org1')).toBe(8);

    const blockedAi = new UnifiedAIService({
      integrationsService,
      creditLedgerService: ledger,
      adapters: {
        async openai() {
          return {
            model: 'gpt-4o-mini',
            variations: [
              { headline: 'Bad 1', body: 'Guaranteed cure for everyone!' },
              { headline: 'Bad 2', body: 'Total miracle recovery!' },
            ],
          };
        },
      },
    });

    let blockedErr: unknown = null;
    try {
      await blockedAi.generatePostVariations({
        workspaceId: 'ws1',
        organizationId: 'org1',
        channel: 'linkedin',
        prompt: 'Blocked test',
        brandKit: {
          brandName: 'CareClinic',
          prohibitedClaims: ['guaranteed cure', 'miracle'],
        },
      });
    } catch (err) {
      blockedErr = err;
    }

    expect(blockedErr).toBeInstanceOf(AiStudioError);
    expect((blockedErr as AiStudioError).statusCode).toBe(422);
    expect((blockedErr as AiStudioError).code).toBe('CLAIM_GUARD_BLOCKED');
    expect((blockedErr as AiStudioError).message).toContain('prohibited claims');
    expect(await ledger.getBalance('org1')).toBe(8);
  });
});

describe('CreativeStudioService Gemini visual & R2 SigV4 presigned uploads', () => {
  it('generates Gemini visuals with provenance and refunds credits on failure', async () => {
    const ledger = new CreditLedgerService(new InMemoryAtomicCreditStore({ org1: 12 }));
    const service = new CreativeStudioService({
      integrationsService: {
        async resolveProviderCredentials() {
          return { mode: 'platform_managed', isByok: false, secrets: { apiKey: 'AIzaTestGeminiSecretKey123' } };
        },
      },
      creditLedgerService: ledger,
      geminiVisualAdapter: vi
        .fn()
        .mockResolvedValueOnce({
          model: 'imagen-3.0-generate-002',
          mediaUrl: 'https://cdn.example.com/gen-1.png',
          mimeType: 'image/png',
        })
        .mockRejectedValueOnce(new Error('Gemini failed for AIzaTestGeminiSecretKey123')),
    });

    const ok = await service.generateGeminiVisual({
      workspaceId: 'ws1',
      organizationId: 'org1',
      subjectId: 'subj1',
      prompt: 'Clean clinic hero visual',
      format: '4:5',
    });

    expect(ok).toMatchObject({
      workspaceId: 'ws1',
      subjectId: 'subj1',
      provider: 'google_gemini',
      costCredits: 5,
      mediaUrl: 'https://cdn.example.com/gen-1.png',
      format: '4:5',
      isAiGenerated: true,
    });
    expect(await ledger.getBalance('org1')).toBe(7);

    let errMsg = '';
    try {
      await service.generateGeminiVisual({
        workspaceId: 'ws1',
        organizationId: 'org1',
        prompt: 'Failing visual',
        format: '1:1',
      });
    } catch (err) {
      errMsg = (err as Error).message;
    }
    expect(errMsg).not.toContain('AIzaTestGeminiSecretKey123');
    expect(await ledger.getBalance('org1')).toBe(7);
  });

  it('retries generateGeminiVisual with the same idempotencyKey after a refunded failure', async () => {
    const ledger = new CreditLedgerService(new InMemoryAtomicCreditStore({ org1: 15 }));
    const service = new CreativeStudioService({
      integrationsService: {
        async resolveProviderCredentials() {
          return { mode: 'platform_managed', isByok: false, secrets: { apiKey: 'AIzaRetryKey' } };
        },
      },
      creditLedgerService: ledger,
      geminiVisualAdapter: vi
        .fn()
        .mockRejectedValueOnce(new Error('Transient Gemini 502'))
        .mockResolvedValue({
          model: 'imagen-3.0-generate-002',
          mediaUrl: 'https://cdn.example.com/gen-retry.png',
          mimeType: 'image/png',
        }),
    });

    await expect(
      service.generateGeminiVisual({
        workspaceId: 'ws1',
        organizationId: 'org1',
        prompt: 'Clinic visual retry',
        format: '1:1',
        idempotencyKey: 'img-retry-1',
      })
    ).rejects.toMatchObject({ statusCode: 502 });
    expect(await ledger.getBalance('org1')).toBe(15);

    const recovered = await service.generateGeminiVisual({
      workspaceId: 'ws1',
      organizationId: 'org1',
      prompt: 'Clinic visual retry',
      format: '1:1',
      idempotencyKey: 'img-retry-1',
    });
    expect(recovered.mediaUrl).toBe('https://cdn.example.com/gen-retry.png');
    expect(recovered.idempotencyKey).toMatch(/^img-retry-1:retry:[0-9a-f-]+$/);
    expect(await ledger.getBalance('org1')).toBe(10);

    // Repeating with the settled key stays idempotent without charging again.
    const replayed = await service.generateGeminiVisual({
      workspaceId: 'ws1',
      organizationId: 'org1',
      prompt: 'Clinic visual retry',
      format: '1:1',
      idempotencyKey: recovered.idempotencyKey,
    });
    expect(replayed.idempotencyKey).toBe(recovered.idempotencyKey);
    expect(await ledger.getBalance('org1')).toBe(10);
  });

  it('signs tenant-scoped R2 SigV4 PUT URLs, sanitizes filenames, and enforces config/allowlists', () => {
    const ledger = new CreditLedgerService(new InMemoryAtomicCreditStore({ org1: 10 }));
    const unconfigured = new CreativeStudioService({
      integrationsService: {
        async resolveProviderCredentials(): Promise<ResolvedProviderCredentials> {
          throw new IntegrationError(404, 'none');
        },
      },
      creditLedgerService: ledger,
    });

    expect(() =>
      unconfigured.createR2PresignedUpload({
        workspaceId: 'ws_123',
        filename: 'banner.png',
        contentType: 'image/png',
        contentLengthBytes: 1024,
      })
    ).toThrowError(/not configured/i);

    const fixedNow = new Date('2027-01-01T12:00:00.000Z');
    const configured = new CreativeStudioService({
      integrationsService: {
        async resolveProviderCredentials(): Promise<ResolvedProviderCredentials> {
          throw new IntegrationError(404, 'none');
        },
      },
      creditLedgerService: ledger,
      r2Config: {
        accountId: 'acc123456',
        accessKeyId: 'R2ACCESSKEY123',
        secretAccessKey: 'r2-secret-access-key-xyz',
        bucket: 'intellivia-media',
        publicBaseUrl: 'https://media.intelliviaai.com',
      },
      now: () => fixedNow,
    });

    const presign = configured.createR2PresignedUpload({
      workspaceId: 'ws_123',
      filename: '../../etc/passwd/hero banner.png',
      contentType: 'image/png',
      contentLengthBytes: 4096,
      expiresInSeconds: 300,
    });

    expect(presign.method).toBe('PUT');
    expect(presign.objectKey).toMatch(/^intellivia-saas\/ws_123\/media\/\d+-[0-9a-f-]+-hero-banner\.png$/);
    expect(presign.objectKey).not.toContain('..');
    expect(presign.publicUrl).toBe(`https://media.intelliviaai.com/${presign.objectKey}`);
    expect(presign.headers).toEqual({ 'Content-Type': 'image/png', 'Content-Length': '4096' });

    const parsed = new URL(presign.uploadUrl);
    expect(parsed.host).toBe('acc123456.r2.cloudflarestorage.com');
    expect(parsed.searchParams.get('X-Amz-Algorithm')).toBe('AWS4-HMAC-SHA256');
    expect(parsed.searchParams.get('X-Amz-Credential')).toBe('R2ACCESSKEY123/20270101/auto/s3/aws4_request');
    expect(parsed.searchParams.get('X-Amz-Date')).toBe('20270101T120000Z');
    expect(parsed.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(parsed.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host');
    expect(parsed.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
    expect(createHmac('sha256', 'check').digest('hex')).toHaveLength(64);

    for (const unsafeName of ['xss.html', 'payload.svg', 'script.js']) {
      const safeUpload = configured.createR2PresignedUpload({
        workspaceId: 'ws_123',
        filename: unsafeName,
        contentType: 'image/png',
        contentLengthBytes: 1024,
      });
      const expectedStem = unsafeName.split('.')[0];
      expect(safeUpload.objectKey).toMatch(new RegExp(`-${expectedStem}\\.png$`));
      expect(safeUpload.objectKey).not.toMatch(/\.(html|svg|js)$/);
      expect(safeUpload.headers['Content-Length']).toBe('1024');
    }

    expect(() =>
      configured.createR2PresignedUpload({
        workspaceId: 'ws_123',
        filename: 'xss.svg',
        contentType: 'image/svg+xml',
        contentLengthBytes: 512,
      })
    ).toThrowError(/Unsupported media contentType/i);

    expect(() =>
      configured.createR2PresignedUpload({
        workspaceId: 'ws_123',
        filename: 'huge.mp4',
        contentType: 'video/mp4',
        contentLengthBytes: 100 * 1024 * 1024,
      })
    ).toThrowError(/maximum allowed size/i);
  });
});

describe('AI Studio Fastify routes & RBAC', () => {
  it('enforces ai:generate permission and serves copy, image, and presign endpoints', async () => {
    const authStore = createInMemoryAuthStore();
    const orgId = new mongoose.Types.ObjectId().toHexString();
    const wsId = new mongoose.Types.ObjectId().toHexString();
    const creatorId = new mongoose.Types.ObjectId().toHexString();
    const readonlyId = new mongoose.Types.ObjectId().toHexString();

    authStore.seedOrganization({ id: orgId, name: 'Clinic Org', slug: 'clinic-org', status: 'active' });
    authStore.seedWorkspace({ id: wsId, organizationId: orgId, name: 'Clinic WS', slug: 'clinic-ws', country: 'GB', currency: 'GBP', dataRegion: 'uk-eu', status: 'active' });
    authStore.seedUser({ id: creatorId, email: 'creator@clinic.test', passwordHash: 'x', name: 'Creator', status: 'active' });
    authStore.seedUser({ id: readonlyId, email: 'analyst@clinic.test', passwordHash: 'x', name: 'Analyst', status: 'active' });
    authStore.seedMembership({ id: 'm1', organizationId: orgId, workspaceId: wsId, userId: creatorId, role: 'CREATOR', status: 'active' });
    authStore.seedMembership({ id: 'm2', organizationId: orgId, workspaceId: wsId, userId: readonlyId, role: 'ANALYST_READONLY', status: 'active' });

    const ledger = new CreditLedgerService(new InMemoryAtomicCreditStore({ [orgId]: 50 }));
    const integrationsService: CredentialResolver = {
      async resolveProviderCredentials() {
        return { mode: 'platform_managed', isByok: false, secrets: { apiKey: 'plat-test-key' } };
      },
    };

    const brandKitService = new BrandKitService({
      store: makeInMemoryBrandKitStore({
        id: 'bk1',
        workspaceId: wsId,
        brandName: 'CareClinic',
        primaryColor: '#0F172A',
        watermarkEnabled: false,
        defaultAspectRatios: ['1:1', '4:5'],
        tone: 'clinical',
        targetAudiences: [],
        valuePropositions: [],
        proofPoints: [],
        ctaStyles: [],
        prohibitedClaims: ['miracle'],
        mandatoryDisclaimers: ['Clinical assessment required.'],
        aiDisclosureEnabled: true,
        primaryLanguage: 'en-GB',
        spellingVariant: 'en-GB',
        currency: 'GBP',
        contentPillars: [],
        suggestedSequences: [],
        posterArchetypes: [],
        funnelTemplates: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    });

    const subjectService = new SubjectService({
      store: {
        async listByWorkspace() {
          return [];
        },
        async findById(workspaceId, subjectId) {
          if (workspaceId !== wsId) return null;
          if (subjectId === 'subj-1') {
            return {
              id: 'subj-1',
              workspaceId: wsId,
              subjectType: 'service',
              title: 'Spring Physio Checkup',
              subtitle: '45-min assessment',
              mediaAssets: [],
              attributes: {},
              complianceFacts: ['HCPC registered'],
              status: 'active',
              createdAt: new Date(),
              updatedAt: new Date(),
            };
          }
          if (subjectId === 'subj-long') {
            return {
              id: 'subj-long',
              workspaceId: wsId,
              subjectType: 'product',
              title: 'A'.repeat(200),
              subtitle: 'B'.repeat(300),
              mediaAssets: [],
              attributes: {},
              complianceFacts: [],
              status: 'active',
              createdAt: new Date(),
              updatedAt: new Date(),
            };
          }
          return null;
        },
        async create(data) {
          const now = new Date();
          return { ...data, id: 'subj-1', createdAt: now, updatedAt: now };
        },
        async updateById() {
          return null;
        },
        async deleteById() {
          return false;
        },
      },
    });

    const unifiedAIService = new UnifiedAIService({
      integrationsService,
      creditLedgerService: ledger,
      adapters: {
        async openai() {
          return {
            model: 'gpt-4o-mini',
            variations: [{ headline: 'Spring Checkup', body: 'HCPC registered physio assessment.', cta: 'Book' }],
          };
        },
      },
    });

    const creativeStudioService = new CreativeStudioService({
      integrationsService,
      creditLedgerService: ledger,
      r2Config: {
        accountId: 'acc1',
        accessKeyId: 'ak1',
        secretAccessKey: 'sk1',
        bucket: 'intellivia-media',
      },
      geminiVisualAdapter: async () => ({
        model: 'imagen-3.0-generate-002',
        mediaUrl: 'https://cdn.example.com/poster.png',
        mimeType: 'image/png',
      }),
    });

    const app = Fastify();
    await app.register(cookie);
    configureAuthGuard(app, {
      jwtSecret: TEST_JWT_SECRET,
      resolveMembership: async ({ userId, workspaceId }) => {
        const m = authStore.memberships.get(`${workspaceId}:${userId}`);
        if (!m) return null;
        return {
          organizationId: m.organizationId,
          workspaceId: m.workspaceId,
          userId: m.userId,
          role: m.role,
          dataRegion: 'uk-eu',
          status: m.status,
          organizationStatus: 'active',
          workspaceStatus: 'active',
        };
      },
    });
    registerAiStudioRoutes(app, {
      unifiedAIService,
      creativeStudioService,
      brandKitService,
      subjectService,
      webBaseUrl: 'https://app.intelliviaai.com',
    });

    const creatorToken = await signAccessToken({ userId: creatorId, organizationId: orgId, defaultWorkspaceId: wsId }, TEST_JWT_SECRET);
    const readonlyToken = await signAccessToken({ userId: readonlyId, organizationId: orgId, defaultWorkspaceId: wsId }, TEST_JWT_SECRET);

    const unauth = await app.inject({ method: 'POST', url: '/api/v1/ai/copy', payload: { channel: 'linkedin', prompt: 'Hi' } });
    expect(unauth.statusCode).toBe(401);

    const forbidden = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/copy',
      headers: { authorization: `Bearer ${readonlyToken}`, 'x-workspace-id': wsId },
      payload: { channel: 'linkedin', prompt: 'Hi' },
    });
    expect(forbidden.statusCode).toBe(403);

    const copyRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/copy',
      headers: { authorization: `Bearer ${creatorToken}`, 'x-workspace-id': wsId },
      payload: { channel: 'linkedin', subjectId: 'subj-1' },
    });
    expect(copyRes.statusCode).toBe(200);
    expect(copyRes.json().isAiGenerated).toBe(true);
    expect(copyRes.json().claimAudit.outputWithDisclaimer).toContain('Clinical assessment required.');

    const edgeImgRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/image',
      headers: { authorization: `Bearer ${creatorToken}`, 'x-workspace-id': wsId },
      payload: { mode: 'edge_poster', subjectId: 'subj-1', format: '4:5' },
    });
    expect(edgeImgRes.statusCode).toBe(200);
    expect(edgeImgRes.json().mode).toBe('edge_poster');
    expect(edgeImgRes.json().mediaUrl).toContain('/api/og/creative?');
    expect(edgeImgRes.json().costCredits).toBe(0);

    const longEdgeImgRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/image',
      headers: { authorization: `Bearer ${creatorToken}`, 'x-workspace-id': wsId },
      payload: { mode: 'edge_poster', subjectId: 'subj-long', format: '1:1' },
    });
    expect(longEdgeImgRes.statusCode).toBe(200);
    const parsedLongUrl = new URL(longEdgeImgRes.json().mediaUrl);
    expect(parsedLongUrl.searchParams.get('headline')).toHaveLength(160);
    expect(parsedLongUrl.searchParams.get('subhead')).toHaveLength(240);

    const geminiImgRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/image',
      headers: { authorization: `Bearer ${creatorToken}`, 'x-workspace-id': wsId },
      payload: { mode: 'gemini_visual', subjectId: 'subj-1', prompt: 'Modern clinic room', format: '1:1' },
    });
    expect(geminiImgRes.statusCode).toBe(200);
    expect(geminiImgRes.json().provider).toBe('google_gemini');
    expect(geminiImgRes.json().isAiGenerated).toBe(true);

    const presignRes = await app.inject({
      method: 'POST',
      url: '/api/v1/media/presign',
      headers: { authorization: `Bearer ${creatorToken}`, 'x-workspace-id': wsId },
      payload: { filename: 'clinic.webp', contentType: 'image/webp', contentLengthBytes: 2048 },
    });
    expect(presignRes.statusCode).toBe(200);
    expect(presignRes.json().objectKey).toContain(`intellivia-saas/${wsId}/media/`);
    expect(presignRes.json().headers).toEqual({ 'Content-Type': 'image/webp', 'Content-Length': '2048' });

    const missingLenPresign = await app.inject({
      method: 'POST',
      url: '/api/v1/media/presign',
      headers: { authorization: `Bearer ${creatorToken}`, 'x-workspace-id': wsId },
      payload: { filename: 'clinic.webp', contentType: 'image/webp' },
    });
    expect(missingLenPresign.statusCode).toBe(400);

    const unconfiguredVideo = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/video',
      headers: { authorization: `Bearer ${creatorToken}`, 'x-workspace-id': wsId },
      payload: { imageUrl: 'https://cdn.example.com/a.png', prompt: 'Zoom', durationSec: 5, ratio: '9:16' },
    });
    expect(unconfiguredVideo.statusCode).toBe(503);
    expect(unconfiguredVideo.json().code).toBe('SERVICE_UNAVAILABLE');
    await app.close();
  });
});

describe('VideoStudioService (Runway seedance2_5), Multi-Ratio Pack & Video Routes', () => {
  it('reserves Runway credits (15/25), supports BYOK at 0 credits, refunds on 502, and tracks task status', async () => {
    const ledger = new CreditLedgerService(new InMemoryAtomicCreditStore({ org1: 40, 'org-byok': 0 }));
    const jobStore = new InMemoryAiMediaJobStore();

    const integrationsService: CredentialResolver = {
      async resolveProviderCredentials(workspaceId, provider) {
        if (provider !== 'runway') {
          throw new IntegrationError(404, `Unexpected provider ${provider}`);
        }
        if (workspaceId === 'ws-byok') {
          return { mode: 'byo_app_credentials', isByok: true, secrets: { apiKey: 'rw-byok-secret-123' } };
        }
        return { mode: 'platform_managed', isByok: false, secrets: { apiKey: 'rw-plat-secret-999' } };
      },
    };

    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'rw_task_5s', status: 'PENDING' }), { status: 200 })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'rw_task_10s', status: 'RUNNING' }), { status: 200 })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'rw_task_byok', status: 'PENDING' }), { status: 200 })
      )
      .mockResolvedValueOnce(
        new Response('Bad Gateway with rw-plat-secret-999', { status: 502 })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: 'rw_task_5s',
            status: 'SUCCEEDED',
            output: ['https://cdn.runwayml.com/videos/rw_task_5s.mp4'],
          }),
          { status: 200 }
        )
      );

    const videoStudio = new VideoStudioService({
      integrationsService,
      creditLedgerService: ledger,
      jobStore,
      fetchImpl: fetchMock,
    });

    // 5s video -> 15 credits
    const res5s = await videoStudio.generateVideo({
      workspaceId: 'ws-1',
      organizationId: 'org1',
      userId: 'u1',
      subjectId: 'subj-1',
      imageUrl: 'https://cdn.example.com/input.png',
      prompt: 'Slow cinematic dolly zoom',
      durationSec: 5,
      ratio: '9:16',
    });
    expect(res5s).toEqual({
      taskId: 'rw_task_5s',
      status: 'queued',
      provider: 'runway',
      model: 'seedance2_5',
      isAiGenerated: true,
      byokBypass: false,
      creditsUsed: 15,
    });
    expect(await ledger.getBalance('org1')).toBe(25);

    // Check Runway request headers & payload
    const [url1, init1] = fetchMock.mock.calls[0];
    expect(url1).toBe('https://api.runwayml.com/v1/image_to_video');
    expect((init1?.headers as Record<string, string>)['X-Runway-Version']).toBe('2024-11-06');
    expect((init1?.headers as Record<string, string>).Authorization).toBe('Bearer rw-plat-secret-999');
    expect(JSON.parse(String(init1?.body))).toEqual({
      model: 'seedance2_5',
      promptImage: 'https://cdn.example.com/input.png',
      promptText: 'Slow cinematic dolly zoom',
      duration: 5,
      ratio: '9:16',
    });

    // 10s video -> 25 credits
    const res10s = await videoStudio.generateVideo({
      workspaceId: 'ws-1',
      organizationId: 'org1',
      userId: 'u1',
      imageUrl: 'https://cdn.example.com/input.png',
      prompt: 'Orbit product shot',
      durationSec: 10,
      ratio: '16:9',
    });
    expect(res10s.creditsUsed).toBe(25);
    expect(res10s.status).toBe('processing');
    expect(await ledger.getBalance('org1')).toBe(0);

    // BYOK workspace with 0 credits succeeds at 0 credits
    const resByok = await videoStudio.generateVideo({
      workspaceId: 'ws-byok',
      organizationId: 'org-byok',
      userId: 'u2',
      imageUrl: 'https://cdn.example.com/byok.png',
      prompt: 'Clinic walkthrough',
      durationSec: 5,
      ratio: '1:1',
    });
    expect(resByok.byokBypass).toBe(true);
    expect(resByok.creditsUsed).toBe(0);
    expect(resByok.model).toBe('seedance2_5');
    expect(resByok.isAiGenerated).toBe(true);

    // Top-up org1 with 20 credits and verify 502 refunds credits & redacts secrets
    await ledger.grantCredits({
      organizationId: 'org1',
      idempotencyKey: 'topup-video-1',
      amount: 20,
      provider: 'stripe',
      providerEventId: 'evt_vid_1',
    });
    let caught: Error | null = null;
    try {
      await videoStudio.generateVideo({
        workspaceId: 'ws-1',
        organizationId: 'org1',
        userId: 'u1',
        imageUrl: 'https://cdn.example.com/fail.png',
        prompt: 'Should fail and refund',
        durationSec: 5,
        ratio: '9:16',
      });
    } catch (err) {
      caught = err as Error;
    }
    expect(caught).toBeInstanceOf(AiStudioError);
    expect((caught as AiStudioError).statusCode).toBe(502);
    expect(caught?.message).not.toContain('rw-plat-secret-999');
    expect(await ledger.getBalance('org1')).toBe(20);

    // Status polling updates persisted job and enforces workspace isolation
    const statusOk = await videoStudio.getVideoStatus({ workspaceId: 'ws-1', taskId: 'rw_task_5s' });
    expect(statusOk).toMatchObject({
      taskId: 'rw_task_5s',
      status: 'succeeded',
      videoUrl: 'https://cdn.runwayml.com/videos/rw_task_5s.mp4',
    });
    await expect(
      videoStudio.getVideoStatus({ workspaceId: 'ws-other', taskId: 'rw_task_5s' })
    ).rejects.toThrow(/not found/i);
  });

  it('generates multi-ratio Edge pack with truncated headline/subhead and deduped ratios', () => {
    const ledger = new CreditLedgerService(new InMemoryAtomicCreditStore({ org1: 0 }));
    const integrationsService: CredentialResolver = {
      async resolveProviderCredentials() {
        return { mode: 'platform_managed', isByok: false, secrets: { apiKey: 'k' } };
      },
    };
    const videoStudio = new VideoStudioService({ integrationsService, creditLedgerService: ledger });

    const pack = videoStudio.generateMultiRatioPack({
      webBaseUrl: 'https://app.intelliviaai.com',
      brandKit: { brandName: 'CareClinic', primaryColor: '#0F172A', accentColor: '#2563EB' },
      subject: { title: 'X'.repeat(190), subtitle: 'Y'.repeat(275) },
      ratios: ['1:1', '4:5', '9:16', '16:9', '1:1'],
    });

    expect(pack).toHaveLength(4);
    expect(pack.map((c) => c.format)).toEqual(['1:1', '4:5', '9:16', '16:9']);
    expect(pack[1]).toMatchObject({ format: '4:5', width: 1080, height: 1350 });
    const parsed = new URL(pack[0].url);
    expect(parsed.searchParams.get('headline')).toHaveLength(160);
    expect(parsed.searchParams.get('subhead')).toHaveLength(240);

    // BrandName > 80 chars is truncated cleanly rather than throwing ZodError
    const longBrandPack = videoStudio.generateMultiRatioPack({
      webBaseUrl: 'https://app.intelliviaai.com',
      brandKit: { brandName: 'B'.repeat(160), primaryColor: '#0F172A' },
      headline: 'Spring Sale',
      ratios: ['1:1'],
    });
    expect(longBrandPack).toHaveLength(1);
    expect(new URL(longBrandPack[0].url).searchParams.get('brandName')).toHaveLength(80);
  });

  it('replays settled idempotencyKey without duplicate Runway fetch, rejects orphaned settled key with 409, and refunds on jobStore.create failure', async () => {
    const ledger = new CreditLedgerService(new InMemoryAtomicCreditStore({ org1: 60 }));
    const jobStore = new InMemoryAiMediaJobStore();
    const integrationsService: CredentialResolver = {
      async resolveProviderCredentials() {
        return { mode: 'platform_managed', isByok: false, secrets: { apiKey: 'rw-idem-secret' } };
      },
    };
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'rw_idem_1', status: 'PENDING' }), { status: 200 })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'rw_idem_2', status: 'PENDING' }), { status: 200 })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'rw_missing_url', status: 'SUCCEEDED', output: [] }), { status: 200 })
      );

    const videoStudio = new VideoStudioService({
      integrationsService,
      creditLedgerService: ledger,
      jobStore,
      fetchImpl: fetchMock,
    });

    // 1. First call with idempotencyKey creates job and charges 15 credits
    const first = await videoStudio.generateVideo({
      workspaceId: 'ws-1',
      organizationId: 'org1',
      userId: 'u1',
      imageUrl: 'https://cdn.example.com/a.png',
      prompt: 'Animate',
      durationSec: 5,
      ratio: '9:16',
      idempotencyKey: 'vid-idem-key-1',
    });
    expect(first.taskId).toBe('rw_idem_1');
    expect(first.creditsUsed).toBe(15);
    expect(await ledger.getBalance('org1')).toBe(45);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 2. Replay with same idempotencyKey returns existing job without calling Runway again
    const replay = await videoStudio.generateVideo({
      workspaceId: 'ws-1',
      organizationId: 'org1',
      userId: 'u1',
      imageUrl: 'https://cdn.example.com/a.png',
      prompt: 'Animate',
      durationSec: 5,
      ratio: '9:16',
      idempotencyKey: 'vid-idem-key-1',
    });
    expect(replay).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await ledger.getBalance('org1')).toBe(45);

    // 3. Settled credit reservation with no saved AiMediaJob throws 409 IDEMPOTENCY_CONFLICT
    await ledger.reserveCredits({
      organizationId: 'org1',
      workspaceId: 'ws-1',
      idempotencyKey: 'vid-orphan-settled',
      amount: 15,
      category: 'ai_video',
      byokBypass: false,
    });
    await ledger.settleReservation('vid-orphan-settled', 'org1');
    expect(await ledger.getBalance('org1')).toBe(30);

    await expect(
      videoStudio.generateVideo({
        workspaceId: 'ws-1',
        organizationId: 'org1',
        userId: 'u1',
        imageUrl: 'https://cdn.example.com/a.png',
        prompt: 'Orphan',
        durationSec: 5,
        ratio: '9:16',
        idempotencyKey: 'vid-orphan-settled',
      })
    ).rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_CONFLICT' });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 4. jobStore.create failure occurs BEFORE settleReservation -> reservation is refunded cleanly
    const failingJobStore = new InMemoryAiMediaJobStore();
    vi.spyOn(failingJobStore, 'create').mockRejectedValueOnce(new Error('Mongo write timeout'));
    const videoStudioWithFailingStore = new VideoStudioService({
      integrationsService,
      creditLedgerService: ledger,
      jobStore: failingJobStore,
      fetchImpl: fetchMock,
    });
    await expect(
      videoStudioWithFailingStore.generateVideo({
        workspaceId: 'ws-1',
        organizationId: 'org1',
        userId: 'u1',
        imageUrl: 'https://cdn.example.com/b.png',
        prompt: 'Store fails',
        durationSec: 5,
        ratio: '9:16',
        idempotencyKey: 'vid-store-fail-1',
      })
    ).rejects.toMatchObject({ statusCode: 502 });
    expect(await ledger.getBalance('org1')).toBe(30);

    // 5. Runway SUCCEEDED without output videoUrl persists/returns failed
    await failingJobStore.create({
      workspaceId: 'ws-1',
      organizationId: 'org1',
      taskId: 'rw_missing_url',
      provider: 'runway',
      model: 'seedance2_5',
      status: 'processing',
      imageUrl: 'https://cdn.example.com/c.png',
      ratio: '9:16',
      durationSec: 5,
      costCredits: 15,
      byokBypass: false,
      isAiGenerated: true,
    });
    const noUrlStatus = await videoStudioWithFailingStore.getVideoStatus({
      workspaceId: 'ws-1',
      taskId: 'rw_missing_url',
    });
    expect(noUrlStatus).toEqual({
      taskId: 'rw_missing_url',
      status: 'failed',
      errorMessage: 'Runway task succeeded without output videoUrl',
    });
    const cachedNoUrl = await failingJobStore.findByTaskId('ws-1', 'rw_missing_url');
    expect(cachedNoUrl?.status).toBe('failed');
  });

  it('serves POST /api/v1/ai/video, GET /api/v1/ai/video/:taskId, and POST /api/v1/ai/creative-pack', async () => {
    const authStore = createInMemoryAuthStore();
    const orgId = new mongoose.Types.ObjectId().toHexString();
    const wsId = new mongoose.Types.ObjectId().toHexString();
    const creatorId = new mongoose.Types.ObjectId().toHexString();
    const readonlyId = new mongoose.Types.ObjectId().toHexString();

    authStore.seedOrganization({ id: orgId, name: 'Video Org', slug: 'video-org', status: 'active' });
    authStore.seedWorkspace({ id: wsId, organizationId: orgId, name: 'Video WS', slug: 'video-ws', country: 'GB', currency: 'GBP', dataRegion: 'uk-eu', status: 'active' });
    authStore.seedUser({ id: creatorId, email: 'creator@video.test', passwordHash: 'x', name: 'Creator', status: 'active' });
    authStore.seedUser({ id: readonlyId, email: 'readonly@video.test', passwordHash: 'x', name: 'Readonly', status: 'active' });
    authStore.seedMembership({ id: 'm1', organizationId: orgId, workspaceId: wsId, userId: creatorId, role: 'CREATOR', status: 'active' });
    authStore.seedMembership({ id: 'm2', organizationId: orgId, workspaceId: wsId, userId: readonlyId, role: 'ANALYST_READONLY', status: 'active' });

    const ledger = new CreditLedgerService(new InMemoryAtomicCreditStore({ [orgId]: 50 }));
    const integrationsService: CredentialResolver = {
      async resolveProviderCredentials() {
        return { mode: 'platform_managed', isByok: false, secrets: { apiKey: 'rw-route-secret' } };
      },
    };
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'rw_route_1', status: 'PENDING' }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: 'rw_route_1',
            status: 'SUCCEEDED',
            output: ['https://cdn.runwayml.com/videos/rw_route_1.mp4'],
          }),
          { status: 200 }
        )
      );

    const videoStudioService = new VideoStudioService({
      integrationsService,
      creditLedgerService: ledger,
      jobStore: new InMemoryAiMediaJobStore(),
      fetchImpl: fetchMock,
    });
    const unifiedAIService = new UnifiedAIService({ integrationsService, creditLedgerService: ledger });
    const creativeStudioService = new CreativeStudioService({ integrationsService, creditLedgerService: ledger });
    const brandKitService = new BrandKitService({
      store: makeInMemoryBrandKitStore({
        id: 'bk1',
        workspaceId: wsId,
        brandName: 'CareClinic',
        primaryColor: '#0F172A',
        accentColor: '#38BDF8',
        watermarkEnabled: false,
        defaultAspectRatios: ['1:1', '4:5'],
        tone: 'clinical',
        targetAudiences: [],
        valuePropositions: [],
        proofPoints: [],
        ctaStyles: [],
        prohibitedClaims: [],
        mandatoryDisclaimers: [],
        aiDisclosureEnabled: true,
        primaryLanguage: 'en-GB',
        spellingVariant: 'en-GB',
        currency: 'GBP',
        contentPillars: [],
        suggestedSequences: [],
        posterArchetypes: [],
        funnelTemplates: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    });
    const subjectService = new SubjectService({
      store: makeInMemorySubjectStore({
        id: 'subj-1',
        workspaceId: wsId,
        subjectType: 'service',
        title: 'Spring Physio Checkup',
        subtitle: 'Book your 45-min assessment',
        mediaAssets: [],
        attributes: {},
        complianceFacts: [],
        status: 'active',
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    });

    const app = Fastify();
    await app.register(cookie);
    configureAuthGuard(app, {
      jwtSecret: TEST_JWT_SECRET,
      resolveMembership: async ({ userId, workspaceId }) => {
        const m = authStore.memberships.get(`${workspaceId}:${userId}`);
        if (!m) return null;
        return {
          organizationId: m.organizationId,
          workspaceId: m.workspaceId,
          userId: m.userId,
          role: m.role,
          dataRegion: 'uk-eu',
          status: m.status,
          organizationStatus: 'active',
          workspaceStatus: 'active',
        };
      },
    });
    registerAiStudioRoutes(app, {
      unifiedAIService,
      creativeStudioService,
      videoStudioService,
      brandKitService,
      subjectService,
      webBaseUrl: 'https://app.intelliviaai.com',
    });

    const creatorToken = await signAccessToken({ userId: creatorId, organizationId: orgId, defaultWorkspaceId: wsId }, TEST_JWT_SECRET);
    const readonlyToken = await signAccessToken({ userId: readonlyId, organizationId: orgId, defaultWorkspaceId: wsId }, TEST_JWT_SECRET);

    const forbidden = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/video',
      headers: { authorization: `Bearer ${readonlyToken}`, 'x-workspace-id': wsId },
      payload: { imageUrl: 'https://cdn.example.com/a.png', prompt: 'Animate', durationSec: 5, ratio: '9:16' },
    });
    expect(forbidden.statusCode).toBe(403);

    const createVideoRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/video',
      headers: { authorization: `Bearer ${creatorToken}`, 'x-workspace-id': wsId },
      payload: {
        subjectId: 'subj-1',
        imageUrl: 'https://cdn.example.com/a.png',
        prompt: 'Smooth zoom',
        durationSec: 5,
        ratio: '9:16',
      },
    });
    expect(createVideoRes.statusCode).toBe(200);
    expect(createVideoRes.json()).toMatchObject({
      taskId: 'rw_route_1',
      status: 'queued',
      provider: 'runway',
      model: 'seedance2_5',
      isAiGenerated: true,
      byokBypass: false,
      creditsUsed: 15,
    });

    const statusRes = await app.inject({
      method: 'GET',
      url: '/api/v1/ai/video/rw_route_1',
      headers: { authorization: `Bearer ${creatorToken}`, 'x-workspace-id': wsId },
    });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.json()).toMatchObject({
      taskId: 'rw_route_1',
      status: 'succeeded',
      videoUrl: 'https://cdn.runwayml.com/videos/rw_route_1.mp4',
    });

    const packRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/creative-pack',
      headers: { authorization: `Bearer ${creatorToken}`, 'x-workspace-id': wsId },
      payload: {
        subjectId: 'subj-1',
        subhead: 'Z'.repeat(275),
      },
    });
    expect(packRes.statusCode).toBe(200);
    expect(packRes.json().cards).toHaveLength(4);
    expect(packRes.json().cards.map((c: { format: string }) => c.format)).toEqual(['1:1', '4:5', '9:16', '16:9']);
    expect(new URL(packRes.json().cards[0].url).searchParams.get('subhead')).toHaveLength(240);

    await app.close();

    // Verify live-probe supports tiktok, pinterest, and runway
    const probeFetch = vi.fn<typeof fetch>().mockImplementation(async () => new Response('{}', { status: 200 }));
    const probe = createLiveIntegrationProbe(probeFetch);
    await expect(
      probe({ workspaceId: wsId, integrationId: 'i1', provider: 'runway', authMode: 'byo_app_credentials', secrets: { apiKey: 'rw-key' } })
    ).resolves.toEqual({ ok: true });
    await expect(
      probe({ workspaceId: wsId, integrationId: 'i2', provider: 'tiktok', authMode: 'oauth_managed', secrets: { accessToken: 'tt-tok' } })
    ).resolves.toEqual({ ok: true });
    await expect(
      probe({ workspaceId: wsId, integrationId: 'i3', provider: 'pinterest', authMode: 'oauth_managed', secrets: { accessToken: 'pin-tok' } })
    ).resolves.toEqual({ ok: true });
  });
});
