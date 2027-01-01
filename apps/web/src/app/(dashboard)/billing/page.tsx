'use client';

import React, { useState } from 'react';
import { getRegulationProfile } from '@intellivia/shared';
import { apiClient, ApiClientError } from '../../../lib/api-client';
import { useWorkspace } from '../../../lib/workspace-context';
import { RoleGate } from '../../../components/guard/role-gate';

const PLAN_OPTIONS = [
  { code: 'starter', label: 'Starter', credits: '500 org credits / mo' },
  { code: 'growth', label: 'Growth', credits: '2,500 org credits / mo' },
  { code: 'scale', label: 'Scale', credits: '10,000 org credits / mo' },
] as const;

export default function BillingPage() {
  const { activeWorkspace, billingSummary } = useWorkspace();
  const profile = getRegulationProfile(activeWorkspace.country);
  const [planCode, setPlanCode] = useState<string>('growth');
  const [billingCycle, setBillingCycle] = useState<'monthly' | 'annual'>('monthly');
  const [gstin, setGstin] = useState('');
  const [vatNumber, setVatNumber] = useState('');
  const [status, setStatus] = useState<string | null>(null);

  const isIndia = profile.paymentGateway === 'razorpay';

  async function handleCheckout(event: React.FormEvent) {
    event.preventDefault();
    setStatus(null);
    try {
      const session = await apiClient.createCheckoutSession({
        organizationId: activeWorkspace.organizationId,
        country: activeWorkspace.country,
        planCode,
        billingCycle,
        gstin: isIndia && gstin.trim() ? gstin.trim() : undefined,
        vatNumber: !isIndia && vatNumber.trim() ? vatNumber.trim() : undefined,
      });
      setStatus(
        `Checkout ready via ${session.gateway.toUpperCase()} (${session.currency} ${session.amountMajor}, ${session.taxLabel}).`
      );
    } catch (err) {
      setStatus(
        err instanceof ApiClientError
          ? err.message
          : `Preview: routed to ${profile.paymentGateway.toUpperCase()} (${profile.taxLabel})`
      );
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
            {billingSummary?.creditBalance ?? 0}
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

      {status ? (
        <div className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-xs text-sky-900">
          {status}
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
              Subscription Plan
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
                value={billingCycle}
                onChange={(e) => setBillingCycle(e.target.value as 'monthly' | 'annual')}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="monthly">Monthly</option>
                <option value="annual">Annual</option>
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
