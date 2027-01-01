'use client';

import React from 'react';
import Link from 'next/link';
import { getRegulationProfile, roleHasPermission } from '@intellivia/shared';
import { useWorkspace } from '../../lib/workspace-context';
import { WorkspaceRoleBadge } from '../../components/guard/role-gate';

const QUICK_LINKS = [
  { href: '/onboarding', title: '1-Click Industry Bootstrap', desc: 'Configure market residency & industry pack defaults' },
  { href: '/brand-kit', title: 'Brand Kit & Guardrails', desc: 'Tone, prohibited claims, disclaimers & color tokens' },
  { href: '/catalog', title: 'Polymorphic Catalog', desc: 'Products, services, consultations, courses, SaaS & property' },
  { href: '/studio', title: 'AI & Edge Poster Studio', desc: 'ClaimGuard copy + @vercel/og multi-ratio creatives' },
  { href: '/approvals', title: 'Client Approval Queue', desc: '1-tap APPROVER sign-off before scheduled publishing' },
  { href: '/compliance', title: '7-Market Compliance Desk', desc: 'Quiet hours, DLT/10DLC/CASL & DSAR export/erasure' },
] as const;

export default function DashboardOverviewPage() {
  const { activeWorkspace, billingSummary, authenticated } = useWorkspace();
  const profile = getRegulationProfile(activeWorkspace.country);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            {activeWorkspace.name}
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            {profile.name} ({profile.country}) · Data Region{' '}
            <span className="font-semibold">{profile.dataRegion}</span> · Consent{' '}
            <span className="font-semibold">{profile.consentModel}</span>
          </p>
        </div>
        <div className="flex items-center gap-2">
          <WorkspaceRoleBadge role={activeWorkspace.role} />
          <span
            className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
              authenticated ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
            }`}
          >
            {authenticated ? 'Live API Connected' : 'Preview Mode'}
          </span>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium text-slate-500">Org Pooled Credits</p>
          <p className="mt-1 text-2xl font-bold text-slate-900">
            {billingSummary ? billingSummary.creditBalance : '—'}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Plan: {billingSummary ? billingSummary.planCode : 'Restricted / Unavailable'}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium text-slate-500">Payment & Tax Router</p>
          <p className="mt-1 text-lg font-bold uppercase text-slate-900">{profile.paymentGateway}</p>
          <p className="mt-1 text-xs text-slate-500">{profile.taxLabel}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium text-slate-500">Promotional Quiet Window</p>
          <p className="mt-1 text-lg font-bold text-slate-900">
            {profile.quietHours.startHour}:00 – {profile.quietHours.endHour}:00
          </p>
          <p className="mt-1 text-xs text-slate-500">{activeWorkspace.timezone}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium text-slate-500">Approval Capability</p>
          <p className="mt-1 text-lg font-bold text-slate-900">
            {roleHasPermission(activeWorkspace.role, 'social:approve') ? 'Can Approve' : 'Draft / View'}
          </p>
          <p className="mt-1 text-xs text-slate-500">RBAC Role: {activeWorkspace.role}</p>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {QUICK_LINKS.map((card) => (
          <Link
            key={card.href}
            href={card.href}
            className="group rounded-xl border border-slate-200 bg-white p-5 shadow-sm transition hover:border-sky-400 hover:shadow"
          >
            <h2 className="text-base font-semibold text-slate-900 group-hover:text-sky-700">
              {card.title}
            </h2>
            <p className="mt-1 text-sm text-slate-600">{card.desc}</p>
          </Link>
        ))}
      </div>
    </div>
  );
}
