'use client';

import React, { useEffect, useState } from 'react';
import { getRegulationProfile, type SupportedCurrency } from '@intellivia/shared';
import { apiClient, ApiClientError } from '../../../lib/api-client';
import type { CheckoutSessionRecord } from '../../../lib/types';
import { useWorkspace } from '../../../lib/workspace-context';
import { RoleGate } from '../../../components/guard/role-gate';

const PLAN_OPTIONS = [
  { code: 'starter', label: 'Starter Studio', credits: '1,000 org credits / mo', isOneTime: false },
  { code: 'growth', label: 'Growth Studio', credits: '3,500 org credits / mo', isOneTime: false },
  { code: 'scale', label: 'Scale Agency', credits: '10,000 org credits / mo', isOneTime: false },
  {
    code: 'credit_pack_1000',
    label: '1,000 Credit Top-Up Pack',
    credits: '1,000 credits (one-time)',
    isOneTime: true,
  },
] as const;

function formatMinorAmount(amountMinor: number, currency: SupportedCurrency): string {
  return new Intl.NumberFormat('en', { style: 'currency', currency }).format(amountMinor / 100);
}

function isSafeHttpsUrl(rawUrl: string | undefined): rawUrl is string {
  if (!rawUrl) return false;
  try {
    return new URL(rawUrl).protocol === 'https:';
  } catch {
    return false;
  }
}

