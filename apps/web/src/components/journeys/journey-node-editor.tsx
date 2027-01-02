'use client';

import React from 'react';
import {
  DIRECT_CHANNELS,
  JOURNEY_EXIT_GOALS,
  type JourneyExitGoal,
  type JourneyNodeInput,
  type JourneyNodeType,
} from '@intellivia/shared';

export function buildDefaultNodeConfig(type: JourneyNodeType): Record<string, unknown> {
  switch (type) {
    case 'send_message':
      return {
        channel: 'email',
        subject: 'Welcome to our clinic',
        body: 'Thanks for connecting with us. Reply anytime with questions.',
      };
    case 'delay':
      return { delayMinutes: 60 };
    case 'webhook':
      return { url: 'https://example.com/webhooks/journey' };
    case 'if_else':
      return { field: 'country', operator: 'eq', value: 'GB' };
    case 'create_task':
      return { title: 'Follow up with lead' };
    case 'exit_goal':
      return { goal: 'converted' };
    case 'trigger':
    default:
      return {};
  }
}

export interface JourneyNodeEditorProps {
  node: JourneyNodeInput;
  onUpdateConfig: (nodeId: string, patch: Record<string, unknown>) => void;
}

export function JourneyNodeEditor({ node, onUpdateConfig }: JourneyNodeEditorProps) {
  if (node.type === 'trigger') {
    return (
      <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
        Entry trigger step ({node.label || node.id}) uses the Journey Entry Trigger above.
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
      <div className="text-xs font-semibold text-slate-800">
        Step Configuration: {node.label || node.id} ({node.type})
      </div>

      {node.type === 'send_message' ? (
        <div className="grid gap-3 md:grid-cols-2">
          <div>
            <label htmlFor="node-channel" className="block text-xs font-medium text-slate-700">
              Channel
            </label>
            <select
              id="node-channel"
              value={String(node.config.channel ?? 'email')}
              onChange={(e) => onUpdateConfig(node.id, { channel: e.target.value })}
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900"
            >
              {DIRECT_CHANNELS.map((ch) => (
                <option key={ch} value={ch}>
                  {ch}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="node-subject" className="block text-xs font-medium text-slate-700">
              Email Subject
            </label>
            <input
              id="node-subject"
              type="text"
              value={String(node.config.subject ?? '')}
              onChange={(e) => onUpdateConfig(node.id, { subject: e.target.value })}
              placeholder="Welcome subject"
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900"
            />
          </div>
          <div className="md:col-span-2">
            <label htmlFor="node-body" className="block text-xs font-medium text-slate-700">
              Message Body
            </label>
            <textarea
              id="node-body"
              rows={2}
              value={String(node.config.body ?? '')}
              onChange={(e) => onUpdateConfig(node.id, { body: e.target.value })}
              placeholder="Message content sent to contact"
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900"
            />
          </div>
        </div>
      ) : null}

      {node.type === 'delay' ? (
        <div>
          <label htmlFor="node-delay-minutes" className="block text-xs font-medium text-slate-700">
            Delay Minutes
          </label>
          <input
            id="node-delay-minutes"
            type="number"
            min={1}
            value={Number(node.config.delayMinutes ?? 60)}
            onChange={(e) => {
              const parsed = Number.parseInt(e.target.value, 10);
              onUpdateConfig(node.id, {
                delayMinutes: Number.isFinite(parsed) && parsed > 0 ? parsed : 1,
              });
            }}
            className="mt-1 w-40 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900"
          />
        </div>
      ) : null}

      {node.type === 'webhook' ? (
        <div>
          <label htmlFor="node-webhook-url" className="block text-xs font-medium text-slate-700">
            Webhook URL
          </label>
          <input
            id="node-webhook-url"
            type="url"
            value={String(node.config.url ?? '')}
            onChange={(e) => onUpdateConfig(node.id, { url: e.target.value })}
            placeholder="https://hooks.example.com/journey"
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900"
          />
        </div>
      ) : null}

      {node.type === 'create_task' ? (
        <div>
          <label htmlFor="node-task-title" className="block text-xs font-medium text-slate-700">
            Task Title
          </label>
          <input
            id="node-task-title"
            type="text"
            value={String(node.config.title ?? '')}
            onChange={(e) => onUpdateConfig(node.id, { title: e.target.value })}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900"
          />
        </div>
      ) : null}

      {node.type === 'if_else' ? (
        <div className="grid gap-3 md:grid-cols-2">
          <div>
            <label htmlFor="node-if-field" className="block text-xs font-medium text-slate-700">
              Condition Field
            </label>
            <input
              id="node-if-field"
              type="text"
              value={String(node.config.field ?? 'country')}
              onChange={(e) => onUpdateConfig(node.id, { field: e.target.value })}
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900"
            />
          </div>
          <div>
            <label htmlFor="node-if-value" className="block text-xs font-medium text-slate-700">
              Condition Value
            </label>
            <input
              id="node-if-value"
              type="text"
              value={String(node.config.value ?? '')}
              onChange={(e) => onUpdateConfig(node.id, { value: e.target.value })}
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900"
            />
          </div>
        </div>
      ) : null}

      {node.type === 'exit_goal' ? (
        <div>
          <label htmlFor="node-exit-goal" className="block text-xs font-medium text-slate-700">
            Step Exit Goal
          </label>
          <select
            id="node-exit-goal"
            value={String(node.config.goal ?? 'converted')}
            onChange={(e) => onUpdateConfig(node.id, { goal: e.target.value as JourneyExitGoal })}
            className="mt-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900"
          >
            {JOURNEY_EXIT_GOALS.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        </div>
      ) : null}
    </div>
  );
}
