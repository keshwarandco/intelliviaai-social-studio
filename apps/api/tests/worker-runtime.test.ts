import mongoose from 'mongoose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContactModel } from '../src/models/contact.model.js';
import { DeliveryReceiptModel } from '../src/models/delivery-receipt.model.js';
import { OutboxEventModel } from '../src/models/outbox-event.model.js';
import { SocialPostModel } from '../src/models/social-post.model.js';
import { WorkspaceIntegrationModel } from '../src/models/workspace-integration.model.js';
import { WorkspaceModel } from '../src/models/workspace.model.js';
import { buildIntegrationVaultAad } from '../src/modules/integrations/integrations.service.js';
import { encryptSecrets } from '../src/modules/integrations/vault-crypto.js';
import { isSystemTenantBypassActive } from '../src/plugins/tenant-plugin.js';
import { createMongoWorkerRuntimeDeps } from '../src/worker-runtime.js';

const TEST_VAULT_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createMongoWorkerRuntimeDeps wiring', () => {
  it('wires OutboxStore, Vault-decrypted socialRepo, compliance preflight, DeliveryReceipt, and disconnect', async () => {
    const wsId = new mongoose.Types.ObjectId();
    const orgId = new mongoose.Types.ObjectId();
    const postId = new mongoose.Types.ObjectId();
    const intId = new mongoose.Types.ObjectId();
    const contactId = new mongoose.Types.ObjectId();
    const outboxId = new mongoose.Types.ObjectId();

    const connectSpy = vi.spyOn(mongoose, 'connect').mockResolvedValue(mongoose as never);
    const disconnectSpy = vi.spyOn(mongoose, 'disconnect').mockResolvedValue(undefined);

    let bypassObservedInOutboxPoll = false;
    vi.spyOn(OutboxEventModel, 'find').mockImplementation((() => {
      bypassObservedInOutboxPoll = isSystemTenantBypassActive();
      return {
        sort: () => ({
          limit: () => ({
            lean: async () => [
              {
                _id: outboxId,
                workspaceId: wsId,
                organizationId: orgId,
                eventType: 'social.post.scheduled',
                aggregateType: 'SocialPost',
                aggregateId: postId.toHexString(),
                idempotencyKey: 'social.post.scheduled:1',
                payload: { postId: postId.toHexString() },
                status: 'pending',
                attempts: 0,
              },
            ],
          }),
        }),
      };
    }) as never);
    const outboxUpdateSpy = vi
      .spyOn(OutboxEventModel, 'updateOne')
      .mockResolvedValue({ modifiedCount: 1 } as never);
    vi.spyOn(OutboxEventModel, 'findOne').mockReturnValue({
      select: () => ({ lean: async () => ({ attempts: 1 }) }),
    } as never);

    const encrypted = encryptSecrets(
      { accessToken: 'vault-decrypted-meta-token', pageId: 'pg-999' },
      TEST_VAULT_KEY,
      buildIntegrationVaultAad(1, wsId.toHexString(), 'meta'),
      1
    );
    vi.spyOn(WorkspaceIntegrationModel, 'findOne').mockReturnValue({
      select: () => ({
        lean: async () => ({
          _id: intId,
          workspaceId: wsId,
          provider: 'meta',
          authMode: 'byo_app_credentials',
          isByok: true,
          status: 'active',
          encryptedSecrets: encrypted,
          configuredSecretKeys: ['accessToken', 'pageId'],
          scopes: [],
          healthStatus: 'HEALTHY',
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      }),
    } as never);

    vi.spyOn(SocialPostModel, 'findOne').mockReturnValue({
      select: () => ({
        lean: async () => ({
          _id: postId,
          workspaceId: wsId,
          state: 'SCHEDULED',
          reconciliationRequired: false,
          targets: [{ provider: 'meta_fb', integrationId: intId.toHexString(), status: 'PENDING' }],
        }),
      }),
      lean: async () => ({
        _id: postId,
        workspaceId: wsId,
        state: 'SCHEDULED',
        reconciliationRequired: false,
        targets: [{ provider: 'meta_fb', integrationId: intId.toHexString(), status: 'PENDING' }],
      }),
    } as never);
    const postUpdateSpy = vi
      .spyOn(SocialPostModel, 'updateOne')
      .mockResolvedValue({ modifiedCount: 1 } as never);

    vi.spyOn(ContactModel, 'findOne').mockReturnValue({
      lean: async () => ({
        _id: contactId,
        workspaceId: wsId,
        country: 'GB',
        timezone: 'Europe/London',
        email: 'user@example.com',
        emailOptIn: true,
        suppressedChannels: [],
        isErased: false,
      }),
    } as never);
    vi.spyOn(WorkspaceModel, 'findById').mockReturnValue({
      lean: async () => ({ _id: wsId, country: 'GB' }),
    } as never);
    vi.spyOn(WorkspaceIntegrationModel, 'find').mockReturnValue({
      select: () => ({
        lean: async () => [
          {
            provider: 'resend_email',
            authMode: 'byo_app_credentials',
            metadata: { emailDkimVerified: 'true' },
          },
        ],
      }),
    } as never);

    const receiptUpdateSpy = vi
      .spyOn(DeliveryReceiptModel, 'findOneAndUpdate')
      .mockResolvedValue({} as never);

    const deps = await createMongoWorkerRuntimeDeps({
      mongodbUri: 'mongodb+srv://user:pass@cluster.mongodb.net/intellivia_saas',
      vaultMasterKey: TEST_VAULT_KEY,
      rawEnv: {},
    });

    expect(connectSpy).toHaveBeenCalledTimes(1);

    const due = await deps.outboxStore.findDuePending(new Date(), 10);
    expect(bypassObservedInOutboxPoll).toBe(true);
    expect(due).toHaveLength(1);
    expect(due[0].id).toBe(outboxId.toHexString());

    await deps.outboxStore.markDispatched(outboxId.toHexString(), wsId.toHexString(), new Date());
    await deps.outboxStore.markFailed(outboxId.toHexString(), wsId.toHexString(), 'boom', 5);
    expect(outboxUpdateSpy).toHaveBeenCalledWith(
      { _id: outboxId.toHexString(), workspaceId: wsId.toHexString() },
      expect.objectContaining({
        $set: expect.objectContaining({ status: 'pending', attempts: 2, lastError: 'boom' }),
      })
    );

    const creds = await deps.socialRepo.resolveTargetCredentials(
      wsId.toHexString(),
      intId.toHexString(),
      'meta_fb'
    );
    expect(creds).toEqual({ accessToken: 'vault-decrypted-meta-token', pageId: 'pg-999' });

    await deps.socialRepo.markDispatching(wsId.toHexString(), postId.toHexString(), 'lease-1');
    await deps.socialRepo.saveOutcome(wsId.toHexString(), postId.toHexString(), {
      postId: postId.toHexString(),
      workspaceId: wsId.toHexString(),
      leaseToken: 'lease-1',
      nextState: 'PUBLISHED',
      reconciliationRequired: false,
      targetResults: [
        {
          provider: 'meta_fb',
          integrationId: intId.toHexString(),
          status: 'PUBLISHED',
          externalPostId: 'fb_post_123',
        },
      ],
    });
    expect(postUpdateSpy).toHaveBeenCalledTimes(2);

    const preflightRes = await deps.messagingPreflight({
      workspaceId: wsId.toHexString(),
      organizationId: orgId.toHexString(),
      channel: 'email',
      contactId: contactId.toHexString(),
      to: 'user@example.com',
      subject: 'Hello',
    });
    expect(preflightRes).toBeDefined();

    await deps.saveDeliveryReceipt({
      workspaceId: wsId.toHexString(),
      organizationId: orgId.toHexString(),
      contactId: contactId.toHexString(),
      channel: 'email',
      provider: 'resend_email',
      idempotencyKey: 'msg:idem:1',
      status: 'SENT',
      externalMessageId: 're_123',
      sentAt: new Date(),
    });
    expect(receiptUpdateSpy).toHaveBeenCalledWith(
      { workspaceId: wsId.toHexString(), idempotencyKey: 'msg:idem:1' },
      expect.objectContaining({
        $set: expect.objectContaining({ status: 'SENT', externalMessageId: 're_123' }),
      }),
      expect.objectContaining({ upsert: true })
    );

    expect(typeof deps.creditLedger.settleReservation).toBe('function');
    expect(typeof deps.creditLedger.refundReservation).toBe('function');

    await deps.disconnect();
    expect(disconnectSpy).toHaveBeenCalled();
  });

  it('updates existing outbox DeliveryReceipt by receiptId instead of duplicating by event idempotencyKey', async () => {
    const wsId = new mongoose.Types.ObjectId();
    const orgId = new mongoose.Types.ObjectId();
    const contactId = new mongoose.Types.ObjectId();
    const receiptId = '507f1f77bcf86cd799439099';

    vi.spyOn(mongoose, 'connect').mockResolvedValue(mongoose as never);
    const receiptUpdateSpy = vi
      .spyOn(DeliveryReceiptModel, 'findOneAndUpdate')
      .mockResolvedValueOnce({ _id: receiptId, status: 'SENT' } as never)
      .mockResolvedValueOnce(null as never)
      .mockResolvedValueOnce({ _id: new mongoose.Types.ObjectId(), status: 'FAILED' } as never);

    const deps = await createMongoWorkerRuntimeDeps({
      mongodbUri: 'mongodb+srv://user:pass@cluster.mongodb.net/intellivia_saas',
      vaultMasterKey: TEST_VAULT_KEY,
      rawEnv: {},
    });

    await deps.saveDeliveryReceipt({
      receiptId,
      workspaceId: wsId.toHexString(),
      organizationId: orgId.toHexString(),
      contactId: contactId.toHexString(),
      channel: 'email',
      provider: 'resend_email',
      idempotencyKey: 'messaging.dispatch.requested:orig-key',
      status: 'SENT',
      externalMessageId: 're_outbox_1',
      sentAt: new Date(),
    });

    expect(receiptUpdateSpy).toHaveBeenCalledTimes(1);
    expect(receiptUpdateSpy).toHaveBeenNthCalledWith(
      1,
      { _id: receiptId, workspaceId: wsId.toHexString() },
      expect.objectContaining({
        $set: expect.objectContaining({ status: 'SENT', externalMessageId: 're_outbox_1' }),
        $unset: { errorCode: 1, errorMessage: 1, deferUntilUtc: 1 },
      }),
      { upsert: false, new: true }
    );

    // When receiptId lookup returns null, falls back to workspaceId + idempotencyKey upsert
    await deps.saveDeliveryReceipt({
      receiptId,
      workspaceId: wsId.toHexString(),
      organizationId: orgId.toHexString(),
      contactId: contactId.toHexString(),
      channel: 'email',
      provider: 'resend_email',
      idempotencyKey: 'messaging.dispatch.requested:fallback-key',
      status: 'FAILED',
      errorCode: 'SMTP_ERR',
      errorMessage: 'Hard bounce',
    });

    expect(receiptUpdateSpy).toHaveBeenCalledTimes(3);
    expect(receiptUpdateSpy).toHaveBeenNthCalledWith(
      2,
      { _id: receiptId, workspaceId: wsId.toHexString() },
      expect.objectContaining({
        $set: expect.objectContaining({ status: 'FAILED', errorCode: 'SMTP_ERR' }),
      }),
      { upsert: false, new: true }
    );
    expect(receiptUpdateSpy).toHaveBeenNthCalledWith(
      3,
      { workspaceId: wsId.toHexString(), idempotencyKey: 'messaging.dispatch.requested:fallback-key' },
      expect.objectContaining({
        $set: expect.objectContaining({ status: 'FAILED', errorCode: 'SMTP_ERR' }),
        $setOnInsert: expect.objectContaining({
          workspaceId: wsId.toHexString(),
          idempotencyKey: 'messaging.dispatch.requested:fallback-key',
        }),
      }),
      { upsert: true, new: true }
    );
  });

  it('merges integration metadata + accountExternalId on CAPI targets and queues durable outbox pause on CPA auto-pause', async () => {
    const outboxCreateSpy = vi.spyOn(OutboxEventModel, 'findOneAndUpdate').mockReturnValue({
      lean: async () => ({
        _id: new mongoose.Types.ObjectId(),
        workspaceId: new mongoose.Types.ObjectId(),
      }),
    } as never);
    const wsId = new mongoose.Types.ObjectId().toHexString();
    const orgId = new mongoose.Types.ObjectId().toHexString();
    const intId = new mongoose.Types.ObjectId();
    const campId = new mongoose.Types.ObjectId();

    const encryptedGoogle = encryptSecrets(
      { refreshToken: 'g-refresh', developerToken: 'g-dev' },
      TEST_VAULT_KEY,
      buildIntegrationVaultAad(1, wsId, 'google_ads'),
      1
    );
    const googleDoc = {
      _id: intId,
      workspaceId: new mongoose.Types.ObjectId(wsId),
      provider: 'google_ads',
      authMode: 'byo_app_credentials',
      isByok: true,
      accountExternalId: '987-654-3210',
      status: 'active',
      encryptedSecrets: encryptedGoogle,
      configuredSecretKeys: ['refreshToken', 'developerToken'],
      metadata: { conversionAction: 'ca-from-meta' },
      scopes: [],
      healthStatus: 'HEALTHY',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    vi.spyOn(WorkspaceIntegrationModel, 'findOne').mockReturnValue({
      select: () => ({ lean: async () => googleDoc }),
      lean: async () => googleDoc,
    } as never);
    vi.spyOn(WorkspaceIntegrationModel, 'find').mockReturnValue({
      select: () => ({ sort: () => ({ lean: async () => [googleDoc] }) }),
    } as never);

    const { IntegrationsService } = await import('../src/modules/integrations/integrations.service.js');
    const { createAdsWorkerRuntimeDeps } = await import('../src/worker-ads-runtime.js');
    const { AdCampaignModel } = await import('../src/models/ad-campaign.model.js');

    const integrationsService = new IntegrationsService({ vaultMasterKey: TEST_VAULT_KEY });
    const runtimeDeps = createAdsWorkerRuntimeDeps({ integrationsService });

    const gCreds = await (
      runtimeDeps.conversionsRepo.resolveTargetCredentials as (
        w: string,
        p: 'meta_ads' | 'google_ads',
        t?: { integrationId?: string; customerId?: string; conversionActionId?: string }
      ) => Promise<Record<string, string> | null>
    )(wsId, 'google_ads', { integrationId: intId.toHexString() });
    expect(gCreds).toMatchObject({
      refreshToken: 'g-refresh',
      developerToken: 'g-dev',
      customerId: '987-654-3210',
      conversionActionId: 'ca-from-meta',
    });

    vi.spyOn(AdCampaignModel, 'findOne').mockReturnValue({
      lean: async () => ({
        _id: campId,
        workspaceId: new mongoose.Types.ObjectId(wsId),
        organizationId: new mongoose.Types.ObjectId(orgId),
        platform: 'meta_ads',
        name: 'CPA Test',
        objective: 'LEAD_GENERATION',
        currency: 'GBP',
        dailyBudgetMinor: 4000,
        maxCpaMinor: 1500,
        targetCountries: ['GB'],
        status: 'ACTIVE',
        externalCampaignId: 'ext-cpa-1',
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    } as never);
    vi.spyOn(AdCampaignModel, 'findOneAndUpdate').mockReturnValue({
      lean: async () => ({
        _id: campId,
        workspaceId: new mongoose.Types.ObjectId(wsId),
        organizationId: new mongoose.Types.ObjectId(orgId),
        platform: 'meta_ads',
        name: 'CPA Test',
        objective: 'LEAD_GENERATION',
        currency: 'GBP',
        dailyBudgetMinor: 4000,
        maxCpaMinor: 1500,
        targetCountries: ['GB'],
        status: 'AUTO_PAUSED_CPA',
        pauseReason: 'AUTO_PAUSED_CPA',
        externalCampaignId: 'ext-cpa-1',
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    } as never);

    await runtimeDeps.adsRepo.evaluateAutoPause(wsId, campId.toHexString(), {
      spendMinor: 3000,
      impressions: 1000,
      clicks: 40,
      conversions: 1,
      revenueMinor: 0,
      cpcMinor: 75,
      cpmMinor: 3000,
      ctrPercent: 4,
      cplMinor: 3000,
      roas: 0,
    });
    expect(outboxCreateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: new mongoose.Types.ObjectId(wsId) }),
      expect.objectContaining({
        $setOnInsert: expect.objectContaining({
          eventType: 'ads.campaign.status_update',
          payload: expect.objectContaining({ targetStatus: 'PAUSED', trigger: 'cpa_guardrail' }),
        }),
      }),
      { upsert: true, new: true }
    );
  });
});
