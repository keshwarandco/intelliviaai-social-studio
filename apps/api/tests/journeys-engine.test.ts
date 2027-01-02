import mongoose from 'mongoose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApiApp } from '../src/app.js';
import { JourneyEnrollmentModel } from '../src/models/journey-enrollment.model.js';
import { JourneyModel } from '../src/models/journey.model.js';
import { checkRecipientCompliance } from '../src/modules/compliance/preflight.service.js';
import { CreditLedgerService } from '../src/modules/billing/credit-ledger.service.js';
import { InMemoryAtomicCreditStore } from '../src/modules/billing/credit-ledger.store.js';
import {
  IntegrationsService,
  type IntegrationStore,
} from '../src/modules/integrations/integrations.service.js';
import {
  assertSafePublicUrlWithDns,
  evaluateJourneyRun,
  sanitizeWebhookHeaders,
  validatePublicWebhookUrl,
  type JourneyEvaluationContact,
} from '../src/modules/journeys/journeys.evaluator.js';
import { parseDelayMs } from '../src/modules/journeys/journeys.conditions.js';
import {
  InMemoryJourneysStore,
  JourneysService,
} from '../src/modules/journeys/journeys.service.js';
import { MessagingError, type MessagingStore } from '../src/modules/messaging/messaging.store.js';
import { createPhase3WorkerRuntimeDeps } from '../src/worker-phase3-runtime.js';
import { signAccessToken, type WorkspaceMembershipRecord } from '../src/plugins/auth-guard.js';
import { MissingTenantScopeError } from '../src/plugins/tenant-plugin.js';
import { createCompositionTestDeps, TEST_JWT_SECRET, TEST_VAULT_KEY } from './helpers/composition-deps.js';

