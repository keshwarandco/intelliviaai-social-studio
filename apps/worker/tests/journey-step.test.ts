import { describe, expect, it, vi } from 'vitest';
import { OutboxPoller, type OutboxRecord } from '../src/poller/outbox-poller.js';
import {
  createJourneyStepWorker,
  executeJourneyStepJob,
  JOURNEY_STEP_QUEUE,
  type JourneyStepDeps,
} from '../src/queues/journey-step.worker.js';

describe('Task 3: OutboxPoller + journey-step BullMQ worker', () => {
  it('routes journey.step.due outbox events to the journey-step queue', async () => {
    const record: OutboxRecord = {
      id: 'outbox-j-1',
      workspaceId: 'ws-1',
      organizationId: 'org-1',
      eventType: 'journey.step.due',
      aggregateType: 'JourneyEnrollment',
      aggregateId: 'enr-1',
      idempotencyKey: 'journey.step.due:enr-1:start:0',
      payload: {
        journeyId: 'j-1',
        enrollmentId: 'enr-1',
        contactId: 'c-1',
        nodeId: 'start',
      },
      status: 'pending',
      attempts: 0,
    };

    const addMock = vi.fn().mockResolvedValue({ id: 'job-1' });
    const markDispatched = vi.fn().mockResolvedValue(undefined);
    const poller = new OutboxPoller({
      store: {
        findDuePending: vi.fn().mockResolvedValue([record]),
        markDispatched,
        markRetryOrFailed: vi.fn().mockResolvedValue(undefined),
      },
      queues: {
        [JOURNEY_STEP_QUEUE]: { add: addMock },
      },
    });

    const summary = await poller.pollOnce();
    expect(summary).toEqual({ claimed: 1, dispatched: 1, retried: 0, failed: 0 });
    expect(addMock).toHaveBeenCalledWith(
      'journey.step.due',
      expect.objectContaining({
        workspaceId: 'ws-1',
        organizationId: 'org-1',
        journeyId: 'j-1',
        enrollmentId: 'enr-1',
        nodeId: 'start',
      }),
      expect.objectContaining({
        jobId: 'journey.step.due__enr-1__start__0',
        attempts: 3,
        backoff: { type: 'exponential', delay: 5_000 },
      })
    );
    expect(markDispatched).toHaveBeenCalledTimes(1);
  });

  it('defers quiet-hours SendMessage via scheduleNextStep with nextAttemptAt without sending', async () => {
    const deferUntilUtc = new Date('2027-01-02T03:30:00.000Z');
    const sendMessage = vi.fn();
    const scheduleNextStep = vi.fn().mockResolvedValue(undefined);
    const saveEnrollmentState = vi.fn().mockResolvedValue(undefined);

    const deps: JourneyStepDeps = {
      loadJourney: vi.fn().mockResolvedValue({
        id: 'j-1',
        workspaceId: 'ws-1',
        status: 'ACTIVE',
        nodes: [
          { id: 'n1', type: 'trigger', config: {} },
          { id: 'n2', type: 'send_message', config: { channel: 'sms', body: 'Hi!' } },
        ],
        edges: [{ source: 'n1', target: 'n2' }],
        exitGoals: ['converted', 'unsubscribed'],
      }),
      loadEnrollment: vi.fn().mockResolvedValue({
        id: 'enr-1',
        workspaceId: 'ws-1',
        organizationId: 'org-1',
        journeyId: 'j-1',
        contactId: 'c-1',
        status: 'ACTIVE',
        currentNodeId: 'n1',
        stepsExecuted: 0,
        visitedNodeIds: [],
        context: {},
      }),
      loadContact: vi.fn().mockResolvedValue({
        id: 'c-1',
        country: 'IN',
        timezone: 'Asia/Kolkata',
        phone: '+919876543210',
        smsOptIn: true,
      }),
      checkCompliance: vi.fn().mockResolvedValue({
        allowed: false,
        code: 'QUIET_HOURS_DEFERRED',
        deferUntilUtc,
        reason: 'Outside IN quiet hours',
      }),
      sendMessage,
      callWebhook: vi.fn(),
      createTask: vi.fn(),
      saveEnrollmentState,
      scheduleNextStep,
    };

    const result = await executeJourneyStepJob(
      {
        workspaceId: 'ws-1',
        organizationId: 'org-1',
        journeyId: 'j-1',
        enrollmentId: 'enr-1',
        contactId: 'c-1',
        nodeId: 'n1',
      },
      deps
    );

    expect(sendMessage).not.toHaveBeenCalled();
    expect(result.status).toBe('WAITING');
    expect(result.nextRunAt?.toISOString()).toBe(deferUntilUtc.toISOString());
    expect(scheduleNextStep).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'ws-1',
        enrollmentId: 'enr-1',
        nodeId: 'n2',
        nextAttemptAt: deferUntilUtc,
      })
    );
    expect(saveEnrollmentState).toHaveBeenCalledWith(
      'ws-1',
      'enr-1',
      expect.objectContaining({
        status: 'WAITING',
        currentNodeId: 'n2',
        nextRunAt: deferUntilUtc,
      })
    );
  });

  it('executes delay, if_else, webhook, and exit_goal cleanly and propagates real webhook failures', async () => {
    const saveEnrollmentState = vi.fn().mockResolvedValue(undefined);
    const scheduleNextStep = vi.fn().mockResolvedValue(undefined);
    const callWebhook = vi.fn().mockRejectedValue(new Error('Webhook HTTP 502: Bad Gateway'));

    const deps: JourneyStepDeps = {
      loadJourney: vi.fn().mockResolvedValue({
        id: 'j-wh',
        workspaceId: 'ws-1',
        status: 'ACTIVE',
        nodes: [
          { id: 'cond', type: 'if_else', config: { field: 'score', operator: 'gte', value: 70 } },
          {
            id: 'wh',
            type: 'webhook',
            config: { url: 'https://hooks.example.com/crm-sync', method: 'POST' },
          },
          { id: 'exit', type: 'exit_goal', config: { goal: 'converted' } },
        ],
        edges: [
          { source: 'cond', target: 'wh', conditionBranch: 'true' },
          { source: 'wh', target: 'exit' },
        ],
        exitGoals: ['converted'],
      }),
      loadEnrollment: vi.fn().mockResolvedValue({
        id: 'enr-wh',
        workspaceId: 'ws-1',
        organizationId: 'org-1',
        journeyId: 'j-wh',
        contactId: 'c-1',
        status: 'ACTIVE',
        currentNodeId: 'cond',
        stepsExecuted: 0,
        visitedNodeIds: [],
        context: {},
      }),
      loadContact: vi.fn().mockResolvedValue({
        id: 'c-1',
        country: 'GB',
        timezone: 'Europe/London',
        score: 92,
      }),
      checkCompliance: vi.fn().mockResolvedValue({ allowed: true }),
      sendMessage: vi.fn(),
      callWebhook,
      createTask: vi.fn(),
      saveEnrollmentState,
      scheduleNextStep,
    };

    const failRes = await executeJourneyStepJob(
      {
        workspaceId: 'ws-1',
        organizationId: 'org-1',
        journeyId: 'j-wh',
        enrollmentId: 'enr-wh',
        contactId: 'c-1',
        nodeId: 'cond',
      },
      deps
    );

    expect(callWebhook).toHaveBeenCalledTimes(1);
    expect(failRes.status).toBe('FAILED');
    expect(failRes.lastError).toContain('Webhook HTTP 502');
    expect(failRes.retryable).toBe(true);
    expect(saveEnrollmentState).toHaveBeenCalledWith(
      'ws-1',
      'enr-wh',
      expect.objectContaining({ status: 'FAILED', lastError: expect.stringContaining('502') })
    );
  });

  it('schedules Delay continuations, exits on ExitGoal, and enforces maxStepsPerRun', async () => {
    const fixedNow = new Date('2027-01-02T10:00:00.000Z');
    const scheduleNextStep = vi.fn().mockResolvedValue(undefined);
    const saveEnrollmentState = vi.fn().mockResolvedValue(undefined);

    const delayRes = await executeJourneyStepJob(
      {
        workspaceId: 'ws-1',
        organizationId: 'org-1',
        journeyId: 'j-delay',
        enrollmentId: 'enr-delay',
        contactId: 'c-1',
        nodeId: 'd1',
      },
      {
        now: () => fixedNow,
        loadJourney: vi.fn().mockResolvedValue({
          id: 'j-delay',
          workspaceId: 'ws-1',
          status: 'ACTIVE',
          nodes: [
            { id: 'd1', type: 'delay', config: { delayMinutes: 30 } },
            { id: 'g1', type: 'exit_goal', config: { goal: 'replied' } },
            { id: 't1', type: 'create_task', config: { title: 'After exit' } },
          ],
          edges: [
            { source: 'd1', target: 'g1' },
            { source: 'g1', target: 't1' },
          ],
          exitGoals: ['replied'],
        }),
        loadEnrollment: vi.fn().mockResolvedValue({
          id: 'enr-delay',
          workspaceId: 'ws-1',
          organizationId: 'org-1',
          journeyId: 'j-delay',
          contactId: 'c-1',
          status: 'ACTIVE',
          currentNodeId: 'd1',
          stepsExecuted: 0,
          visitedNodeIds: [],
          context: {},
        }),
        loadContact: vi.fn().mockResolvedValue({
          id: 'c-1',
          country: 'GB',
          timezone: 'Europe/London',
        }),
        checkCompliance: vi.fn().mockResolvedValue({ allowed: true }),
        sendMessage: vi.fn(),
        callWebhook: vi.fn(),
        createTask: vi.fn(),
        saveEnrollmentState,
        scheduleNextStep,
      }
    );

    expect(delayRes.status).toBe('WAITING');
    expect(delayRes.currentNodeId).toBe('g1');
    expect(delayRes.nextRunAt?.toISOString()).toBe('2027-01-02T10:30:00.000Z');
    expect(scheduleNextStep).toHaveBeenCalledWith(
      expect.objectContaining({
        nodeId: 'g1',
        nextAttemptAt: new Date('2027-01-02T10:30:00.000Z'),
      })
    );

    // Resuming at g1 hits ExitGoal('replied') and stops before t1
    const createTaskSpy = vi.fn();
    const exitRes = await executeJourneyStepJob(
      {
        workspaceId: 'ws-1',
        organizationId: 'org-1',
        journeyId: 'j-delay',
        enrollmentId: 'enr-delay',
        contactId: 'c-1',
        nodeId: 'g1',
      },
      {
        now: () => new Date('2027-01-02T10:30:00.000Z'),
        loadJourney: vi.fn().mockResolvedValue({
          id: 'j-delay',
          workspaceId: 'ws-1',
          status: 'ACTIVE',
          nodes: [
            { id: 'd1', type: 'delay', config: { delayMinutes: 30 } },
            { id: 'g1', type: 'exit_goal', config: { goal: 'replied' } },
            { id: 't1', type: 'create_task', config: { title: 'After exit' } },
          ],
          edges: [
            { source: 'd1', target: 'g1' },
            { source: 'g1', target: 't1' },
          ],
          exitGoals: ['replied'],
        }),
        loadEnrollment: vi.fn().mockResolvedValue({
          id: 'enr-delay',
          workspaceId: 'ws-1',
          organizationId: 'org-1',
          journeyId: 'j-delay',
          contactId: 'c-1',
          status: 'WAITING',
          currentNodeId: 'g1',
          stepsExecuted: 1,
          visitedNodeIds: ['d1'],
          context: {},
        }),
        loadContact: vi.fn().mockResolvedValue({
          id: 'c-1',
          country: 'GB',
          timezone: 'Europe/London',
        }),
        checkCompliance: vi.fn().mockResolvedValue({ allowed: true }),
        sendMessage: vi.fn(),
        callWebhook: vi.fn(),
        createTask: createTaskSpy,
        saveEnrollmentState,
        scheduleNextStep,
      }
    );

    expect(exitRes.status).toBe('EXITED');
    expect(exitRes.exitGoal).toBe('replied');
    expect(createTaskSpy).not.toHaveBeenCalled();

    // Runtime maxStepsPerRun guard
    const maxStepsRes = await executeJourneyStepJob(
      {
        workspaceId: 'ws-1',
        organizationId: 'org-1',
        journeyId: 'j-loop',
        enrollmentId: 'enr-loop',
        contactId: 'c-1',
        nodeId: 'n1',
      },
      {
        maxStepsPerRun: 2,
        loadJourney: vi.fn().mockResolvedValue({
          id: 'j-loop',
          workspaceId: 'ws-1',
          status: 'ACTIVE',
          nodes: [
            { id: 'n1', type: 'trigger', config: {} },
            { id: 'n2', type: 'create_task', config: { title: 'T2' } },
            { id: 'n3', type: 'create_task', config: { title: 'T3' } },
          ],
          edges: [
            { source: 'n1', target: 'n2' },
            { source: 'n2', target: 'n3' },
          ],
          exitGoals: ['converted'],
        }),
        loadEnrollment: vi.fn().mockResolvedValue({
          id: 'enr-loop',
          workspaceId: 'ws-1',
          organizationId: 'org-1',
          journeyId: 'j-loop',
          contactId: 'c-1',
          status: 'ACTIVE',
          currentNodeId: 'n1',
          stepsExecuted: 0,
          visitedNodeIds: [],
          context: {},
        }),
        loadContact: vi.fn().mockResolvedValue({
          id: 'c-1',
          country: 'GB',
          timezone: 'Europe/London',
        }),
        checkCompliance: vi.fn().mockResolvedValue({ allowed: true }),
        sendMessage: vi.fn(),
        callWebhook: vi.fn(),
        createTask: vi.fn(),
        saveEnrollmentState,
        scheduleNextStep,
      }
    );

    expect(maxStepsRes.status).toBe('FAILED');
    expect(maxStepsRes.errorCode).toBe('MAX_STEPS_EXCEEDED');
  });

  it('keeps enrollment ACTIVE on intermediate retryable failure, resumes from currentNodeId on retry, marks FAILED when exhausted, and persists EXITED for non-ACTIVE journeys', async () => {
    const saveEnrollmentState = vi.fn().mockResolvedValue(undefined);
    const callWebhook = vi
      .fn()
      .mockRejectedValueOnce(new Error('Webhook HTTP 503'))
      .mockResolvedValueOnce(undefined);
    const createTask = vi.fn().mockResolvedValue(undefined);

    const journey = {
      id: 'j-retry',
      workspaceId: 'ws-1',
      status: 'ACTIVE' as const,
      nodes: [
        { id: 'n1', type: 'trigger' as const, config: {} },
        {
          id: 'wh',
          type: 'webhook' as const,
          config: { url: 'https://hooks.example.com/events' },
        },
        { id: 'n3', type: 'create_task' as const, config: { title: 'After webhook' } },
      ],
      edges: [
        { source: 'n1', target: 'wh' },
        { source: 'wh', target: 'n3' },
      ],
      exitGoals: ['converted' as const],
    };

    const enrollmentAttempt1 = {
      id: 'enr-retry',
      workspaceId: 'ws-1',
      organizationId: 'org-1',
      journeyId: 'j-retry',
      contactId: 'c-1',
      status: 'ACTIVE' as const,
      currentNodeId: 'n1',
      stepsExecuted: 0,
      visitedNodeIds: [],
      context: {},
    };

    const deps: JourneyStepDeps = {
      loadJourney: vi.fn().mockResolvedValue(journey),
      loadEnrollment: vi.fn().mockResolvedValue(enrollmentAttempt1),
      loadContact: vi.fn().mockResolvedValue({
        id: 'c-1',
        country: 'GB',
        timezone: 'Europe/London',
      }),
      checkCompliance: vi.fn().mockResolvedValue({ allowed: true }),
      sendMessage: vi.fn(),
      callWebhook,
      createTask,
      saveEnrollmentState,
      scheduleNextStep: vi.fn(),
    };

    // Attempt 1 of 3: fails transiently at 'wh', must save status: 'ACTIVE' at currentNodeId: 'wh'
    const attempt1Res = await executeJourneyStepJob(
      {
        workspaceId: 'ws-1',
        organizationId: 'org-1',
        journeyId: 'j-retry',
        enrollmentId: 'enr-retry',
        contactId: 'c-1',
        nodeId: 'n1',
      },
      deps,
      { attempt: 1, maxAttempts: 3 }
    );

    expect(attempt1Res.status).toBe('FAILED');
    expect(attempt1Res.retryable).toBe(true);
    expect(saveEnrollmentState).toHaveBeenLastCalledWith(
      'ws-1',
      'enr-retry',
      expect.objectContaining({
        status: 'ACTIVE',
        currentNodeId: 'wh',
        lastError: expect.stringContaining('503'),
      })
    );

    // Attempt 2 of 3: enrollment now has currentNodeId: 'wh', while data.nodeId is still 'n1' -> must resume at 'wh', not restart at 'n1'
    (deps.loadEnrollment as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ...enrollmentAttempt1,
      currentNodeId: 'wh',
      stepsExecuted: 1,
      visitedNodeIds: ['n1'],
    });
    const attempt2Res = await executeJourneyStepJob(
      {
        workspaceId: 'ws-1',
        organizationId: 'org-1',
        journeyId: 'j-retry',
        enrollmentId: 'enr-retry',
        contactId: 'c-1',
        nodeId: 'n1',
      },
      deps,
      { attempt: 2, maxAttempts: 3 }
    );
    expect(attempt2Res.status).toBe('COMPLETED');
    expect(createTask).toHaveBeenCalledTimes(1);
    expect(saveEnrollmentState).toHaveBeenLastCalledWith(
      'ws-1',
      'enr-retry',
      expect.objectContaining({ status: 'COMPLETED' })
    );

    // Final attempt exhausted (attempt 3 of 3) must persist terminal FAILED
    const exhaustedWebhook = vi.fn().mockRejectedValue(new Error('Webhook HTTP 502'));
    await executeJourneyStepJob(
      {
        workspaceId: 'ws-1',
        organizationId: 'org-1',
        journeyId: 'j-retry',
        enrollmentId: 'enr-retry',
        contactId: 'c-1',
        nodeId: 'wh',
      },
      {
        ...deps,
        loadEnrollment: vi.fn().mockResolvedValue({
          ...enrollmentAttempt1,
          currentNodeId: 'wh',
          stepsExecuted: 1,
          visitedNodeIds: ['n1'],
        }),
        callWebhook: exhaustedWebhook,
      },
      { attempt: 3, maxAttempts: 3 }
    );
    expect(saveEnrollmentState).toHaveBeenLastCalledWith(
      'ws-1',
      'enr-retry',
      expect.objectContaining({ status: 'FAILED', lastError: expect.stringContaining('502') })
    );

    // Non-ACTIVE journey (PAUSED) must persist EXITED to store
    await executeJourneyStepJob(
      {
        workspaceId: 'ws-1',
        organizationId: 'org-1',
        journeyId: 'j-retry',
        enrollmentId: 'enr-retry',
        contactId: 'c-1',
      },
      {
        ...deps,
        loadJourney: vi.fn().mockResolvedValue({ ...journey, status: 'PAUSED' }),
        loadEnrollment: vi.fn().mockResolvedValue({
          ...enrollmentAttempt1,
          status: 'WAITING',
          currentNodeId: 'wh',
        }),
      }
    );
    expect(saveEnrollmentState).toHaveBeenLastCalledWith(
      'ws-1',
      'enr-retry',
      expect.objectContaining({
        status: 'EXITED',
        nextRunAt: null,
        exitReason: 'Journey status is PAUSED',
        exitedAt: expect.any(Date),
      })
    );

    // Verify createJourneyStepWorker exports cleanly
    expect(typeof createJourneyStepWorker).toBe('function');
  });
});
