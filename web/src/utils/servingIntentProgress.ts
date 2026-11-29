import type { ServingWorkItem } from '@/utils/api';

export type ServingIntentProgress =
  | { kind: 'unavailable'; reason: string }
  | { kind: 'empty' }
  | { kind: 'allDiscarded'; intentTotal: number }
  | {
    kind: 'ratio';
    intentTotal: number;
    open: number;
    implemented: number;
    denominator: number;
    unknownStatus: number;
  };

const INTENT_STATUSES = ['open', 'implemented', 'discarded'] as const;

export function summarizeServingIntentProgress(
  rows: readonly Pick<ServingWorkItem, 'type' | 'status'>[],
  unreadable: readonly string[] = [],
): ServingIntentProgress {
  const intentFailure = unreadable.find((entry) => entry.startsWith('intent'));
  if (intentFailure) return { kind: 'unavailable', reason: intentFailure };

  const intents = rows.filter((row) => row.type === 'intent');
  if (intents.length === 0) return { kind: 'empty' };

  let open = 0;
  let implemented = 0;
  let unknownStatus = 0;
  for (const intent of intents) {
    const status = typeof intent.status === 'string' ? intent.status.trim() : '';
    if (status === 'open') open += 1;
    else if (status === 'implemented') implemented += 1;
    else if (status !== 'discarded') unknownStatus += 1;
  }

  if (open + implemented === 0 && unknownStatus === 0) {
    return { kind: 'allDiscarded', intentTotal: intents.length };
  }
  if (open + implemented === 0) {
    return {
      kind: 'ratio',
      intentTotal: intents.length,
      open,
      implemented,
      denominator: 0,
      unknownStatus,
    };
  }

  return {
    kind: 'ratio',
    intentTotal: intents.length,
    open,
    implemented,
    denominator: open + implemented,
    unknownStatus,
  };
}

export const SERVING_INTENT_STATUSES = INTENT_STATUSES;