async function buildJourneysTestApp() {
  const { deps, orgId, workspaceId, userId } = createCompositionTestDeps();
  const orgBId = new mongoose.Types.ObjectId().toHexString();
  const workspaceBId = new mongoose.Types.ObjectId().toHexString();
  const creatorUserId = new mongoose.Types.ObjectId().toHexString();
  const agentUserId = new mongoose.Types.ObjectId().toHexString();
  const analystUserId = new mongoose.Types.ObjectId().toHexString();
  const orgBUserId = new mongoose.Types.ObjectId().toHexString();

  const memberships = new Map<string, WorkspaceMembershipRecord>([
    [
      `${userId}:${workspaceId}`,
      {
        organizationId: orgId,
        workspaceId,
        userId,
        role: 'ORG_OWNER',
        dataRegion: 'uk-eu',
        status: 'active',
        organizationStatus: 'active',
        workspaceStatus: 'active',
      },
    ],
    [
      `${creatorUserId}:${workspaceId}`,
      {
        organizationId: orgId,
        workspaceId,
        userId: creatorUserId,
        role: 'CREATOR',
        dataRegion: 'uk-eu',
        status: 'active',
        organizationStatus: 'active',
        workspaceStatus: 'active',
      },
    ],
    [
      `${agentUserId}:${workspaceId}`,
      {
        organizationId: orgId,
        workspaceId,
        userId: agentUserId,
        role: 'INBOX_AGENT',
        dataRegion: 'uk-eu',
        status: 'active',
        organizationStatus: 'active',
        workspaceStatus: 'active',
      },
    ],
    [
      `${analystUserId}:${workspaceId}`,
      {
        organizationId: orgId,
        workspaceId,
        userId: analystUserId,
        role: 'ANALYST_READONLY',
        dataRegion: 'uk-eu',
        status: 'active',
        organizationStatus: 'active',
        workspaceStatus: 'active',
      },
    ],
    [
      `${orgBUserId}:${workspaceBId}`,
      {
        organizationId: orgBId,
        workspaceId: workspaceBId,
        userId: orgBUserId,
        role: 'ORG_OWNER',
        dataRegion: 'uk-eu',
        status: 'active',
        organizationStatus: 'active',
        workspaceStatus: 'active',
      },
    ],
  ]);

  const store = new InMemoryJourneysStore();
  const enqueuedOutbox: Array<Record<string, unknown>> = [];
  const journeysService = new JourneysService({
    store,
    enqueueOutbox: async (input) => {
      enqueuedOutbox.push(input as unknown as Record<string, unknown>);
      return input;
    },
  });

  const contactId = new mongoose.Types.ObjectId().toHexString();
  store.seedContact(workspaceId, {
    id: contactId,
    country: 'IN',
    timezone: 'Asia/Kolkata',
    email: 'ananya@example.in',
    phone: '+919876543210',
    tags: ['vip', 'webinar'],
    score: 82,
    emailOptIn: true,
    whatsappOptIn: true,
    smsOptIn: false,
    suppressedChannels: [],
    isErased: false,
  });

  const app = await buildApiApp({
    ...deps,
    journeysService,
    resolveMembership: async ({ userId: uid, workspaceId: wid }) =>
      memberships.get(`${uid}:${wid}`) ?? null,
  });

  const ownerToken = await signAccessToken(
    { userId, organizationId: orgId, defaultWorkspaceId: workspaceId },
    TEST_JWT_SECRET
  );
  const creatorToken = await signAccessToken(
    { userId: creatorUserId, organizationId: orgId, defaultWorkspaceId: workspaceId },
    TEST_JWT_SECRET
  );
  const agentToken = await signAccessToken(
    { userId: agentUserId, organizationId: orgId, defaultWorkspaceId: workspaceId },
    TEST_JWT_SECRET
  );
  const analystToken = await signAccessToken(
    { userId: analystUserId, organizationId: orgId, defaultWorkspaceId: workspaceId },
    TEST_JWT_SECRET
  );
  const orgBToken = await signAccessToken(
    { userId: orgBUserId, organizationId: orgBId, defaultWorkspaceId: workspaceBId },
    TEST_JWT_SECRET
  );

  return {
    app,
    store,
    enqueuedOutbox,
    orgId,
    workspaceId,
    workspaceBId,
    contactId,
    ownerToken,
    creatorToken,
    agentToken,
    analystToken,
    orgBToken,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Task 3: Visual Journey & Drip Automation Engine', () => {
  it('enforces tenant isolation fail-closed on JourneyModel and JourneyEnrollmentModel', async () => {
    await expect(JourneyModel.find({}).lean()).rejects.toThrow(MissingTenantScopeError);
    await expect(JourneyEnrollmentModel.findOne({}).lean()).rejects.toThrow(
      MissingTenantScopeError
    );
  });

  it('rejects cycles, self-loops, and SSRF webhook URLs on POST /api/v1/journeys', async () => {
    const { app, workspaceId, ownerToken } = await buildJourneysTestApp();

    const selfLoopRes = await app.inject({
      method: 'POST',
      url: '/api/v1/journeys',
      headers: { authorization: `Bearer ${ownerToken}`, 'x-workspace-id': workspaceId },
      payload: {
        name: 'Self Loop Journey',
        trigger: 'contact.created',
        nodes: [{ id: 'n1', type: 'trigger', config: {} }],
        edges: [{ source: 'n1', target: 'n1' }],
      },
    });
    expect(selfLoopRes.statusCode).toBe(400);

    const cycleRes = await app.inject({
      method: 'POST',
      url: '/api/v1/journeys',
      headers: { authorization: `Bearer ${ownerToken}`, 'x-workspace-id': workspaceId },
      payload: {
        name: 'Cyclic Journey',
        trigger: 'contact.created',
        nodes: [
          { id: 'n1', type: 'trigger', config: {} },
          { id: 'n2', type: 'delay', config: { delayMinutes: 5 } },
          { id: 'n3', type: 'create_task', config: { title: 'Follow up' } },
        ],
        edges: [
          { source: 'n1', target: 'n2' },
          { source: 'n2', target: 'n3' },
          { source: 'n3', target: 'n1' },
        ],
      },
    });
    expect(cycleRes.statusCode).toBe(400);

    for (const badUrl of [
      'http://169.254.169.254/latest/meta-data',
      'https://127.0.0.1/webhook',
      'https://localhost/webhook',
      'https://hooks.internal/event',
      'http://hooks.example.com/non-https',
    ]) {
      const ssrfRes = await app.inject({
        method: 'POST',
        url: '/api/v1/journeys',
        headers: { authorization: `Bearer ${ownerToken}`, 'x-workspace-id': workspaceId },
        payload: {
          name: 'SSRF Journey',
          trigger: 'form.submitted',
          nodes: [
            { id: 'n1', type: 'trigger', config: {} },
            { id: 'n2', type: 'webhook', config: { url: badUrl } },
          ],
          edges: [{ source: 'n1', target: 'n2' }],
        },
      });
      expect(ssrfRes.statusCode).toBe(400);
      expect(() => validatePublicWebhookUrl(badUrl)).toThrow();
    }

    await app.close();
  });

  it('enforces RBAC and workspace isolation across journey endpoints', async () => {
    const {
      app,
      workspaceId,
      workspaceBId,
      contactId,
      ownerToken,
      creatorToken,
      agentToken,
      analystToken,
      orgBToken,
      enqueuedOutbox,
    } = await buildJourneysTestApp();

    const unauth = await app.inject({ method: 'GET', url: '/api/v1/journeys' });
    expect(unauth.statusCode).toBe(401);

    const payload = {
      name: 'Welcome Drip',
      trigger: 'contact.created',
      status: 'DRAFT',
      nodes: [
        { id: 'start', type: 'trigger', config: {} },
        {
          id: 'check-country',
          type: 'if_else',
          config: { field: 'country', operator: 'eq', value: 'IN' },
        },
        {
          id: 'send-wa',
          type: 'send_message',
          config: { channel: 'whatsapp', body: 'Namaste!' },
        },
        { id: 'exit-ok', type: 'exit_goal', config: { goal: 'converted' } },
      ],
      edges: [
        { source: 'start', target: 'check-country' },
        { source: 'check-country', target: 'send-wa', conditionBranch: 'true' },
        { source: 'check-country', target: 'exit-ok', conditionBranch: 'false' },
      ],
      exitGoals: ['converted', 'unsubscribed', 'replied'],
    };

    const agentCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/journeys',
      headers: { authorization: `Bearer ${agentToken}`, 'x-workspace-id': workspaceId },
      payload,
    });
    expect(agentCreate.statusCode).toBe(403);

    const creatorCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/journeys',
      headers: { authorization: `Bearer ${creatorToken}`, 'x-workspace-id': workspaceId },
      payload,
    });
    expect(creatorCreate.statusCode).toBe(403);

    const ownerCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/journeys',
      headers: { authorization: `Bearer ${ownerToken}`, 'x-workspace-id': workspaceId },
      payload,
    });
    expect(ownerCreate.statusCode).toBe(201);
    const journeyId = (ownerCreate.json() as { journey: { id: string } }).journey.id;

    // CREATOR and ANALYST_READONLY have journeys:read
    const creatorList = await app.inject({
      method: 'GET',
      url: '/api/v1/journeys',
      headers: { authorization: `Bearer ${creatorToken}`, 'x-workspace-id': workspaceId },
    });
    expect(creatorList.statusCode).toBe(200);
    expect((creatorList.json() as { journeys: unknown[] }).journeys).toHaveLength(1);

    // INBOX_AGENT lacks journeys:read
    const agentList = await app.inject({
      method: 'GET',
      url: '/api/v1/journeys',
      headers: { authorization: `Bearer ${agentToken}`, 'x-workspace-id': workspaceId },
    });
    expect(agentList.statusCode).toBe(403);

    // ANALYST_READONLY cannot mutate status or trigger
    const analystPatch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/journeys/${journeyId}/status`,
      headers: { authorization: `Bearer ${analystToken}`, 'x-workspace-id': workspaceId },
      payload: { status: 'ACTIVE' },
    });
    expect(analystPatch.statusCode).toBe(403);

    // Activate journey
    const ownerActivate = await app.inject({
      method: 'PATCH',
      url: `/api/v1/journeys/${journeyId}/status`,
      headers: { authorization: `Bearer ${ownerToken}`, 'x-workspace-id': workspaceId },
      payload: { status: 'ACTIVE' },
    });
    expect(ownerActivate.statusCode).toBe(200);
    expect((ownerActivate.json() as { journey: { status: string } }).journey.status).toBe('ACTIVE');

    // Trigger journey
    const triggerRes = await app.inject({
      method: 'POST',
      url: '/api/v1/journeys/trigger',
      headers: { authorization: `Bearer ${ownerToken}`, 'x-workspace-id': workspaceId },
      payload: {
        trigger: 'contact.created',
        contactId,
        eventPayload: { replyIntent: 'interested', score: 90 },
      },
    });
    expect(triggerRes.statusCode).toBe(202);
    const triggerBody = triggerRes.json() as { enrollments: Array<{ id: string; journeyId: string }> };
    expect(triggerBody.enrollments).toHaveLength(1);
    expect(triggerBody.enrollments[0]?.journeyId).toBe(journeyId);
    expect(enqueuedOutbox).toHaveLength(1);
    expect(enqueuedOutbox[0]?.eventType).toBe('journey.step.due');

    // List enrollments
    const enrollmentsRes = await app.inject({
      method: 'GET',
      url: `/api/v1/journeys/${journeyId}/enrollments`,
      headers: { authorization: `Bearer ${analystToken}`, 'x-workspace-id': workspaceId },
    });
    expect(enrollmentsRes.statusCode).toBe(200);
    expect((enrollmentsRes.json() as { enrollments: unknown[] }).enrollments).toHaveLength(1);

    // Cross-tenant Workspace B cannot read or mutate Workspace A's journey
    const crossList = await app.inject({
      method: 'GET',
      url: '/api/v1/journeys',
      headers: { authorization: `Bearer ${orgBToken}`, 'x-workspace-id': workspaceBId },
    });
    expect(crossList.statusCode).toBe(200);
    expect((crossList.json() as { journeys: unknown[] }).journeys).toHaveLength(0);

    const crossEnrollments = await app.inject({
      method: 'GET',
      url: `/api/v1/journeys/${journeyId}/enrollments`,
      headers: { authorization: `Bearer ${orgBToken}`, 'x-workspace-id': workspaceBId },
    });
    expect(crossEnrollments.statusCode).toBe(404);

    await app.close();
  });

  it('evaluates If/Else branching for country, tag, score, and replyIntent', async () => {
    const contact: JourneyEvaluationContact = {
      id: 'c-1',
      country: 'GB',
      timezone: 'Europe/London',
      email: 'uk@example.co.uk',
      tags: ['vip', 'enterprise'],
      score: 85,
      replyIntent: 'interested',
      emailOptIn: true,
    };

    const makeBranchJourney = (ifConfig: Record<string, unknown>) => ({
      id: 'j-branch',
      nodes: [
        { id: 't', type: 'trigger' as const, config: {} },
        { id: 'cond', type: 'if_else' as const, config: ifConfig },
        { id: 'yes', type: 'create_task' as const, config: { title: 'Matched branch' } },
        { id: 'no', type: 'create_task' as const, config: { title: 'Fallback branch' } },
      ],
      edges: [
        { source: 't', target: 'cond' },
        { source: 'cond', target: 'yes', conditionBranch: 'true' },
        { source: 'cond', target: 'no', conditionBranch: 'false' },
      ],
      exitGoals: ['converted' as const],
    });

    const cases: Array<{ config: Record<string, unknown>; expectedTitle: string }> = [
      { config: { field: 'country', operator: 'eq', value: 'GB' }, expectedTitle: 'Matched branch' },
      { config: { field: 'country', operator: 'eq', value: 'US' }, expectedTitle: 'Fallback branch' },
      { config: { field: 'tag', operator: 'contains', value: 'vip' }, expectedTitle: 'Matched branch' },
      { config: { field: 'score', operator: 'gte', value: 80 }, expectedTitle: 'Matched branch' },
      { config: { field: 'score', operator: 'gte', value: 95 }, expectedTitle: 'Fallback branch' },
      { config: { field: 'replyIntent', operator: 'eq', value: 'interested' }, expectedTitle: 'Matched branch' },
    ];

    for (const tc of cases) {
      const createdTasks: string[] = [];
      const result = await evaluateJourneyRun({
        journey: makeBranchJourney(tc.config),
        enrollment: {
          id: 'enr-1',
          contactId: contact.id,
          currentNodeId: 't',
          stepsExecuted: 0,
          visitedNodeIds: [],
          context: {},
        },
        contact,
        executors: {
          checkCompliance: () => ({ allowed: true }),
          sendMessage: async () => ({ status: 'QUEUED' }),
          callWebhook: async () => undefined,
          createTask: async ({ config }) => {
            createdTasks.push(String(config.title));
          },
        },
      });
      expect(result.status).toBe('COMPLETED');
      expect(createdTasks).toEqual([tc.expectedTitle]);
    }
  });

  it('defers SendMessage via nextRunAt during quiet hours and exits on unsubscribed/ExitGoal', async () => {
    const contact: JourneyEvaluationContact = {
      id: 'c-in-1',
      country: 'IN',
      timezone: 'Asia/Kolkata',
      email: 'lead@example.in',
      phone: '+919876543210',
      emailOptIn: true,
      whatsappOptIn: true,
    };

    const sendSpy = vi.fn().mockResolvedValue({ status: 'QUEUED' });
    // 2027-01-01T18:00:00Z is 23:30 IST (outside India 09:00-21:00 allowed hours)
    const quietNow = new Date('2027-01-01T18:00:00.000Z');

    const quietResult = await evaluateJourneyRun({
      journey: {
        id: 'j-quiet',
        nodes: [
          { id: 't', type: 'trigger', config: {} },
          {
            id: 'msg',
            type: 'send_message',
            config: { channel: 'whatsapp', body: 'Hello from Intellivia' },
          },
          { id: 'after', type: 'create_task', config: { title: 'After send' } },
        ],
        edges: [
          { source: 't', target: 'msg' },
          { source: 'msg', target: 'after' },
        ],
        exitGoals: ['converted', 'unsubscribed'],
      },
      enrollment: {
        id: 'enr-quiet',
        contactId: contact.id,
        currentNodeId: 't',
        stepsExecuted: 0,
        visitedNodeIds: [],
        context: {},
      },
      contact,
      now: quietNow,
      executors: {
        checkCompliance: ({ contact: c, channel, nowUtc }) =>
          checkRecipientCompliance({
            workspace: { country: 'IN', emailDkimVerified: true },
            contact: c,
            channel,
            nowUtc,
          }),
        sendMessage: sendSpy,
        callWebhook: async () => undefined,
        createTask: async () => undefined,
      },
    });

    expect(sendSpy).not.toHaveBeenCalled();
    expect(quietResult.status).toBe('WAITING');
    expect(quietResult.currentNodeId).toBe('msg');
    expect(quietResult.nextRunAt).toBeInstanceOf(Date);
    expect(quietResult.nextRunAt!.getTime()).toBeGreaterThan(quietNow.getTime());

    // Unsubscribed / suppressed contact exits immediately without sending
    const suppressedResult = await evaluateJourneyRun({
      journey: {
        id: 'j-quiet',
        nodes: [
          { id: 'msg', type: 'send_message', config: { channel: 'whatsapp', body: 'Hi' } },
          { id: 'after', type: 'create_task', config: { title: 'Should not run' } },
        ],
        edges: [{ source: 'msg', target: 'after' }],
        exitGoals: ['converted', 'unsubscribed'],
      },
      enrollment: {
        id: 'enr-sup',
        contactId: contact.id,
        currentNodeId: 'msg',
        stepsExecuted: 0,
        visitedNodeIds: [],
        context: {},
      },
      contact: { ...contact, suppressedChannels: ['whatsapp'] },
      now: new Date('2027-01-02T05:00:00.000Z'), // 10:30 IST allowed hours
      executors: {
        checkCompliance: ({ contact: c, channel, nowUtc }) =>
          checkRecipientCompliance({
            workspace: { country: 'IN', emailDkimVerified: true },
            contact: c,
            channel,
            nowUtc,
          }),
        sendMessage: sendSpy,
        callWebhook: async () => undefined,
        createTask: async () => undefined,
      },
    });

    expect(sendSpy).not.toHaveBeenCalled();
    expect(suppressedResult.status).toBe('EXITED');
    expect(suppressedResult.exitGoal).toBe('unsubscribed');

    // Explicit exit_goal node terminates immediately before downstream nodes
    const taskSpy = vi.fn();
    const exitNodeResult = await evaluateJourneyRun({
      journey: {
        id: 'j-exit',
        nodes: [
          { id: 't', type: 'trigger', config: {} },
          { id: 'goal', type: 'exit_goal', config: { goal: 'replied' } },
          { id: 'after', type: 'create_task', config: { title: 'Must not run' } },
        ],
        edges: [
          { source: 't', target: 'goal' },
          { source: 'goal', target: 'after' },
        ],
        exitGoals: ['replied'],
      },
      enrollment: {
        id: 'enr-exit',
        contactId: contact.id,
        currentNodeId: 't',
        stepsExecuted: 0,
        visitedNodeIds: [],
        context: {},
      },
      contact,
      executors: {
        checkCompliance: () => ({ allowed: true }),
        sendMessage: sendSpy,
        callWebhook: async () => undefined,
        createTask: taskSpy,
      },
    });
    expect(exitNodeResult.status).toBe('EXITED');
    expect(exitNodeResult.exitGoal).toBe('replied');
    expect(taskSpy).not.toHaveBeenCalled();
  });

  it('enforces maxStepsPerRun infinite-loop guard and fail-closed Webhook SSRF/HTTP errors', async () => {
    const contact: JourneyEvaluationContact = {
      id: 'c-guard',
      country: 'GB',
      timezone: 'Europe/London',
      emailOptIn: true,
    };

    const manyNodes = Array.from({ length: 6 }, (_, i) => ({
      id: `n${i}`,
      type: (i === 0 ? 'trigger' : 'create_task') as 'trigger' | 'create_task',
      config: { title: `Step ${i}` },
    }));
    const manyEdges = manyNodes.slice(0, -1).map((n, i) => ({
      source: n.id,
      target: manyNodes[i + 1]!.id,
    }));

    const maxStepsRes = await evaluateJourneyRun({
      journey: {
        id: 'j-max',
        nodes: manyNodes,
        edges: manyEdges,
        exitGoals: ['converted'],
      },
      enrollment: {
        id: 'enr-max',
        contactId: contact.id,
        currentNodeId: 'n0',
        stepsExecuted: 0,
        visitedNodeIds: [],
        context: {},
      },
      contact,
      maxStepsPerRun: 3,
      executors: {
        checkCompliance: () => ({ allowed: true }),
        sendMessage: async () => ({ status: 'QUEUED' }),
        callWebhook: async () => undefined,
        createTask: async () => undefined,
      },
    });

    expect(maxStepsRes.status).toBe('FAILED');
    expect(maxStepsRes.errorCode).toBe('MAX_STEPS_EXCEEDED');

    // Runtime SSRF guard blocks metadata IP even if bypassed at creation
    const fetchSpy = vi.fn();
    const ssrfRuntimeRes = await evaluateJourneyRun({
      journey: {
        id: 'j-ssrf-rt',
        nodes: [
          {
            id: 'wh',
            type: 'webhook',
            config: { url: 'http://169.254.169.254/latest/meta-data' },
          },
        ],
        edges: [],
        exitGoals: ['converted'],
      },
      enrollment: {
        id: 'enr-ssrf',
        contactId: contact.id,
        currentNodeId: 'wh',
        stepsExecuted: 0,
        visitedNodeIds: [],
        context: {},
      },
      contact,
      executors: {
        checkCompliance: () => ({ allowed: true }),
        sendMessage: async () => ({ status: 'QUEUED' }),
        callWebhook: fetchSpy,
        createTask: async () => undefined,
      },
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(ssrfRuntimeRes.status).toBe('FAILED');
    expect(ssrfRuntimeRes.errorCode).toBe('SSRF_BLOCKED_URL');
  });

  it('rotates SendMessage idempotencyKey after quiet-hours deferral, classifies 4xx vs 5xx MessagingError, applies DLT/physical-address fallback, and blocks DNS-resolved private IPs + restricted headers', async () => {
    const seenKeys: string[] = [];
    const sendSpy = vi.fn(async ({ idempotencyKey }: { idempotencyKey: string }) => {
      seenKeys.push(idempotencyKey);
      if (seenKeys.length === 1) {
        return {
          status: 'DEFERRED' as const,
          deferUntilUtc: new Date('2027-01-02T04:00:00.000Z'),
        };
      }
      return { status: 'QUEUED' as const };
    });

    const contact: JourneyEvaluationContact = {
      id: 'c-rot',
      country: 'GB',
      timezone: 'Europe/London',
      email: 'uk@example.com',
      emailOptIn: true,
    };
    const journey = {
      id: 'j-rot',
      nodes: [{ id: 'msg', type: 'send_message' as const, config: { channel: 'email', body: 'Hello' } }],
      edges: [],
      exitGoals: ['converted' as const],
    };

    const run1 = await evaluateJourneyRun({
      journey,
      enrollment: {
        id: 'enr-rot',
        contactId: contact.id,
        currentNodeId: 'msg',
        stepsExecuted: 0,
        visitedNodeIds: [],
        context: {},
      },
      contact,
      executors: {
        checkCompliance: () => ({ allowed: true }),
        sendMessage: sendSpy,
        callWebhook: async () => undefined,
        createTask: async () => undefined,
      },
    });
    expect(run1.status).toBe('WAITING');

    const run2 = await evaluateJourneyRun({
      journey,
      enrollment: {
        id: 'enr-rot',
        contactId: contact.id,
        currentNodeId: 'msg',
        stepsExecuted: run1.stepsExecuted,
        visitedNodeIds: run1.visitedNodeIds,
        context: run1.context,
      },
      contact,
      executors: {
        checkCompliance: () => ({ allowed: true }),
        sendMessage: sendSpy,
        callWebhook: async () => undefined,
        createTask: async () => undefined,
      },
    });
    expect(run2.status).toBe('COMPLETED');
    expect(seenKeys).toHaveLength(2);
    expect(seenKeys[0]).not.toBe(seenKeys[1]);

    // 4xx vs 5xx MessagingError classification in createPhase3WorkerRuntimeDeps
    const wsId = new mongoose.Types.ObjectId().toHexString();
    const orgId = new mongoose.Types.ObjectId().toHexString();
    const integrationStore: IntegrationStore = {
      async listByWorkspace() {
        return [];
      },
      async findById() {
        return null;
      },
      async findByProvider() {
        return [];
      },
      async create() {
        throw new Error('unused');
      },
      async updateHealth() {
        return null;
      },
      async deleteById() {
        return false;
      },
    };
    const integrationsService = new IntegrationsService({
      vaultMasterKey: TEST_VAULT_KEY,
      store: integrationStore,
      getPlatformCredentials: (provider) => {
        if (provider === 'smsgatewayhub_dlt') {
          return { apiKey: 'dlt-key', senderHeader: 'INTLVA', dltEntityId: '110100000099' };
        }
        if (provider === 'resend_email') {
          return { apiKey: 're_key', fromEmail: 'hi@example.com', physicalAddress: '123 Main St, NY' };
        }
        return null;
      },
    });
    const messagingStore: MessagingStore = {
      async findContact() {
        return {
          id: 'c-in-dlt',
          country: 'IN',
          timezone: 'Asia/Kolkata',
          phone: '+919876543210',
          smsOptIn: true,
        };
      },
      async getWorkspaceComplianceConfig() {
        return { country: 'IN', emailDkimVerified: true };
      },
      async findReceiptByIdempotencyKey() {
        return null;
      },
      async createDeliveryReceipt() {
        throw new MessagingError(402, 'Insufficient credits', 'INSUFFICIENT_CREDITS');
      },
      async updateReceipt() {
        return null;
      },
    };
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}', { status: 200 }));
    const creditLedger = new CreditLedgerService(new InMemoryAtomicCreditStore({ [orgId]: 100 }));
    const { journeysRepo } = createPhase3WorkerRuntimeDeps({
      integrationsService,
      messagingStore,
      creditLedger,
      fetchImpl: fetchMock,
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    });

    // Compliance check resolves dltEntityId from integration fallback
    const complianceDecision = await journeysRepo.checkCompliance({
      workspaceId: wsId,
      contact: {
        id: 'c-in-dlt',
        country: 'IN',
        timezone: 'Asia/Kolkata',
        phone: '+919876543210',
        smsOptIn: true,
      },
      channel: 'sms',
      dltTemplateId: 'tmpl-1',
      nowUtc: new Date('2027-01-02T05:00:00.000Z'),
    });
    expect(complianceDecision).toEqual({ allowed: true });

    // 402 MessagingError => retryable: false
    const err4xx = await journeysRepo.sendMessage({
      workspaceId: wsId,
      organizationId: orgId,
      contact: {
        id: 'c-in-dlt',
        country: 'IN',
        timezone: 'Asia/Kolkata',
        phone: '+919876543210',
        smsOptIn: true,
      },
      channel: 'sms',
      config: { body: 'Hi', dltTemplateId: 'tmpl-1' },
      nodeId: 'n-msg',
      idempotencyKey: 'key-4xx',
    });
    expect(err4xx.status).toBe('FAILED');
    expect(err4xx.retryable).toBe(false);

    // 5xx MessagingError => retryable: true
    const deps5xx = createPhase3WorkerRuntimeDeps({
      integrationsService,
      messagingStore: {
        ...messagingStore,
        async createDeliveryReceipt() {
          throw new MessagingError(503, 'Upstream unavailable', 'UPSTREAM_503');
        },
      },
      creditLedger,
      fetchImpl: fetchMock,
    });
    const err5xx = await deps5xx.journeysRepo.sendMessage({
      workspaceId: wsId,
      organizationId: orgId,
      contact: {
        id: 'c-in-dlt',
        country: 'IN',
        timezone: 'Asia/Kolkata',
        phone: '+919876543210',
        smsOptIn: true,
      },
      channel: 'sms',
      config: { body: 'Hi', dltTemplateId: 'tmpl-1' },
      nodeId: 'n-msg',
      idempotencyKey: 'key-5xx',
    });
    expect(err5xx.status).toBe('FAILED');
    expect(err5xx.retryable).toBe(true);

    // DNS-resolved private IP blocking across IPv4 & IPv6
    for (const privateIp of [
      '127.0.0.1',
      '169.254.169.254',
      '10.0.0.5',
      '172.16.5.1',
      '192.168.1.10',
      '100.64.0.1',
      '::1',
      'fc00::1',
      'fe80::1',
      '::ffff:127.0.0.1',
    ]) {
      await expect(
        assertSafePublicUrlWithDns('https://hooks.example.com/event', async () => [
          { address: privateIp, family: privateIp.includes(':') ? 6 : 4 },
        ])
      ).rejects.toThrow(/non-public IP/i);
    }

    // Restricted header stripping
    const cleanHeaders = sanitizeWebhookHeaders({
      Host: 'evil.internal',
      'Content-Length': '999',
      Connection: 'keep-alive',
      'Transfer-Encoding': 'chunked',
      Cookie: 'session=abc',
      'X-Forwarded-For': '127.0.0.1',
      'X-Custom-Header': 'safe-value',
    });
    expect(cleanHeaders).toEqual({ 'X-Custom-Header': 'safe-value' });

    await journeysRepo.callWebhook({
      url: 'https://hooks.example.com/event',
      method: 'POST',
      headers: {
        Host: 'evil.internal',
        Cookie: 'secret=1',
        'X-Forwarded-Host': '169.254.169.254',
        'X-Signature': 'sig-123',
      },
      body: { ok: true },
      timeoutMs: 5000,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://hooks.example.com/event',
      expect.objectContaining({
        headers: { 'X-Signature': 'sig-123', 'content-type': 'application/json' },
      })
    );
  });

  it('parses delayMinutes cleanly and supports defensive minutes fallback in parseDelayMs', () => {
    expect(parseDelayMs({ delayMinutes: 15 })).toBe(15 * 60_000);
    expect(parseDelayMs({ minutes: 60 })).toBe(60 * 60_000);
    expect(parseDelayMs({ delayMinutes: 10, minutes: 60 })).toBe(10 * 60_000);
  });
});
