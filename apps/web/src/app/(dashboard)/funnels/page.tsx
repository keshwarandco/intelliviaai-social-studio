'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  roleHasPermission,
  type CustomDomainCreateInput,
} from '@intellivia/shared';
import { phase3Client } from '../../../lib/api-client';
import type {
  CustomDomainRecord,
  FunnelRecord,
  ShortLinkRecord,
} from '../../../lib/phase3-types';
import { useWorkspace } from '../../../lib/workspace-context';
import { RoleGate } from '../../../components/guard/role-gate';
import { DomainsPanel } from '../../../components/funnels/domains-panel';

export default function FunnelsPage() {
  const { activeWorkspace, authenticated } = useWorkspace();
  const [funnels, setFunnels] = useState<FunnelRecord[]>([]);
  const [shortLinks, setShortLinks] = useState<ShortLinkRecord[]>([]);
  const [domains, setDomains] = useState<CustomDomainRecord[]>([]);
  const [funnelName, setFunnelName] = useState('');
  const [funnelSlug, setFunnelSlug] = useState('');
  const [linkDest, setLinkDest] = useState('');
  const [linkSource, setLinkSource] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const activeReqRef = useRef(0);

  const canRead = roleHasPermission(activeWorkspace.role, 'funnels:read');
  const canManage = roleHasPermission(activeWorkspace.role, 'funnels:manage');

  useEffect(() => {
    const requestId = ++activeReqRef.current;
    const controller = new AbortController();
    setFunnels([]);
    setShortLinks([]);
    setDomains([]);
    setFeedback(null);
    setError(null);

    if (!authenticated || !canRead) {
      return () => controller.abort();
    }

    void Promise.all([
      phase3Client.listFunnels({ signal: controller.signal }),
      phase3Client.listShortLinks({ signal: controller.signal }),
      phase3Client.listDomains({ signal: controller.signal }),
    ])
      .then(([funRes, linkRes, domRes]) => {
        if (controller.signal.aborted || requestId !== activeReqRef.current) return;
        setFunnels(funRes.funnels);
        setShortLinks(linkRes.shortLinks);
        setDomains(domRes.domains);
      })
      .catch((err) => {
        if (controller.signal.aborted || requestId !== activeReqRef.current) return;
        setError(err instanceof Error ? err.message : 'Failed to load funnels workspace');
      });

    return () => controller.abort();
  }, [authenticated, canRead, activeWorkspace.workspaceId]);

  async function handleCreateFunnel(e: React.FormEvent) {
    e.preventDefault();
    if (!funnelName.trim() || !funnelSlug.trim()) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await phase3Client.createFunnel({
        name: funnelName.trim(),
        slug: funnelSlug.trim().toLowerCase(),
        status: 'PUBLISHED',
        turnstileEnabled: true,
        gdprConsentRequired: true,
        blocks: [
          { id: 'hero-1', type: 'hero', props: { headline: funnelName.trim() } },
          { id: 'form-1', type: 'lead_form', props: { ctaLabel: 'Submit Inquiry' } },
        ],
      });
      setFunnels((prev) => [res.funnel, ...prev]);
      setFunnelName('');
      setFunnelSlug('');
      setFeedback(`Published funnel /go/${res.funnel.slug}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Funnel creation failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateShortLink(e: React.FormEvent) {
    e.preventDefault();
    if (!linkDest.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await phase3Client.createShortLink({
        destinationUrl: linkDest.trim(),
        ...(linkSource.trim() ? { utmSource: linkSource.trim() } : {}),
      });
      setShortLinks((prev) => [res.shortLink, ...prev]);
      setLinkDest('');
      setLinkSource('');
      setFeedback(`Created tracked short link /r/${res.shortLink.code}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Short link creation failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateDomain(input: CustomDomainCreateInput): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      const res = await phase3Client.createDomain(input);
      setDomains((prev) => [res.domain, ...prev]);
      setFeedback(`Provisioned CNAME ${res.domain.hostname}.`);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Domain provisioning failed');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyDomain(domainId: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await phase3Client.verifyDomain(domainId);
      setDomains((prev) => prev.map((d) => (d.id === domainId ? res.domain : d)));
      setFeedback(`Domain ${res.domain.hostname} status: ${res.domain.status}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'DNS verification failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Funnels, Short Links & Custom CNAMEs</h1>
        <p className="mt-1 text-sm text-slate-600">
          High-converting landing pages, GDPR-compliant lead capture, tracked redirects & custom domains.
        </p>
      </div>

      {error ? (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-900">
          {error}
        </div>
      ) : null}
      {feedback ? (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs text-emerald-900">
          {feedback}
        </div>
      ) : null}

      <RoleGate
        role={activeWorkspace.role}
        permission="funnels:read"
        fallback={
          <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
            Funnels access requires `funnels:read` permission.
          </div>
        }
      >
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="text-base font-semibold text-slate-900">Landing Funnels</h2>
            {canManage ? (
              <form onSubmit={handleCreateFunnel} className="grid gap-2 sm:grid-cols-3">
                <input
                  aria-label="Funnel Name"
                  type="text"
                  value={funnelName}
                  onChange={(e) => setFunnelName(e.target.value)}
                  placeholder="Spring Offer"
                  className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs"
                />
                <input
                  aria-label="Funnel Slug"
                  type="text"
                  value={funnelSlug}
                  onChange={(e) => setFunnelSlug(e.target.value)}
                  placeholder="spring-offer"
                  className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs"
                />
                <button
                  type="submit"
                  disabled={busy || !funnelName.trim() || !funnelSlug.trim()}
                  className="rounded-md bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                >
                  Create Funnel
                </button>
              </form>
            ) : null}

            <div className="space-y-2">
              {funnels.map((funnel) => (
                <div
                  key={funnel.id}
                  className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-xs"
                >
                  <div>
                    <span className="font-semibold text-slate-900">{funnel.name}</span>
                    <p className="text-slate-500">
                      /go/{funnel.slug} · {funnel.status} · Leads: {funnel.submissionsCount} · Bookings:{' '}
                      {funnel.bookingsCount}
                    </p>
                  </div>
                  <Link
                    href={`/go/${funnel.slug}`}
                    className="rounded border border-slate-300 px-2 py-1 font-medium text-sky-700 hover:bg-slate-50"
                  >
                    Open Public
                  </Link>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="text-base font-semibold text-slate-900">UTM Short Links</h2>
            {canManage ? (
              <form onSubmit={handleCreateShortLink} className="grid gap-2 sm:grid-cols-3">
                <input
                  aria-label="Destination URL"
                  type="url"
                  value={linkDest}
                  onChange={(e) => setLinkDest(e.target.value)}
                  placeholder="https://example.com/offer"
                  className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs"
                />
                <input
                  aria-label="UTM Source"
                  type="text"
                  value={linkSource}
                  onChange={(e) => setLinkSource(e.target.value)}
                  placeholder="instagram"
                  className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs"
                />
                <button
                  type="submit"
                  disabled={busy || !linkDest.trim()}
                  className="rounded-md bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                >
                  Create Short Link
                </button>
              </form>
            ) : null}

            <div className="space-y-2">
              {shortLinks.map((link) => (
                <div
                  key={link.id}
                  className="rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-700"
                >
                  <div className="flex items-center justify-between font-semibold text-slate-900">
                    <span>/r/{link.code}</span>
                    <span>{link.clicksCount} clicks</span>
                  </div>
                  <p className="truncate text-slate-500">{link.destinationUrl}</p>
                </div>
              ))}
            </div>
          </div>
        </div>

        <DomainsPanel
          key={activeWorkspace.workspaceId}
          domains={domains}
          funnels={funnels}
          canManage={canManage}
          busy={busy}
          onCreateDomain={handleCreateDomain}
          onVerifyDomain={handleVerifyDomain}
        />
      </RoleGate>
    </div>
  );
}
