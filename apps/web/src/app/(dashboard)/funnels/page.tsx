'use client';

import React, { useEffect, useRef, useState } from 'react';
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
import { FunnelsShortlinksPanel } from '../../../components/funnels/funnels-shortlinks-panel';

export default function FunnelsPage() {
  const { activeWorkspace, authenticated } = useWorkspace();
  const [funnels, setFunnels] = useState<FunnelRecord[]>([]);
  const [shortLinks, setShortLinks] = useState<ShortLinkRecord[]>([]);
  const [domains, setDomains] = useState<CustomDomainRecord[]>([]);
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
    setBusy(false);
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

  async function handleCreateFunnel(name: string, slug: string): Promise<boolean> {
    const reqSeq = activeReqRef.current;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await phase3Client.createFunnel({
        name,
        slug,
        status: 'PUBLISHED',
        turnstileEnabled: true,
        gdprConsentRequired: true,
        blocks: [
          { id: 'hero-1', type: 'hero', props: { headline: name } },
          { id: 'form-1', type: 'lead_form', props: { ctaLabel: 'Submit Inquiry' } },
        ],
      });
      if (activeReqRef.current !== reqSeq) return false;
      setFunnels((prev) => [res.funnel, ...prev]);
      setFeedback(`Published funnel /go/${res.funnel.slug}.`);
      return true;
    } catch (err) {
      if (activeReqRef.current === reqSeq) {
        setError(err instanceof Error ? err.message : 'Funnel creation failed');
      }
      return false;
    } finally {
      if (activeReqRef.current === reqSeq) setBusy(false);
    }
  }

  async function handleCreateShortLink(destinationUrl: string, utmSource: string): Promise<boolean> {
    const reqSeq = activeReqRef.current;
    setBusy(true);
    setError(null);
    try {
      const res = await phase3Client.createShortLink({
        destinationUrl,
        ...(utmSource ? { utmSource } : {}),
      });
      if (activeReqRef.current !== reqSeq) return false;
      setShortLinks((prev) => [res.shortLink, ...prev]);
      setFeedback(`Created tracked short link /r/${res.shortLink.code}.`);
      return true;
    } catch (err) {
      if (activeReqRef.current === reqSeq) {
        setError(err instanceof Error ? err.message : 'Short link creation failed');
      }
      return false;
    } finally {
      if (activeReqRef.current === reqSeq) setBusy(false);
    }
  }

  async function handleCreateDomain(input: CustomDomainCreateInput): Promise<boolean> {
    const reqSeq = activeReqRef.current;
    setBusy(true);
    setError(null);
    try {
      const res = await phase3Client.createDomain(input);
      if (activeReqRef.current !== reqSeq) return false;
      setDomains((prev) => [res.domain, ...prev]);
      setFeedback(`Provisioned CNAME ${res.domain.hostname}.`);
      return true;
    } catch (err) {
      if (activeReqRef.current === reqSeq) {
        setError(err instanceof Error ? err.message : 'Domain provisioning failed');
      }
      return false;
    } finally {
      if (activeReqRef.current === reqSeq) setBusy(false);
    }
  }

  async function handleVerifyDomain(domainId: string) {
    const reqSeq = activeReqRef.current;
    setBusy(true);
    setError(null);
    try {
      const res = await phase3Client.verifyDomain(domainId);
      if (activeReqRef.current !== reqSeq) return;
      setDomains((prev) => prev.map((d) => (d.id === domainId ? res.domain : d)));
      setFeedback(`Domain ${res.domain.hostname} status: ${res.domain.status}.`);
    } catch (err) {
      if (activeReqRef.current === reqSeq) {
        setError(err instanceof Error ? err.message : 'DNS verification failed');
      }
    } finally {
      if (activeReqRef.current === reqSeq) setBusy(false);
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
        <FunnelsShortlinksPanel
          key={`fl-${activeWorkspace.workspaceId}`}
          funnels={funnels}
          shortLinks={shortLinks}
          canManage={canManage}
          busy={busy}
          onCreateFunnel={handleCreateFunnel}
          onCreateShortLink={handleCreateShortLink}
        />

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
