import {
  LegacyChatEventSchema,
  LegacyChatProxySchema,
  LegacyChatbotLeadSchema,
  LegacyLeadCreateSchema,
  LegacySubmissionSchema,
  computeLegacyLeadScore,
} from '@intellivia/shared';
import {
  LegacyBridgeError,
  recordLegacyEventAndOutbox,
  type LegacyOpsContext,
} from './legacy.errors.js';
import {
  buildLeadUpdateFromSubmission,
  generateFormToken,
  generateLegacyId,
} from './legacy.helpers.js';
import {
  LegacyFormCreateSchema,
  LegacyFormUpdateSchema,
  LegacyLeadPutSchema,
  checkHoneypotAndStrip,
  sanitizePlainObject,
} from './legacy.schemas.js';
import type { LegacyRecord } from './legacy.store.js';

const MAX_CHAT_TOTAL_CHARS = 24_000;

export function createLegacyIntakeOps(ctx: LegacyOpsContext) {
  return {
    async listLeads(): Promise<LegacyRecord[]> {
      const ws = await ctx.resolveFlagshipWorkspace();
      const leads = await ctx.store.list(ws.workspaceId, 'leads');
      const current = ctx.now();
      return leads.map((lead) => ({
        ...lead,
        leadScore: computeLegacyLeadScore(lead as Parameters<typeof computeLegacyLeadScore>[0], current),
      }));
    },

    async createLead(rawBody: unknown): Promise<LegacyRecord> {
      const trapCheck = checkHoneypotAndStrip(rawBody);
      if (trapCheck.tripped) {
        throw new LegacyBridgeError(400, 'Invalid submission');
      }
      const parsed = LegacyLeadCreateSchema.parse(trapCheck.sanitizedBody);
      const ws = await ctx.resolveFlagshipWorkspace();
      const current = ctx.now();
      const nowIso = current.toISOString();
      const id = generateLegacyId('L', current);
      const leadScore = computeLegacyLeadScore(parsed, current);

      const lead = await ctx.store.insert(
        ws.workspaceId,
        'leads',
        { ...parsed, id, status: 'lead', leadScore, createdAt: nowIso, updatedAt: nowIso },
        ws.organizationId
      );

      await ctx.store.insert(
        ws.workspaceId,
        'notifications',
        {
          id: generateLegacyId('N', current),
          title: 'New Lead Arrived',
          message: `${parsed.contact ?? parsed.company ?? 'New lead'} (${parsed.source ?? 'website'})`,
          type: 'lead',
          read: false,
          leadId: id,
          createdAt: nowIso,
        },
        ws.organizationId
      );

      await recordLegacyEventAndOutbox(ctx, {
        ws,
        eventType: 'lead.created',
        aggregateType: 'lead',
        aggregateId: id,
        idempotencyKey: `lead.created:${id}`,
        payload: {
          leadId: id,
          contact: parsed.contact,
          company: parsed.company,
          email: parsed.email,
          budget: parsed.budget,
          source: parsed.source,
          leadScore,
        },
      });

      return lead;
    },

    async createChatbotLead(rawBody: unknown): Promise<LegacyRecord> {
      const trapCheck = checkHoneypotAndStrip(rawBody);
      if (trapCheck.tripped) {
        throw new LegacyBridgeError(400, 'Invalid submission');
      }
      const parsed = LegacyChatbotLeadSchema.parse(trapCheck.sanitizedBody);
      const ws = await ctx.resolveFlagshipWorkspace();
      const current = ctx.now();
      const nowIso = current.toISOString();
      const id = generateLegacyId('L', current);
      const leadScore = computeLegacyLeadScore(parsed, current);

      const customFields: Record<string, unknown> = {
        ...parsed.customFields,
        ...(parsed.stage !== undefined ? { stage: parsed.stage } : {}),
        ...(parsed.challenge !== undefined ? { challenge: parsed.challenge } : {}),
        transcript: parsed.transcript,
      };

      const lead = await ctx.store.insert(
        ws.workspaceId,
        'leads',
        {
          id,
          contact: parsed.contact,
          company: parsed.company,
          brandName: parsed.brandName,
          email: parsed.email,
          phone: parsed.phone,
          market: parsed.market,
          budget: parsed.budget,
          source: parsed.source || 'website-chatbot',
          responseStatus: parsed.responseStatus,
          submittedAt: parsed.submittedAt,
          status: 'lead',
          leadScore,
          customFields,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        ws.organizationId
      );

      await ctx.store.insert(
        ws.workspaceId,
        'notifications',
        {
          id: generateLegacyId('N', current),
          title: 'New Lead Arrived',
          message: `${parsed.contact ?? parsed.company ?? 'Chatbot visitor'} (website-chatbot)`,
          type: 'lead',
          read: false,
          leadId: id,
          createdAt: nowIso,
        },
        ws.organizationId
      );

      await recordLegacyEventAndOutbox(ctx, {
        ws,
        eventType: 'lead.created',
        aggregateType: 'lead',
        aggregateId: id,
        idempotencyKey: `lead.created:${id}`,
        payload: {
          leadId: id,
          contact: parsed.contact,
          company: parsed.company,
          source: lead.source,
          leadScore,
        },
      });

      return lead;
    },

    async updateLead(id: string, rawBody: unknown): Promise<LegacyRecord> {
      const input = LegacyLeadPutSchema.parse(sanitizePlainObject(rawBody));
      const ws = await ctx.resolveFlagshipWorkspace();
      const existing = await ctx.store.findById(ws.workspaceId, 'leads', id);
      if (!existing) throw new LegacyBridgeError(404, 'Lead not found');

      const current = ctx.now();
      const nowIso = current.toISOString();
      const merged = { ...existing, ...input };
      const leadScore = computeLegacyLeadScore(
        merged as Parameters<typeof computeLegacyLeadScore>[0],
        current
      );

      const patch: Record<string, unknown> = { ...input, leadScore, updatedAt: nowIso };
      if (input.responseStatus && input.responseStatus !== existing.responseStatus) {
        patch.respondedAt = nowIso;
      }
      if (input.status === 'client' && existing.status !== 'client') {
        patch.convertedAt = nowIso;
      }

      const updated = await ctx.store.updateById(ws.workspaceId, 'leads', id, patch);
      if (!updated) throw new LegacyBridgeError(404, 'Lead not found');

      if (input.responseStatus && input.responseStatus !== existing.responseStatus) {
        await recordLegacyEventAndOutbox(ctx, {
          ws,
          eventType: 'lead.response.sent',
          aggregateType: 'lead',
          aggregateId: id,
          payload: {
            leadId: id,
            previousStatus: existing.responseStatus,
            responseStatus: input.responseStatus,
          },
        });
      }

      if (input.status === 'client' && existing.status !== 'client') {
        await recordLegacyEventAndOutbox(ctx, {
          ws,
          eventType: 'lead.converted',
          aggregateType: 'lead',
          aggregateId: id,
          idempotencyKey: `lead.converted:${id}`,
          payload: { leadId: id, company: updated.company, value: updated.value },
        });
      }

      return { ...updated, leadScore };
    },

    async deleteLead(id: string): Promise<{ success: true; id: string }> {
      const ws = await ctx.resolveFlagshipWorkspace();
      const deleted = await ctx.store.deleteById(ws.workspaceId, 'leads', id);
      if (!deleted) throw new LegacyBridgeError(404, 'Lead not found');
      return { success: true, id };
    },

    async recordChatEvent(rawBody: unknown): Promise<{ success: true; event: LegacyRecord }> {
      const parsed = LegacyChatEventSchema.parse(sanitizePlainObject(rawBody));
      const ws = await ctx.resolveFlagshipWorkspace();
      const current = ctx.now();
      const event = await ctx.store.insert(
        ws.workspaceId,
        'events',
        {
          id: generateLegacyId('EVT', current),
          type: 'chatbot.analytics',
          entityType: 'chatbot',
          entityId: parsed.sessionId ?? 'anonymous',
          payload: parsed,
          timestamp: parsed.timestamp ?? current.toISOString(),
          createdAt: current.toISOString(),
        },
        ws.organizationId
      );
      return { success: true, event };
    },

    async proxyChat(rawBody: unknown): Promise<{ reply: string; model?: string }> {
      if (!ctx.chatResponder) {
        throw new LegacyBridgeError(503, 'Chat service is not configured');
      }

      const bodyObj =
        typeof rawBody === 'object' && rawBody !== null && !Array.isArray(rawBody)
          ? (rawBody as Record<string, unknown>)
          : {};
      const rawMessages = Array.isArray(bodyObj.messages) ? bodyObj.messages : [];
      const safeMessages = rawMessages.filter(
        (msg) =>
          typeof msg === 'object' &&
          msg !== null &&
          ((msg as { role?: unknown }).role === 'user' ||
            (msg as { role?: unknown }).role === 'assistant')
      );

      const parsed = LegacyChatProxySchema.parse({
        messages: safeMessages,
        sessionId: bodyObj.sessionId,
      });

      const totalChars = parsed.messages.reduce((sum, m) => sum + m.content.length, 0);
      if (totalChars > MAX_CHAT_TOTAL_CHARS) {
        throw new LegacyBridgeError(400, 'Conversation payload exceeds maximum character limit');
      }

      const ws = await ctx.resolveFlagshipWorkspace();
      const result = await ctx.chatResponder({
        messages: parsed.messages,
        sessionId: parsed.sessionId,
        workspaceId: ws.workspaceId,
      });
      return { reply: result.reply, ...(result.model ? { model: result.model } : {}) };
    },

    async listForms(): Promise<LegacyRecord[]> {
      const ws = await ctx.resolveFlagshipWorkspace();
      return ctx.store.list(ws.workspaceId, 'forms');
    },

    async getForm(tokenOrId: string, isAuthenticated: boolean): Promise<LegacyRecord> {
      const ws = await ctx.resolveFlagshipWorkspace();
      const form = await ctx.store.findFormByTokenOrId(ws.workspaceId, tokenOrId, {
        onlyActiveByToken: !isAuthenticated,
      });
      if (!form) throw new LegacyBridgeError(404, 'Form not found');
      if (!isAuthenticated) return form;
      const submissionCount = await ctx.store.countSubmissionsByFormId(ws.workspaceId, form.id);
      return { ...form, submissionCount };
    },

    async createForm(rawBody: unknown): Promise<LegacyRecord> {
      const input = LegacyFormCreateSchema.parse(sanitizePlainObject(rawBody));
      const ws = await ctx.resolveFlagshipWorkspace();
      const current = ctx.now();
      const nowIso = current.toISOString();
      const id = input.id ?? generateLegacyId('F', current);
      const token = generateFormToken();
      return ctx.store.insert(
        ws.workspaceId,
        'forms',
        { ...input, id, token, createdAt: nowIso, updatedAt: nowIso },
        ws.organizationId
      );
    },

    async updateForm(id: string, rawBody: unknown): Promise<LegacyRecord> {
      const input = LegacyFormUpdateSchema.parse(sanitizePlainObject(rawBody));
      const ws = await ctx.resolveFlagshipWorkspace();
      const updated = await ctx.store.updateById(ws.workspaceId, 'forms', id, {
        ...input,
        updatedAt: ctx.now().toISOString(),
      });
      if (!updated) throw new LegacyBridgeError(404, 'Form not found');
      return updated;
    },

    async createSubmission(rawBody: unknown): Promise<{
      success: true;
      submission: LegacyRecord;
      lead?: LegacyRecord;
    }> {
      const trapCheck = checkHoneypotAndStrip(rawBody);
      if (trapCheck.tripped) {
        throw new LegacyBridgeError(400, 'Invalid submission');
      }
      const parsed = LegacySubmissionSchema.parse(sanitizePlainObject(trapCheck.sanitizedBody));
      const ws = await ctx.resolveFlagshipWorkspace();

      const form = await ctx.store.findFormByTokenOrId(ws.workspaceId, parsed.formId, {
        onlyActiveByToken: false,
      });
      if (!form || form.status !== 'active') {
        throw new LegacyBridgeError(404, 'Active form not found');
      }

      const formToken =
        typeof form.token === 'string' && form.token.length > 0 ? form.token : undefined;
      const tokenMatched = Boolean(
        formToken &&
          (parsed.token !== undefined
            ? parsed.token === formToken
            : parsed.formId === formToken)
      );
      if (formToken && !tokenMatched) {
        throw new LegacyBridgeError(403, 'Invalid or missing form token');
      }

      const formLeadId =
        typeof form.leadId === 'string' && form.leadId.trim().length > 0
          ? form.leadId.trim()
          : undefined;
      if (formLeadId && parsed.leadId !== undefined && parsed.leadId !== formLeadId) {
        throw new LegacyBridgeError(403, 'Form does not match target lead');
      }
      if (!formLeadId && parsed.leadId !== undefined && !tokenMatched) {
        throw new LegacyBridgeError(403, 'Form token is required to target a lead');
      }

      const current = ctx.now();
      const nowIso = current.toISOString();
      const targetLeadId = formLeadId ?? (tokenMatched ? parsed.leadId : undefined);

      const submission = await ctx.store.insert(
        ws.workspaceId,
        'submissions',
        {
          id: generateLegacyId('SUB', current),
          formId: form.id,
          token: parsed.token ?? form.token,
          leadId: targetLeadId,
          answers: parsed.answers,
          submittedAt: parsed.submittedAt ?? nowIso,
          createdAt: nowIso,
        },
        ws.organizationId
      );

      let updatedLead: LegacyRecord | undefined;
      if (targetLeadId) {
        const existingLead = await ctx.store.findById(ws.workspaceId, 'leads', targetLeadId);
        if (existingLead) {
          const settings = form.settings as
            | { linkedRecord?: { mapping?: Record<string, string> } }
            | undefined;
          const patch = buildLeadUpdateFromSubmission({
            existingLead,
            answers: parsed.answers,
            mapping: settings?.linkedRecord?.mapping,
          });
          const merged = { ...existingLead, ...patch };
          patch.leadScore = computeLegacyLeadScore(
            merged as Parameters<typeof computeLegacyLeadScore>[0],
            current
          );
          patch.updatedAt = nowIso;

          const saved = await ctx.store.updateById(ws.workspaceId, 'leads', targetLeadId, patch);
          if (saved) updatedLead = saved;
        }

        await ctx.store.cancelPendingNudgeJobs(ws.workspaceId, targetLeadId, nowIso);
      }

      await recordLegacyEventAndOutbox(ctx, {
        ws,
        eventType: 'lead.form.completed',
        aggregateType: targetLeadId ? 'lead' : 'submission',
        aggregateId: targetLeadId ?? submission.id,
        idempotencyKey: `lead.form.completed:${submission.id}`,
        payload: { submissionId: submission.id, formId: form.id, leadId: targetLeadId },
      });

      return { success: true, submission, ...(updatedLead ? { lead: updatedLead } : {}) };
    },
  };
}
