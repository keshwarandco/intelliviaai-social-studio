'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  roleHasPermission,
  type JourneyCreateInput,
  type JourneyStatus,
} from '@intellivia/shared';
import { phase3Client } from '../../../lib/api-client';
import type { JourneyEnrollmentRecord, JourneyRecord } from '../../../lib/phase3-types';
import { useWorkspace } from '../../../lib/workspace-context';
import { RoleGate } from '../../../components/guard/role-gate';
import { JourneyBuilder } from '../../../components/journeys/journey-builder';

export default function JourneysPage() {
  const { activeWorkspace, authenticated } = useWorkspace();
  const [journeys, setJourneys] = useState<JourneyRecord[]>([]);
  const [enrollmentsByJourney, setEnrollmentsByJourney] = useState<
    Record<string, JourneyEnrollmentRecord[]>
  >({});
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const activeReqRef = useRef(0);

  const canRead = roleHasPermission(activeWorkspace.role, 'journeys:read');
  const canManage = roleHasPermission(activeWorkspace.role, 'journeys:manage');

  useEffect(() => {
    const requestId = ++activeReqRef.current;
    const controller = new AbortController();
    setJourneys([]);
    setEnrollmentsByJourney({});
    setBusy(false);
    setFeedback(null);
    setError(null);

    if (!authenticated || !canRead) {
      return () => controller.abort();
    }

    void phase3Client
      .listJourneys(undefined, { signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted || requestId !== activeReqRef.current) return;
        setJourneys(res.journeys);
      })
      .catch((err) => {
        if (controller.signal.aborted || requestId !== activeReqRef.current) return;
        setError(err instanceof Error ? err.message : 'Failed to load journeys');
      });

    return () => controller.abort();
  }, [authenticated, canRead, activeWorkspace.workspaceId]);

  async function handleCreateJourney(input: JourneyCreateInput): Promise<boolean> {
    const reqSeq = activeReqRef.current;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await phase3Client.createJourney(input);
      if (activeReqRef.current !== reqSeq) return false;
      setJourneys((prev) => [res.journey, ...prev]);
      setFeedback(`Created journey "${res.journey.name}".`);
      return true;
    } catch (err) {
      if (activeReqRef.current !== reqSeq) return false;
      setError(err instanceof Error ? err.message : 'Failed to create journey');
      return false;
    } finally {
      if (activeReqRef.current === reqSeq) setBusy(false);
    }
  }

  async function handleToggleStatus(journey: JourneyRecord) {
    const reqSeq = activeReqRef.current;
    const nextStatus: JourneyStatus = journey.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE';
    setBusy(true);
    setError(null);
    try {
      const res = await phase3Client.updateJourneyStatus(journey.id, nextStatus);
      if (activeReqRef.current !== reqSeq) return;
      setJourneys((prev) => prev.map((j) => (j.id === journey.id ? res.journey : j)));
      setFeedback(`Journey "${journey.name}" is now ${res.journey.status}.`);
    } catch (err) {
      if (activeReqRef.current !== reqSeq) return;
      setError(err instanceof Error ? err.message : 'Failed to update journey status');
    } finally {
      if (activeReqRef.current === reqSeq) setBusy(false);
    }
  }

  async function handleLoadEnrollments(journeyId: string) {
    const reqSeq = activeReqRef.current;
    setBusy(true);
    setError(null);
    try {
      const res = await phase3Client.listJourneyEnrollments(journeyId);
      if (activeReqRef.current !== reqSeq) return;
      setEnrollmentsByJourney((prev) => ({ ...prev, [journeyId]: res.enrollments }));
    } catch (err) {
      if (activeReqRef.current !== reqSeq) return;
      setError(err instanceof Error ? err.message : 'Failed to load enrollments');
    } finally {
      if (activeReqRef.current === reqSeq) setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Automated Marketing Journeys</h1>
        <p className="mt-1 text-sm text-slate-600">
          Cycle-safe DAG workflows with delayed steps, quiet-hour rescheduling, webhooks & exit goals.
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

      <RoleGate role={activeWorkspace.role} permission="journeys:manage">
        <JourneyBuilder
          key={activeWorkspace.workspaceId}
          busy={busy}
          onCreateJourney={handleCreateJourney}
        />
      </RoleGate>

      <RoleGate
        role={activeWorkspace.role}
        permission="journeys:read"
        fallback={
          <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
            Journeys access requires `journeys:read` permission.
          </div>
        }
      >
        <div className="space-y-3">
          {journeys.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
              No journeys configured for this workspace yet.
            </div>
          ) : (
            journeys.map((journey) => {
              const enrollments = enrollmentsByJourney[journey.id];
              return (
                <div
                  key={journey.id}
                  className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="text-base font-semibold text-slate-900">{journey.name}</h3>
                        <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                          {journey.status}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-slate-500">
                        Trigger: {journey.trigger} · Nodes: {journey.nodes.length} · Exit Goals:{' '}
                        {journey.exitGoals.join(', ')}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleLoadEnrollments(journey.id)}
                        className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        View Enrollments
                      </button>
                      {canManage ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleToggleStatus(journey)}
                          className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                        >
                          {journey.status === 'ACTIVE' ? 'Pause Journey' : 'Activate Journey'}
                        </button>
                      ) : null}
                    </div>
                  </div>
                  {enrollments ? (
                    <div className="mt-3 border-t border-slate-100 pt-2 text-xs text-slate-600">
                      Enrollments loaded: {enrollments.length}
                    </div>
                  ) : null}
                </div>
              );
            })
          )}
        </div>
      </RoleGate>
    </div>
  );
}
