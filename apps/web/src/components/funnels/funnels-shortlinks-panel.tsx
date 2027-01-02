'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import type { FunnelRecord, ShortLinkRecord } from '../../lib/phase3-types';

export interface FunnelsShortlinksPanelProps {
  funnels: FunnelRecord[];
  shortLinks: ShortLinkRecord[];
  canManage: boolean;
  busy: boolean;
  onCreateFunnel: (name: string, slug: string) => Promise<boolean>;
  onCreateShortLink: (destinationUrl: string, utmSource: string) => Promise<boolean>;
}

export function FunnelsShortlinksPanel({
  funnels,
  shortLinks,
  canManage,
  busy,
  onCreateFunnel,
  onCreateShortLink,
}: FunnelsShortlinksPanelProps) {
  const [funnelName, setFunnelName] = useState('');
  const [funnelSlug, setFunnelSlug] = useState('');
  const [linkDest, setLinkDest] = useState('');
  const [linkSource, setLinkSource] = useState('');

  async function handleFunnelSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!funnelName.trim() || !funnelSlug.trim()) return;
    const ok = await onCreateFunnel(funnelName.trim(), funnelSlug.trim().toLowerCase());
    if (ok) {
      setFunnelName('');
      setFunnelSlug('');
    }
  }

  async function handleLinkSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!linkDest.trim()) return;
    const ok = await onCreateShortLink(linkDest.trim(), linkSource.trim());
    if (ok) {
      setLinkDest('');
      setLinkSource('');
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-base font-semibold text-slate-900">Landing Funnels</h2>
        {canManage ? (
          <form onSubmit={handleFunnelSubmit} className="grid gap-2 sm:grid-cols-3">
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
          <form onSubmit={handleLinkSubmit} className="grid gap-2 sm:grid-cols-3">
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
  );
}
