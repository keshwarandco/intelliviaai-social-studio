export interface AuthenticatedSseOptions {
  url: string;
  headers: Record<string, string>;
  signal: AbortSignal;
  onEvent: (eventName: string, data: string) => void;
  onError?: (err: unknown) => void;
  refreshSession?: () => Promise<string | null>;
}

function dispatchSseBlock(
  block: string,
  onEvent: (eventName: string, data: string) => void
): void {
  const lines = block.split(/\r?\n/);
  let eventName = 'message';
  const dataLines: string[] = [];

  for (const line of lines) {
    if (!line || line.startsWith(':')) continue;
    if (line.startsWith('event:')) {
      eventName = line.slice(6).trim() || 'message';
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    }
  }

  if (dataLines.length > 0) {
    onEvent(eventName, dataLines.join('\n'));
  }
}

/**
 * Streams authenticated Server-Sent Events via fetch() + ReadableStream with
 * transparent 401 token refresh and workspace-switch abort isolation.
 */
export function openAuthenticatedSseStream(options: AuthenticatedSseOptions): void {
  void (async () => {
    try {
      const requestHeaders = new Headers({
        Accept: 'text/event-stream',
        ...options.headers,
      });

      let response = await fetch(options.url, {
        method: 'GET',
        headers: requestHeaders,
        credentials: 'include',
        signal: options.signal,
      });

      if (response.status === 401 && options.refreshSession && !options.signal.aborted) {
        const refreshed = await options.refreshSession();
        if (refreshed && !options.signal.aborted) {
          requestHeaders.set('Authorization', `Bearer ${refreshed}`);
          response = await fetch(options.url, {
            method: 'GET',
            headers: requestHeaders,
            credentials: 'include',
            signal: options.signal,
          });
        }
      }

      if (!response.ok || !response.body) {
        if (!options.signal.aborted) {
          options.onError?.(new Error(`SSE stream failed (${response.status})`));
        }
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (!options.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split(/\r?\n\r?\n/);
        buffer = blocks.pop() ?? '';
        for (const block of blocks) {
          if (!options.signal.aborted) {
            dispatchSseBlock(block, options.onEvent);
          }
        }
      }
    } catch (err) {
      if (!options.signal.aborted) {
        options.onError?.(err);
      }
    }
  })();
}
