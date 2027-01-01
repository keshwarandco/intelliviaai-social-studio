import { randomUUID } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';

export interface SseSubscriber {
  id: string;
  workspaceId: string;
  write: (chunk: string) => boolean;
  close: () => void;
}

export interface InboxSseHubOptions {
  heartbeatMs?: number;
  maxSubscribersPerWorkspace?: number;
  maxTotalSubscribers?: number;
}

const DEFAULT_HEARTBEAT_MS = 25_000;
const DEFAULT_MAX_PER_WORKSPACE = 50;
const DEFAULT_MAX_TOTAL = 500;

/**
 * Bounded, tenant-isolated in-memory SSE hub for real-time Unified Inbox updates.
 */
export class InboxSseHub {
  private readonly channels = new Map<string, Set<SseSubscriber>>();
  private readonly heartbeatMs: number;
  private readonly maxPerWorkspace: number;
  private readonly maxTotal: number;
  private totalCount = 0;

  constructor(options: InboxSseHubOptions = {}) {
    this.heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
    this.maxPerWorkspace = options.maxSubscribersPerWorkspace ?? DEFAULT_MAX_PER_WORKSPACE;
    this.maxTotal = options.maxTotalSubscribers ?? DEFAULT_MAX_TOTAL;
  }

  subscriberCount(workspaceId?: string): number {
    if (workspaceId) {
      return this.channels.get(workspaceId)?.size ?? 0;
    }
    return this.totalCount;
  }

  canAccept(workspaceId: string): boolean {
    if (this.totalCount >= this.maxTotal) return false;
    const existing = this.channels.get(workspaceId)?.size ?? 0;
    return existing < this.maxPerWorkspace;
  }

  subscribeHttp(
    workspaceId: string,
    request: FastifyRequest,
    reply: FastifyReply
  ): { accepted: boolean } {
    if (!this.canAccept(workspaceId)) {
      return { accepted: false };
    }

    const preservedHeaders: Record<string, string | number | string[]> = {};
    for (const [key, value] of Object.entries(reply.getHeaders())) {
      if (value !== undefined) {
        preservedHeaders[key] = value;
      }
    }

    reply.hijack();
    reply.raw.writeHead(200, {
      ...preservedHeaders,
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });

    const subId = randomUUID();
    let closed = false;
    let heartbeat: NodeJS.Timeout | undefined;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (heartbeat) {
        clearInterval(heartbeat);
        heartbeat = undefined;
      }
      this.removeSubscriber(workspaceId, subscriber);
      if (!reply.raw.destroyed && !reply.raw.writableEnded) {
        reply.raw.end();
      }
    };

    const subscriber: SseSubscriber = {
      id: subId,
      workspaceId,
      write: (chunk: string) => {
        if (closed || reply.raw.destroyed || reply.raw.writableEnded) {
          cleanup();
          return false;
        }
        try {
          reply.raw.write(chunk);
          return true;
        } catch {
          cleanup();
          return false;
        }
      },
      close: cleanup,
    };

    this.addSubscriber(workspaceId, subscriber);

    subscriber.write(`retry: 5000\nevent: connected\ndata: ${JSON.stringify({ workspaceId })}\n\n`);

    heartbeat = setInterval(() => {
      subscriber.write(': heartbeat\n\n');
    }, this.heartbeatMs);
    heartbeat.unref?.();

    request.raw.once('close', cleanup);
    reply.raw.once('close', cleanup);
    reply.raw.once('error', cleanup);

    return { accepted: true };
  }

  publish(workspaceId: string, event: string, data: Record<string, unknown>): number {
    const subs = this.channels.get(workspaceId);
    if (!subs || subs.size === 0) return 0;

    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    let delivered = 0;
    for (const sub of Array.from(subs)) {
      if (sub.write(payload)) {
        delivered += 1;
      }
    }
    return delivered;
  }

  closeAll(): void {
    for (const subs of Array.from(this.channels.values())) {
      for (const sub of Array.from(subs)) {
        sub.close();
      }
    }
    this.channels.clear();
    this.totalCount = 0;
  }

  private addSubscriber(workspaceId: string, subscriber: SseSubscriber): void {
    let set = this.channels.get(workspaceId);
    if (!set) {
      set = new Set();
      this.channels.set(workspaceId, set);
    }
    set.add(subscriber);
    this.totalCount += 1;
  }

  private removeSubscriber(workspaceId: string, subscriber: SseSubscriber): void {
    const set = this.channels.get(workspaceId);
    if (!set) return;
    if (set.delete(subscriber)) {
      this.totalCount = Math.max(0, this.totalCount - 1);
    }
    if (set.size === 0) {
      this.channels.delete(workspaceId);
    }
  }
}
