import { substituteTemplateVariables } from '@intellivia/shared';
import { LegacyBridgeError, type LegacyOpsContext } from './legacy.errors.js';
import { generateLegacyId } from './legacy.helpers.js';
import {
  LegacyBlogCreateSchema,
  LegacyBlogUpdateSchema,
  LegacyNotificationUpdateSchema,
  LegacyPortfolioCreateSchema,
  LegacyPortfolioUpdateSchema,
  LegacyTemplateCreateSchema,
  LegacyTemplatePreviewSchema,
  LegacyTemplateUpdateSchema,
  sanitizePlainObject,
} from './legacy.schemas.js';
import type { LegacyRecord } from './legacy.store.js';

export function createLegacyContentOps(ctx: LegacyOpsContext) {
  return {
    async listBlogs(includeDrafts: boolean): Promise<LegacyRecord[]> {
      const ws = await ctx.resolveFlagshipWorkspace();
      const items = await ctx.store.list(ws.workspaceId, 'blogs');
      return includeDrafts ? items : items.filter((b) => b.status === 'published');
    },

    async createBlog(rawBody: unknown): Promise<LegacyRecord> {
      const input = LegacyBlogCreateSchema.parse(sanitizePlainObject(rawBody));
      const ws = await ctx.resolveFlagshipWorkspace();
      const nowIso = ctx.now().toISOString();
      const id = input.id ?? generateLegacyId('B', ctx.now());
      return ctx.store.insert(
        ws.workspaceId,
        'blogs',
        { ...input, id, createdAt: nowIso, updatedAt: nowIso },
        ws.organizationId
      );
    },

    async updateBlog(id: string, rawBody: unknown): Promise<LegacyRecord> {
      const input = LegacyBlogUpdateSchema.parse(sanitizePlainObject(rawBody));
      const ws = await ctx.resolveFlagshipWorkspace();
      const updated = await ctx.store.updateById(ws.workspaceId, 'blogs', id, {
        ...input,
        updatedAt: ctx.now().toISOString(),
      });
      if (!updated) throw new LegacyBridgeError(404, 'Blog not found');
      return updated;
    },

    async deleteBlog(id: string): Promise<{ success: true; id: string }> {
      const ws = await ctx.resolveFlagshipWorkspace();
      const deleted = await ctx.store.deleteById(ws.workspaceId, 'blogs', id);
      if (!deleted) throw new LegacyBridgeError(404, 'Blog not found');
      return { success: true, id };
    },

    async listPortfolio(includeDrafts: boolean): Promise<LegacyRecord[]> {
      const ws = await ctx.resolveFlagshipWorkspace();
      const items = await ctx.store.list(ws.workspaceId, 'portfolio');
      return includeDrafts ? items : items.filter((p) => p.status === 'published');
    },

    async createPortfolio(rawBody: unknown): Promise<LegacyRecord> {
      const input = LegacyPortfolioCreateSchema.parse(sanitizePlainObject(rawBody));
      const ws = await ctx.resolveFlagshipWorkspace();
      const nowIso = ctx.now().toISOString();
      const id = input.id ?? generateLegacyId('P', ctx.now());
      return ctx.store.insert(
        ws.workspaceId,
        'portfolio',
        { ...input, id, createdAt: nowIso, updatedAt: nowIso },
        ws.organizationId
      );
    },

    async updatePortfolio(id: string, rawBody: unknown): Promise<LegacyRecord> {
      const input = LegacyPortfolioUpdateSchema.parse(sanitizePlainObject(rawBody));
      const ws = await ctx.resolveFlagshipWorkspace();
      const updated = await ctx.store.updateById(ws.workspaceId, 'portfolio', id, {
        ...input,
        updatedAt: ctx.now().toISOString(),
      });
      if (!updated) throw new LegacyBridgeError(404, 'Portfolio item not found');
      return updated;
    },

    async deletePortfolio(id: string): Promise<{ success: true; id: string }> {
      const ws = await ctx.resolveFlagshipWorkspace();
      const deleted = await ctx.store.deleteById(ws.workspaceId, 'portfolio', id);
      if (!deleted) throw new LegacyBridgeError(404, 'Portfolio item not found');
      return { success: true, id };
    },

    async listTemplates(): Promise<LegacyRecord[]> {
      const ws = await ctx.resolveFlagshipWorkspace();
      return ctx.store.list(ws.workspaceId, 'templates');
    },

    async getTemplate(id: string): Promise<LegacyRecord> {
      const ws = await ctx.resolveFlagshipWorkspace();
      const tmpl = await ctx.store.findById(ws.workspaceId, 'templates', id);
      if (!tmpl) throw new LegacyBridgeError(404, 'Template not found');
      return tmpl;
    },

    async createTemplate(rawBody: unknown): Promise<LegacyRecord> {
      const input = LegacyTemplateCreateSchema.parse(sanitizePlainObject(rawBody));
      const ws = await ctx.resolveFlagshipWorkspace();
      const nowIso = ctx.now().toISOString();
      const id = input.id ?? generateLegacyId('tmpl', ctx.now());
      return ctx.store.insert(
        ws.workspaceId,
        'templates',
        { ...input, id, createdAt: nowIso, updatedAt: nowIso },
        ws.organizationId
      );
    },

    async updateTemplate(id: string, rawBody: unknown): Promise<LegacyRecord> {
      const input = LegacyTemplateUpdateSchema.parse(sanitizePlainObject(rawBody));
      const ws = await ctx.resolveFlagshipWorkspace();
      const updated = await ctx.store.updateById(ws.workspaceId, 'templates', id, {
        ...input,
        updatedAt: ctx.now().toISOString(),
      });
      if (!updated) throw new LegacyBridgeError(404, 'Template not found');
      return updated;
    },

    async deleteTemplate(id: string): Promise<{ success: true; id: string }> {
      const ws = await ctx.resolveFlagshipWorkspace();
      const tmpl = await ctx.store.findById(ws.workspaceId, 'templates', id);
      if (!tmpl) throw new LegacyBridgeError(404, 'Template not found');
      if (tmpl.isDefault === true) {
        throw new LegacyBridgeError(403, 'Cannot delete default template');
      }
      await ctx.store.deleteById(ws.workspaceId, 'templates', id);
      return { success: true, id };
    },

    async previewTemplate(
      id: string,
      rawBody: unknown
    ): Promise<{ templateId: string; subject: string; body: string }> {
      const input = LegacyTemplatePreviewSchema.parse(sanitizePlainObject(rawBody ?? {}));
      const ws = await ctx.resolveFlagshipWorkspace();
      const tmpl = await ctx.store.findById(ws.workspaceId, 'templates', id);
      if (!tmpl) throw new LegacyBridgeError(404, 'Template not found');

      const recordId = input.leadId ?? input.clientId;
      const lead = recordId ? await ctx.store.findById(ws.workspaceId, 'leads', recordId) : null;

      const context = {
        firstName: input.firstName,
        fullName: input.fullName ?? (typeof lead?.contact === 'string' ? lead.contact : undefined),
        email: input.email ?? (typeof lead?.email === 'string' ? lead.email : undefined),
        brandName:
          input.brandName ??
          (typeof lead?.company === 'string'
            ? lead.company
            : typeof lead?.brandName === 'string'
              ? lead.brandName
              : undefined),
        market: input.market ?? (typeof lead?.market === 'string' ? lead.market : undefined),
        serviceInterest:
          input.serviceInterest ??
          (typeof lead?.systemInterest === 'string' ? lead.systemInterest : undefined),
        budgetRange:
          input.budgetRange ?? (typeof lead?.budget === 'string' ? lead.budget : undefined),
        leadId: recordId,
        intakeToken: input.intakeToken,
        onboardingToken: input.onboardingToken,
        intakeFormLink: input.intakeFormLink,
        onboardingFormLink: input.onboardingFormLink,
        sessionDate: input.session?.date,
        sessionTime: input.session?.time,
        sessionDuration: input.session?.duration,
        sessionLink: input.session?.link,
        senderName: input.senderName,
        senderEmail: input.senderEmail,
      };

      return {
        templateId: tmpl.id,
        subject: substituteTemplateVariables(String(tmpl.subject ?? ''), context),
        body: substituteTemplateVariables(String(tmpl.body ?? ''), context),
      };
    },

    async listNotifications(): Promise<LegacyRecord[]> {
      const ws = await ctx.resolveFlagshipWorkspace();
      const items = await ctx.store.list(ws.workspaceId, 'notifications');
      return [...items].sort((a, b) => {
        const aTime = Date.parse(String(a.createdAt ?? '')) || 0;
        const bTime = Date.parse(String(b.createdAt ?? '')) || 0;
        return bTime - aTime;
      });
    },

    async updateNotification(id: string, rawBody: unknown): Promise<LegacyRecord> {
      const input = LegacyNotificationUpdateSchema.parse(sanitizePlainObject(rawBody ?? {}));
      const ws = await ctx.resolveFlagshipWorkspace();
      const nowIso = ctx.now().toISOString();
      const updated = await ctx.store.updateById(ws.workspaceId, 'notifications', id, {
        read: input.read,
        readAt: input.read ? nowIso : null,
        updatedAt: nowIso,
      });
      if (!updated) throw new LegacyBridgeError(404, 'Notification not found');
      return updated;
    },

    async getSystemHealth() {
      const ws = await ctx.resolveFlagshipWorkspace();
      const current = ctx.now();
      const startOfToday = new Date(
        Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), current.getUTCDate())
      ).toISOString();

      const [counts, bullStats] = await Promise.all([
        ctx.store.getSystemHealthCounts(ws.workspaceId, startOfToday),
        ctx.bullMqStatsProvider ? ctx.bullMqStatsProvider() : Promise.resolve(null),
      ]);

      const queueDepth = counts.queue_depth + (bullStats?.waiting ?? 0) + (bullStats?.active ?? 0);
      const deadLetterCount = counts.dead_letter_count + (bullStats?.failed ?? 0);

      const hasDegradedIntegration = counts.integration_checks.some(
        (check) => check.status === 'down' || check.status === 'degraded'
      );
      const hasOpenBreaker = counts.circuit_breakers.some((cb) => cb.state === 'open');

      return {
        status: (deadLetterCount > 0 || hasDegradedIntegration || hasOpenBreaker
          ? 'degraded'
          : 'healthy') as 'healthy' | 'degraded',
        queue_depth: queueDepth,
        dead_letter_count: deadLetterCount,
        failed_webhooks_count: counts.failed_webhooks_count,
        events_today: counts.events_today,
        integration_checks: counts.integration_checks,
        circuit_breakers: counts.circuit_breakers,
        notifications_unread: counts.notifications_unread,
        server_uptime_seconds: Math.floor(process.uptime()),
      };
    },

    async retryAllDlq(): Promise<{ success: true; retriedJobs: number }> {
      const ws = await ctx.resolveFlagshipWorkspace();
      const retriedJobs = await ctx.store.retryDeadLetterJobs(
        ws.workspaceId,
        ctx.now().toISOString()
      );
      return { success: true, retriedJobs };
    },

    async listEvents(): Promise<LegacyRecord[]> {
      const ws = await ctx.resolveFlagshipWorkspace();
      return ctx.store.listRecentEvents(ws.workspaceId, 100);
    },
  };
}