export default function BillingPage() {
  const { activeWorkspace, billingSummary, authenticated } = useWorkspace();
  const profile = getRegulationProfile(activeWorkspace.country);
  const [planCode, setPlanCode] = useState<string>('growth');
  const [billingCycle, setBillingCycle] = useState<'monthly' | 'annual'>('monthly');
  const [gstin, setGstin] = useState('');
  const [vatNumber, setVatNumber] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastSession, setLastSession] = useState<CheckoutSessionRecord | null>(null);

  useEffect(() => {
    setStatus(null);
    setError(null);
    setLastSession(null);
    setGstin('');
    setVatNumber('');
  }, [activeWorkspace.workspaceId, authenticated]);

  const isIndia = profile.paymentGateway === 'razorpay';
  const selectedPlan = PLAN_OPTIONS.find((p) => p.code === planCode);

  async function handleCheckout(event: React.FormEvent) {
    event.preventDefault();
    setStatus(null);
    setError(null);
    setLastSession(null);
    const origin = typeof window !== 'undefined' ? window.location.origin : undefined;

    try {
      const session = await apiClient.createCheckoutSession({
        organizationId: activeWorkspace.organizationId,
        country: activeWorkspace.country,
        planCode,
        billingCycle: selectedPlan?.isOneTime ? 'monthly' : billingCycle,
        gstin: isIndia && gstin.trim() ? gstin.trim() : undefined,
        vatNumber: !isIndia && vatNumber.trim() ? vatNumber.trim() : undefined,
        successUrl: origin ? `${origin}/billing?status=success` : undefined,
        cancelUrl: origin ? `${origin}/billing?status=canceled` : undefined,
      });

      setLastSession(session);
      const totalFormatted = formatMinorAmount(session.totalAmountMinor, session.currency);
      const baseFormatted = formatMinorAmount(session.baseAmountMinor, session.currency);

      if (session.gateway === 'stripe') {
        setStatus(
          `Stripe session ${session.providerReferenceId} ready (${totalFormatted}, ${session.creditsGranted} credits, ${session.taxSystem}).`
        );
        if (isSafeHttpsUrl(session.checkoutUrl) && typeof window !== 'undefined') {
          window.location.assign(session.checkoutUrl);
        }
      } else {
        setStatus(
          `Razorpay order ${session.providerReferenceId} created: base ${baseFormatted}, total ${totalFormatted} (${session.creditsGranted} credits, SAC ${session.gstSummary?.sacCode ?? '998314'}).`
        );
      }
    } catch (err) {
      if (!authenticated && !(err instanceof ApiClientError)) {
        setStatus(`Preview: routed to ${profile.paymentGateway.toUpperCase()} (${profile.taxLabel})`);
        return;
      }
      setError(err instanceof Error ? err.message : 'Checkout initialization failed');
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Organization Billing & Credit Ledger</h1>
        <p className="mt-1 text-sm text-slate-600">
          Pooled organization credits with automatic regional payment & tax routing via{' '}
          <code className="font-mono text-xs">getRegulationProfile(&apos;{activeWorkspace.country}&apos;)</code>.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs text-slate-500">Pooled Credit Balance</p>
          <p className="mt-1 text-2xl font-bold text-slate-900">
            {billingSummary ? billingSummary.creditBalance : '—'}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            Plan: {billingSummary ? billingSummary.planCode : 'Restricted'}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs text-slate-500">Routed Gateway</p>
          <p className="mt-1 text-lg font-bold uppercase text-slate-900">
            {isIndia ? 'Razorpay (India)' : 'Stripe + Stripe Tax'}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs text-slate-500">Tax Regime & Currency</p>
          <p className="mt-1 text-lg font-bold text-slate-900">
            {profile.taxLabel} · {profile.currency}
          </p>
        </div>
      </div>

      {error ? (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-900">
          {error}
        </div>
      ) : null}

      {status ? (
        <div className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-xs text-sky-900">
          <p>{status}</p>
          {lastSession?.gateway === 'razorpay' ? (
            <p className="mt-1 font-mono text-[11px]">
              Order ID: {lastSession.providerReferenceId} · Base:{' '}
              {formatMinorAmount(lastSession.baseAmountMinor, lastSession.currency)} · Total:{' '}
              {formatMinorAmount(lastSession.totalAmountMinor, lastSession.currency)}
            </p>
          ) : null}
        </div>
      ) : null}

      <RoleGate
        role={activeWorkspace.role}
        permission="billing:manage"
        fallback={
          <div className="rounded-xl border border-slate-200 bg-white p-5 text-xs text-slate-600">
            Checkout creation is restricted to <strong>ORG_OWNER</strong>.
          </div>
        }
      >
        <form
          onSubmit={(e) => void handleCheckout(e)}
          className="space-y-4 rounded-xl border border-slate-200 bg-white p-5"
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block text-xs font-medium text-slate-700">
              Plan or Credit Pack
              <select
                value={planCode}
                onChange={(e) => setPlanCode(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                {PLAN_OPTIONS.map((plan) => (
                  <option key={plan.code} value={plan.code}>
                    {plan.label} ({plan.credits})
                  </option>
                ))}
              </select>
            </label>

            <label className="block text-xs font-medium text-slate-700">
              Billing Cycle
              <select
                value={selectedPlan?.isOneTime ? 'monthly' : billingCycle}
                disabled={Boolean(selectedPlan?.isOneTime)}
                onChange={(e) => setBillingCycle(e.target.value as 'monthly' | 'annual')}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm disabled:bg-slate-100"
              >
                <option value="monthly">Monthly</option>
                <option value="annual">Annual (2 months free)</option>
              </select>
            </label>
          </div>

          {isIndia ? (
            <label className="block text-xs font-medium text-slate-700">
              Indian GSTIN (optional for B2B 18% GST SAC 998314 invoice)
              <input
                type="text"
                value={gstin}
                onChange={(e) => setGstin(e.target.value)}
                placeholder="27ABCDE1234F1Z5"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
              />
            </label>
          ) : (
            <label className="block text-xs font-medium text-slate-700">
              VAT / Tax ID (optional for Stripe Tax)
              <input
                type="text"
                value={vatNumber}
                onChange={(e) => setVatNumber(e.target.value)}
                placeholder="GB123456789"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
              />
            </label>
          )}

          <button
            type="submit"
            className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
          >
            Launch {isIndia ? 'Razorpay GST' : 'Stripe Tax'} Checkout
          </button>
        </form>
      </RoleGate>
    </div>
  );
}
