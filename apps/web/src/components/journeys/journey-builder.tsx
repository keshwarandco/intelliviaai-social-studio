'use client';

import React, { useState } from 'react';
import {
  JOURNEY_EXIT_GOALS,
  JOURNEY_NODE_TYPES,
  JOURNEY_TRIGGERS,
  hasJourneyCycle,
  type JourneyCreateInput,
  type JourneyEdgeInput,
  type JourneyExitGoal,
  type JourneyNodeInput,
  type JourneyNodeType,
  type JourneyTrigger,
} from '@intellivia/shared';

export interface JourneyBuilderProps {
  busy: boolean;
  onCreateJourney: (input: JourneyCreateInput) => Promise<boolean>;
}

const DEFAULT_NODES: JourneyNodeInput[] = [
  { id: 'trigger-1', type: 'trigger', label: 'Entry Trigger', config: {} },
  { id: 'step-1', type: 'send_message', label: 'Welcome Email', config: { channel: 'email' } },
];

const DEFAULT_EDGES: JourneyEdgeInput[] = [{ source: 'trigger-1', target: 'step-1' }];

export function JourneyBuilder({ busy, onCreateJourney }: JourneyBuilderProps) {
  const [name, setName] = useState('');
  const [trigger, setTrigger] = useState<JourneyTrigger>('form.submitted');
  const [exitGoal, setExitGoal] = useState<JourneyExitGoal>('converted');
  const [nodes, setNodes] = useState<JourneyNodeInput[]>(DEFAULT_NODES);
  const [edges, setEdges] = useState<JourneyEdgeInput[]>(DEFAULT_EDGES);
  const [nextNodeType, setNextNodeType] = useState<JourneyNodeType>('delay');
  const [nextNodeLabel, setNextNodeLabel] = useState('');
  const [cycleError, setCycleError] = useState<string | null>(null);

  function handleAddNode() {
    const newId = `node-${nodes.length + 1}`;
    const prevId = nodes[nodes.length - 1]?.id;
    const newNode: JourneyNodeInput = {
      id: newId,
      type: nextNodeType,
      label: nextNodeLabel.trim() || `${nextNodeType} step`,
      config: nextNodeType === 'delay' ? { minutes: 60 } : {},
    };
    const nextNodes = [...nodes, newNode];
    const nextEdges = prevId ? [...edges, { source: prevId, target: newId }] : edges;
    setNodes(nextNodes);
    setEdges(nextEdges);
    setNextNodeLabel('');
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setCycleError(null);
    if (!name.trim()) return;
    if (hasJourneyCycle(nodes, edges)) {
      setCycleError('Journey graph contains a cycle or self-loop.');
      return;
    }
    const ok = await onCreateJourney({
      name: name.trim(),
      trigger,
      status: 'DRAFT',
      nodes,
      edges,
      exitGoals: [exitGoal],
    });
    if (ok) {
      setName('');
      setNodes(DEFAULT_NODES);
      setEdges(DEFAULT_EDGES);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm"
    >
      <h2 className="text-base font-semibold text-slate-900">Visual Journey Builder (DAG)</h2>
      {cycleError ? (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900">
          {cycleError}
        </div>
      ) : null}

      <div className="grid gap-3 md:grid-cols-3">
        <div>
          <label htmlFor="journey-name" className="block text-xs font-medium text-slate-700">
            Journey Name
          </label>
          <input
            id="journey-name"
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Lead Nurture 7-Day"
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
          />
        </div>
        <div>
          <label htmlFor="journey-trigger" className="block text-xs font-medium text-slate-700">
            Entry Trigger
          </label>
          <select
            id="journey-trigger"
            value={trigger}
            onChange={(e) => setTrigger(e.target.value as JourneyTrigger)}
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900"
          >
            {JOURNEY_TRIGGERS.map((tr) => (
              <option key={tr} value={tr}>
                {tr}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="journey-exit" className="block text-xs font-medium text-slate-700">
            Exit Goal
          </label>
          <select
            id="journey-exit"
            value={exitGoal}
            onChange={(e) => setExitGoal(e.target.value as JourneyExitGoal)}
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900"
          >
            {JOURNEY_EXIT_GOALS.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-2 rounded-lg border border-slate-100 bg-slate-50 p-3">
        <div>
          <label htmlFor="node-type" className="block text-xs font-medium text-slate-700">
            Add Step Type
          </label>
          <select
            id="node-type"
            value={nextNodeType}
            onChange={(e) => setNextNodeType(e.target.value as JourneyNodeType)}
            className="mt-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900"
          >
            {JOURNEY_NODE_TYPES.filter((t) => t !== 'trigger').map((nt) => (
              <option key={nt} value={nt}>
                {nt}
              </option>
            ))}
          </select>
        </div>
        <div className="flex-1">
          <label htmlFor="node-label" className="block text-xs font-medium text-slate-700">
            Step Label
          </label>
          <input
            id="node-label"
            type="text"
            value={nextNodeLabel}
            onChange={(e) => setNextNodeLabel(e.target.value)}
            placeholder="Wait 1h / Send WhatsApp"
            className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1 text-xs text-slate-900"
          />
        </div>
        <button
          type="button"
          onClick={handleAddNode}
          className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100"
        >
          Append Node
        </button>
      </div>

      <div className="flex flex-wrap gap-2">
        {nodes.map((node, idx) => (
          <span
            key={node.id}
            className="inline-flex items-center gap-1 rounded-md border border-sky-200 bg-sky-50 px-2.5 py-1 text-xs font-medium text-sky-900"
          >
            <span>
              {idx + 1}. {node.label || node.id} ({node.type})
            </span>
          </span>
        ))}
      </div>

      <button
        type="submit"
        disabled={busy || !name.trim()}
        className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
      >
        Create Journey
      </button>
    </form>
  );
}
