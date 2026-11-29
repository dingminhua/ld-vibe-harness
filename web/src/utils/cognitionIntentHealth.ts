import type { CognitionIntentHealthItem } from './api';

export type IntentHealthAgeFilter = 'all' | '3d' | '7d';

export function getDefaultIntentHealthAgeFilter(
  openItems: Pick<CognitionIntentHealthItem, 'silentDays'>[],
): IntentHealthAgeFilter {
  if (openItems.some((item) => item.silentDays >= 7)) return '7d';
  if (openItems.some((item) => item.silentDays >= 3)) return '3d';
  return 'all';
}
