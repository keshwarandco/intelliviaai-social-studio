'use client';

import React, { useEffect, useState } from 'react';
import { phase3Client } from '../../lib/api-client';
import type { PublicFunnelSubmitResponse, PublicFunnelView } from '../../lib/phase3-types';
import {
  isBrowserWebPushAvailable,
  subscribeBrowserWebPush,
} from '../../lib/web-push-browser';
import { TurnstileWidget } from './turnstile-widget';

export interface PublicFunnelClientProps {
  slug: string;
  turnstileSiteKey?: string;
  vapidPublicKey?: string;
}

export function PublicFunnelClient({
  slug,
  turnstileSiteKey,
  vapidPublicKey,
}: PublicFunnelClientProps) {
  const [funnel, setFunnel] = useState<PublicFunnelView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [firstName, setFirstName] = useState('');
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [gdprConsent, setGdprConsent] = useState(false);
  const [cookieChoice, setCookieChoice] = useState<'pending' | 'essential' | 'all'>('pending');
  const [submitting, setSubmitting] = useState(false);
  const [submitResult, setSubmitResult] = useState<PublicFunnelSubmitResponse | null>(null);
  const [pushStatus, setPushStatus] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void phase3Client
      .getPublicFunnel(slug, { signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted) {
          setFunnel(res.funnel);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : 'Funnel unavailable');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [slug]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!gdprConsent) {
      setError('Explicit GDPR consent is required before submitting.');
      return;
    }
    if (funnel?.turnstileEnabled && !turnstileToken) {
      setError('Please complete bot verification before submitting.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await phase3Client.submitPublicFunnel(slug, {
        email: email.trim(),
        ...(firstName.trim() ? { firstName: firstName.trim() } : {}),
        gdprConsent: true,
        ...(funnel?.turnstileEnabled && turnstileToken ? { turnstileToken } : {}),
      });
      setSubmitResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Submission failed');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleWebPushOptIn() {
    if (!submitResult?.webPushContactToken) return;
    setPushStatus(null);
    try {
      const sub = await subscribeBrowserWebPush(vapidPublicKey);
      await phase3Client.subscribeWebPush(
        {
          endpoint: sub.endpoint,
          keys: sub.keys,
          expirationTime: sub.expirationTime,
          funnelId: submitResult.funnelId,
          contactId: submitResult.contactId,
          consentGranted: true,
        },
        submitResult.webPushContactToken
      );
      setPushStatus('Browser push notifications enabled.');
    } catch (err) {
      setPushStatus(err instanceof Error ? err.message : 'Push subscription failed');
    }
  }

  if (loading) {
    return (
      <main className="mx-auto max-w-2xl px-4 py-12 text-sm text-slate-600">
        Loading funnel...
      </main>
    );
  }

  if (!funnel) {
    return (
      <main className="mx-auto max-w-2xl px-4 py-12">
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-900">
          {error || 'Published funnel not found.'}
        </div>
      </main>
    );
  }

  const heroBlock = funnel.blocks.find((b) => b.type === 'hero');
  const formBlock = funnel.blocks.find((b) => b.type === 'lead_form');
  const headline =
    typeof heroBlock?.props.headline === 'string' ? heroBlock.props.headline : funnel.name;
  const subheadline =
    typeof heroBlock?.props.subheadline === 'string' ? heroBlock.props.subheadline : null;
  const ctaLabel =
    typeof formBlock?.props.ctaLabel === 'string' ? formBlock.props.ctaLabel : 'Submit Request';
  const pushAvailability = isBrowserWebPushAvailable(vapidPublicKey);

  return (
    <main className="mx-auto min-h-screen max-w-2xl space-y-6 px-4 py-10">
      <section className="rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
        <h1 className="text-3xl font-bold tracking-tight text-slate-900">{headline}</h1>
        {subheadline ? <p className="mt-2 text-base text-slate-600">{subheadline}</p> : null}

        {error ? (
          <div className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-900">
            {error}
          </div>
        ) : null}

        {submitResult ? (
          <div className="mt-6 space-y-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950">
            <p className="font-semibold">Thank you! Your request has been received.</p>
            {submitResult.webPushContactToken ? (
              pushAvailability.available ? (
                <div>
                  <button
                    type="button"
                    onClick={() => void handleWebPushOptIn()}
                    className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
                  >
                    Enable Browser Push Alerts
                  </button>
                  {pushStatus ? <p className="mt-1 text-xs">{pushStatus}</p> : null}
                </div>
              ) : (
                <p className="text-xs text-slate-700">
                  {pushAvailability.reason}
                </p>
              )
            ) : null}
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            <div>
              <label htmlFor="funnel-email" className="block text-xs font-medium text-slate-700">
                Email Address
              </label>
              <input
                id="funnel-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              />
            </div>

            <div>
              <label htmlFor="funnel-first-name" className="block text-xs font-medium text-slate-700">
                First Name (optional)
              </label>
              <input
                id="funnel-first-name"
                type="text"
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              />
            </div>

            {funnel.turnstileEnabled ? (
              <TurnstileWidget siteKey={turnstileSiteKey} onTokenChange={setTurnstileToken} />
            ) : null}

            <label className="flex items-start gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={gdprConsent}
                onChange={(e) => setGdprConsent(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                I consent to processing my details for this inquiry and receiving requested updates.
              </span>
            </label>

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-lg bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
            >
              {submitting ? 'Submitting...' : ctaLabel}
            </button>
          </form>
        )}
      </section>

      {cookieChoice === 'pending' ? (
        <aside className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-900 p-4 text-xs text-slate-100">
          <div>
            <p className="font-semibold">GDPR & Cookie Consent</p>
            <p className="text-slate-300">
              Non-essential analytics cookies remain disabled unless you opt in.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setCookieChoice('essential')}
              className="rounded-md border border-slate-600 px-3 py-1.5 font-semibold text-slate-200 hover:bg-slate-800"
            >
              Essential Only
            </button>
            <button
              type="button"
              onClick={() => setCookieChoice('all')}
              className="rounded-md bg-sky-500 px-3 py-1.5 font-semibold text-slate-950 hover:bg-sky-400"
            >
              Accept Essential & Analytics
            </button>
          </div>
        </aside>
      ) : null}
    </main>
  );
}
