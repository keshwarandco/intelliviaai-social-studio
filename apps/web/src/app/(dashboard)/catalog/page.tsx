'use client';

import React, { useEffect, useRef, useState } from 'react';
import { SUBJECT_TYPES, type MarketingSubjectType } from '@intellivia/shared';
import { apiClient, ApiClientError } from '../../../lib/api-client';
import { useWorkspace } from '../../../lib/workspace-context';
import type { MarketingSubjectRecord } from '../../../lib/types';
import { RoleGate } from '../../../components/guard/role-gate';

const PREVIEW_SUBJECTS: MarketingSubjectRecord[] = [
  {
    id: 'demo-subj-1',
    workspaceId: 'preview-ws-gb',
    subjectType: 'saas_plan',
    title: 'Growth Automation Suite',
    subtitle: 'Multi-channel AI + compliance guardrails',
    pricing: { amount: 149, currency: 'GBP', billingPeriod: 'monthly' },
    mediaAssets: [],
    attributes: { seats: 10 },
    complianceFacts: ['SOC2-aligned audit logging', 'EU AI Act transparency toggle'],
    status: 'active',
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
  },
];

export default function CatalogPage() {
  const { activeWorkspace, authenticated } = useWorkspace();
  const [filterType, setFilterType] = useState<'all' | MarketingSubjectType>('all');
  const [subjects, setSubjects] = useState<MarketingSubjectRecord[]>(PREVIEW_SUBJECTS);
  const [subjectType, setSubjectType] = useState<MarketingSubjectType>('product');
  const [title, setTitle] = useState('');
  const [subtitle, setSubtitle] = useState('');
  const [priceAmount, setPriceAmount] = useState('99');
  const [factsText, setFactsText] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const activeRequestIdRef = useRef(0);

  useEffect(() => {
    setSubjectType('product');
    setTitle('');
    setSubtitle('');
    setPriceAmount('99');
    setFactsText('');
  }, [authenticated, activeWorkspace.workspaceId]);

  useEffect(() => {
    const requestId = ++activeRequestIdRef.current;
    const controller = new AbortController();
    setMessage(null);
    setError(null);
    if (!authenticated) {
      setSubjects(PREVIEW_SUBJECTS);
      return () => controller.abort();
    }
    setSubjects([]);
    void apiClient
      .listSubjects(filterType === 'all' ? undefined : filterType, { signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted || requestId !== activeRequestIdRef.current) return;
        setSubjects(res.subjects);
      })
      .catch((err) => {
        if (controller.signal.aborted || requestId !== activeRequestIdRef.current) return;
        setError(err instanceof Error ? err.message : 'Failed to load catalog subjects');
      });
    return () => controller.abort();
  }, [authenticated, filterType, activeWorkspace.workspaceId]);

  async function handleCreate(event: React.FormEvent) {
    event.preventDefault();
    setMessage(null);
    setError(null);
    const payload = {
      subjectType,
      title,
      subtitle: subtitle || undefined,
      pricing: {
        amount: Number(priceAmount) || 0,
        currency: activeWorkspace.currency,
        billingPeriod: 'one_time' as const,
      },
      mediaAssets: [],
      attributes: {},
      complianceFacts: factsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      status: 'active' as const,
    };

    try {
      const { subject } = await apiClient.createSubject(payload);
      setSubjects((prev) => [subject, ...prev]);
      setTitle('');
      setSubtitle('');
      setFactsText('');
      setMessage(`Created ${subject.subjectType}: ${subject.title}`);
    } catch (err) {
      if (!authenticated && !(err instanceof ApiClientError)) {
        const localRecord: MarketingSubjectRecord = {
          ...payload,
          id: `local-${Date.now()}`,
          workspaceId: activeWorkspace.workspaceId,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        setSubjects((prev) => [localRecord, ...prev]);
        setTitle('');
        setMessage('Added to local preview catalog');
        return;
      }
      setError(err instanceof Error ? err.message : 'Failed to create marketing subject');
    }
  }

  const visibleSubjects =
    filterType === 'all'
      ? subjects
      : subjects.filter((item) => item.subjectType === filterType);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Polymorphic Marketing Catalog</h1>
        <p className="mt-1 text-sm text-slate-600">
          Manage all 7 subject types (products, services, consultations, courses, SaaS plans, properties, brand stories).
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setFilterType('all')}
          className={`rounded-full px-3 py-1 text-xs font-semibold ${
            filterType === 'all' ? 'bg-slate-900 text-white' : 'bg-white border border-slate-200 text-slate-700'
          }`}
        >
          All ({subjects.length})
        </button>
        {SUBJECT_TYPES.map((type) => (
          <button
            key={type}
            type="button"
            onClick={() => setFilterType(type)}
            className={`rounded-full px-3 py-1 text-xs font-semibold ${
              filterType === type ? 'bg-sky-600 text-white' : 'bg-white border border-slate-200 text-slate-700'
            }`}
          >
            {type}
          </button>
        ))}
      </div>

      {error ? (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-900">
          {error}
        </div>
      ) : null}

      {message ? (
        <div className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-2 text-xs text-sky-900">
          {message}
        </div>
      ) : null}

      <RoleGate role={activeWorkspace.role} permission="catalog:manage">
        <form
          onSubmit={(e) => void handleCreate(e)}
          className="grid gap-3 rounded-xl border border-slate-200 bg-white p-5 sm:grid-cols-2"
        >
          <label className="block text-xs font-medium text-slate-700">
            Subject Type
            <select
              value={subjectType}
              onChange={(e) => setSubjectType(e.target.value as MarketingSubjectType)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              {SUBJECT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </label>

          <label className="block text-xs font-medium text-slate-700">
            Title
            <input
              required
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Preventive Dental Checkup"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </label>

          <label className="block text-xs font-medium text-slate-700">
            Subtitle
            <input
              type="text"
              value={subtitle}
              onChange={(e) => setSubtitle(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </label>

          <label className="block text-xs font-medium text-slate-700">
            Price ({activeWorkspace.currency})
            <input
              type="number"
              min="0"
              value={priceAmount}
              onChange={(e) => setPriceAmount(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </label>

          <label className="block text-xs font-medium text-slate-700 sm:col-span-2">
            Verified Compliance Facts (comma-separated for AI ClaimGuard)
            <input
              type="text"
              value={factsText}
              onChange={(e) => setFactsText(e.target.value)}
              placeholder="GDC registered clinicians, transparent upfront fee"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </label>

          <div className="sm:col-span-2">
            <button
              type="submit"
              className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
            >
              Add Marketing Subject
            </button>
          </div>
        </form>
      </RoleGate>

      <div className="grid gap-4 md:grid-cols-2">
        {visibleSubjects.map((item) => (
          <div key={item.id} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                {item.subjectType}
              </span>
              {item.pricing ? (
                <span className="text-xs font-semibold text-slate-800">
                  {item.pricing.currency} {item.pricing.amount}
                </span>
              ) : null}
            </div>
            <h2 className="mt-2 text-base font-semibold text-slate-900">{item.title}</h2>
            {item.subtitle ? <p className="mt-0.5 text-xs text-slate-600">{item.subtitle}</p> : null}
            {item.complianceFacts.length > 0 ? (
              <p className="mt-2 text-[11px] text-emerald-700">
                Facts: {item.complianceFacts.join(' · ')}
              </p>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}
