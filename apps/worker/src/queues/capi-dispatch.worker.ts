import { Worker, type ConnectionOptions, type Job } from 'bullmq';
import type { CapiDestination } from '@intellivia/shared';
import {
  GoogleEnhancedConversionsAdapter,
  MetaCapiAdapter,
  type HashedUserData,
} from '../providers/capi.adapter.js';

export const CAPI_DISPATCH_QUEUE = 'capi-dispatch';

export interface CapiDispatchJobData {
  workspaceId: string;
  conversionId: string;
  targets?: CapiDestination[];
}

export interface StoredConversionPayload {
  id: string;
  workspaceId: string;
  idempotencyKey: string;
  eventName: string;
  eventTimeUnix: number;
  valueMinor?: number;
  currency?: string;
  fbp?: string;
  fbc?: string;
  gclid?: string;
  eventSourceUrl?: string;
  hashedUserData: HashedUserData;
  destinations?: CapiDestination[];
}

export interface CapiDeliveryStatusUpdate {
  status: 'sent' | 'failed';
  deliveredTargets: CapiDestination[];
  metaTraceId?: string;
  errorMessage?: string;
}

export interface CapiDispatchDeps {
  loadConversion: (
    workspaceId: string,
    conversionId: string
  ) => Promise<StoredConversionPayload | null>;
  resolveTargetCredentials: (
    workspaceId: string,
    provider: 'meta_ads' | 'google_ads'
  ) => Promise<Record<string, string> | null>;
  saveDeliveryOutcome: (
    workspaceId: string,
    conversionId: string,
    update: CapiDeliveryStatusUpdate
  ) => Promise<void>;
  metaCapi?: MetaCapiAdapter;
  googleEnhanced?: GoogleEnhancedConversionsAdapter;
}

/**
 * Executes `conversion.dispatch.requested` by sending ONLY pre-hashed SHA-256 PII
 * to Meta CAPI and/or Google Enhanced Conversions and recording truthful delivery status.
 */
export async function executeCapiDispatchJob(
  data: CapiDispatchJobData,
  deps: CapiDispatchDeps
): Promise<CapiDeliveryStatusUpdate> {
  const conv = await deps.loadConversion(data.workspaceId, data.conversionId);
  if (!conv) {
    const out: CapiDeliveryStatusUpdate = {
      status: 'failed',
      deliveredTargets: [],
      errorMessage: 'Conversion event not found',
    };
    await deps.saveDeliveryOutcome(data.workspaceId, data.conversionId, out);
    return out;
  }

  const targets = data.targets?.length ? data.targets : conv.destinations ?? [];
  const metaCapi = deps.metaCapi ?? new MetaCapiAdapter();
  const googleEnhanced = deps.googleEnhanced ?? new GoogleEnhancedConversionsAdapter();
  const deliveredTargets: CapiDestination[] = [];
  const errors: string[] = [];
  let metaTraceId: string | undefined;

  for (const target of targets) {
    try {
      const provider = target === 'meta_capi' ? 'meta_ads' : 'google_ads';
      const creds = await deps.resolveTargetCredentials(conv.workspaceId, provider);
      if (!creds) {
        errors.push(`${target}: missing ${provider} credentials`);
        continue;
      }

      if (target === 'meta_capi') {
        const res = await metaCapi.sendConversion({ conversion: conv, credentials: creds });
        metaTraceId = res.traceId;
        deliveredTargets.push('meta_capi');
      } else if (target === 'google_enhanced_conversions') {
        await googleEnhanced.sendConversion({ conversion: conv, credentials: creds });
        deliveredTargets.push('google_enhanced_conversions');
      }
    } catch (err) {
      errors.push(`${target}: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
    }
  }

  const out: CapiDeliveryStatusUpdate = {
    status: deliveredTargets.length > 0 && errors.length === 0 ? 'sent' : 'failed',
    deliveredTargets,
    ...(metaTraceId ? { metaTraceId } : {}),
    ...(errors.length > 0 ? { errorMessage: errors.join('; ').slice(0, 1500) } : {}),
  };

  await deps.saveDeliveryOutcome(conv.workspaceId, conv.id, out);
  return out;
}

export function createCapiDispatchWorker(options: {
  connection: ConnectionOptions;
  concurrency: number;
  prefix: string;
  deps: CapiDispatchDeps;
}): Worker {
  return new Worker<CapiDispatchJobData>(
    CAPI_DISPATCH_QUEUE,
    async (job: Job<CapiDispatchJobData>) => executeCapiDispatchJob(job.data, options.deps),
    {
      connection: options.connection,
      concurrency: options.concurrency,
      prefix: options.prefix,
    }
  );
}
