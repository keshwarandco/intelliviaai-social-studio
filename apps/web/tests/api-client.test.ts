// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IntelliviaApiClient } from '../src/lib/api-client';

afterEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe('IntelliviaApiClient & ApiHttpTransport', () => {
  it('forwards X-Workspace-Id header unless skipWorkspaceHeader is set', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    const client = new IntelliviaApiClient('https://api.example.test');
    client.setSession('tok-1', 'ws-abc');

    await client.request('/api/v1/brand-kit');
    await client.request('/api/v1/workspaces', { skipWorkspaceHeader: true });

    const firstHeaders = fetchSpy.mock.calls[0][1]?.headers as Headers;
    const secondHeaders = fetchSpy.mock.calls[1][1]?.headers as Headers;

    expect(firstHeaders.get('Authorization')).toBe('Bearer tok-1');
    expect(firstHeaders.get('X-Workspace-Id')).toBe('ws-abc');
    expect(secondHeaders.get('X-Workspace-Id')).toBeNull();
  });

  it('deduplicates concurrent 401 token refresh calls (single-flight)', async () => {
    let refreshCount = 0;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const headers = init?.headers as Headers | undefined;
      if (url.endsWith('/api/v1/auth/refresh')) {
        refreshCount += 1;
        await new Promise((r) => setTimeout(r, 15));
        return new Response(JSON.stringify({ accessToken: 'tok-refreshed' }), { status: 200 });
      }
      if (headers?.get('Authorization') === 'Bearer tok-refreshed') {
        return new Response(JSON.stringify({ ok: true, url }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
    });

    const client = new IntelliviaApiClient('https://api.example.test');
    client.setSession('tok-expired', 'ws-1');

    const [a, b] = await Promise.all([
      client.request<{ ok: boolean }>('/api/v1/subjects'),
      client.request<{ ok: boolean }>('/api/v1/social/posts'),
    ]);

    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    expect(refreshCount).toBe(1);
    expect(client.getAccessToken()).toBe('tok-refreshed');
    expect(fetchSpy).toHaveBeenCalled();
  });

  it('sets active workspace from res.workspace.workspaceId or falls back to res.user.defaultWorkspaceId on login', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            accessToken: 'tok-a',
            user: { id: 'u1', email: 'a@b.com', name: 'A', defaultWorkspaceId: 'ws-default', status: 'active' },
            workspace: { workspaceId: 'ws-explicit' },
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            accessToken: 'tok-b',
            user: { id: 'u1', email: 'a@b.com', name: 'A', defaultWorkspaceId: 'ws-default', status: 'active' },
          }),
          { status: 200 }
        )
      );

    const client = new IntelliviaApiClient('https://api.example.test');
    await client.login({ email: 'a@b.com', password: 'password123' });
    expect(client.getActiveWorkspaceId()).toBe('ws-explicit');

    await client.login({ email: 'a@b.com', password: 'password123' });
    expect(client.getActiveWorkspaceId()).toBe('ws-default');
  });

  it('deleteSubject returns { ok: true, id } matching SubjectService contract', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true, id: 'subj-99' }), { status: 200 })
    );

    const client = new IntelliviaApiClient('https://api.example.test');
    client.setSession('tok-1', 'ws-1');
    const deleted = await client.deleteSubject('subj-99');
    expect(deleted).toEqual({ ok: true, id: 'subj-99' });
  });
});
