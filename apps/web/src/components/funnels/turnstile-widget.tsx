'use client';

import React, { useEffect, useRef } from 'react';

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      callback: (token: string) => void;
      'expired-callback'?: () => void;
      'error-callback'?: () => void;
    }
  ) => string;
  remove?: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

export interface TurnstileWidgetProps {
  siteKey?: string;
  onTokenChange: (token: string | null) => void;
}

export function resolveTurnstileSiteKey(override?: string): string {
  return (override ?? process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? '').trim();
}

export function TurnstileWidget({ siteKey, onTokenChange }: TurnstileWidgetProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const resolvedKey = resolveTurnstileSiteKey(siteKey);

  useEffect(() => {
    if (!resolvedKey || !containerRef.current) {
      onTokenChange(null);
      return;
    }

    let cancelled = false;
    let widgetId: string | null = null;
    const container = containerRef.current;

    const mountWidget = () => {
      if (cancelled || !window.turnstile || !container) return;
      widgetId = window.turnstile.render(container, {
        sitekey: resolvedKey,
        callback: (token: string) => onTokenChange(token),
        'expired-callback': () => onTokenChange(null),
        'error-callback': () => onTokenChange(null),
      });
    };

    if (window.turnstile) {
      mountWidget();
    } else {
      const existingScript = document.querySelector<HTMLScriptElement>(
        'script[src^="https://challenges.cloudflare.com/turnstile/v0/api.js"]'
      );
      if (existingScript) {
        existingScript.addEventListener('load', mountWidget, { once: true });
      } else {
        const script = document.createElement('script');
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        script.async = true;
        script.defer = true;
        script.addEventListener('load', mountWidget, { once: true });
        document.head.appendChild(script);
      }
    }

    return () => {
      cancelled = true;
      if (widgetId && window.turnstile?.remove) {
        window.turnstile.remove(widgetId);
      }
    };
  }, [resolvedKey, onTokenChange]);

  if (!resolvedKey) {
    return (
      <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
        Bot verification (Cloudflare Turnstile) is enabled on this funnel, but{' '}
        <code>NEXT_PUBLIC_TURNSTILE_SITE_KEY</code> is not configured.
      </div>
    );
  }

  return (
    <div className="space-y-1">
      <p className="text-xs font-medium text-slate-700">Bot Verification (Cloudflare Turnstile)</p>
      <div
        ref={containerRef}
        data-testid="turnstile-widget-container"
        className="min-h-12 rounded-lg border border-slate-200 bg-slate-50 p-2"
      />
    </div>
  );
}
