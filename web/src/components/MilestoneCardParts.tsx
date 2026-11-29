import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useI18n } from '@/i18n/context';
import { getTypeSurfaceTint } from '@/utils/typeSurface';
import { getObjectStatusLocale } from '@/i18n/locales';
import type { ServingWorkItem } from '@/utils/api';
import ServingIntentProgressBar from '@/components/ServingIntentProgressBar';
import MilestoneOrderBadge from '@/components/MilestoneOrderBadge';
import {
  FACT_ASSOCIATION_ROWS_LIST_CLASS,
  FACT_ASSOCIATION_ROWS_ZONE_CLASS,
  FactAssociationCardRow,
  groupServingWorkByType,
  MILESTONE_ASSOCIATION_PREVIEW_LIMIT,
} from '@/components/FactAssociationRows';
import { LDVH_WARN_SURFACE_CLASS, LDVH_WARN_TITLE_CLASS } from '@/utils/semanticColors';


export function MilestoneCriterionSurface({
  criterion,
  type = 'milestone',
}: {
  criterion: string;
  type?: string;
}) {
  const text = typeof criterion === 'string' ? criterion.trim() : '';
  if (!text) return null;

  const tint = getTypeSurfaceTint(type);
  return (
    <section className="min-w-0 rounded-lg border px-3 py-2" style={tint.surface}>
      { }
      <p className="ldvh-card-decision-body min-w-0 break-words" style={tint.body}>
        {text}
      </p>
    </section>
  );
}

export function MilestoneDisclosureButton({
  expanded,
  onToggle,
  label,
  className = '',
}: {
  expanded: boolean;
  onToggle: () => void;
  label: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      className={`flex min-w-0 items-center gap-1 rounded-md px-1.5 py-1 text-left ldvh-meta text-ldvh-text-secondary/85 transition-colors hover:bg-ldvh-border/25 hover:text-ldvh-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ldvh-accent/50 ${className}`}
    >
      {expanded
        ? <ChevronUp size={12} aria-hidden="true" className="shrink-0" />
        : <ChevronDown size={12} aria-hidden="true" className="shrink-0" />}
      <span className="min-w-0 truncate">{label}</span>
    </button>
  );
}

export function MilestoneServingWorkZone({
  rows,
  unreadable,
  showProgress = true,
  progressVariant = 'block',
}: {
  rows: readonly ServingWorkItem[];
  unreadable?: readonly string[];
  showProgress?: boolean;
  progressVariant?: 'block' | 'inline';
}) {
  const { t, locale } = useI18n();
  const [expandedTypes, setExpandedTypes] = useState<ReadonlySet<string>>(() => new Set());
  const unreadableTypes = unreadable ?? [];

  const intentRows = rows.filter((row) => row.type === 'intent');
  const groups = groupServingWorkByType(rows);
  const isEmpty = groups.length === 0;

  if (isEmpty && unreadableTypes.length === 0) {
    return (
      <section onClick={(event) => event.stopPropagation()} className={FACT_ASSOCIATION_ROWS_ZONE_CLASS}>
        <p className={`ldvh-meta rounded-md border ${LDVH_WARN_SURFACE_CLASS} px-2 py-1.5 ${LDVH_WARN_TITLE_CLASS}`}>
          {t('objectList.milestoneServingEmpty')}
        </p>
      </section>
    );
  }

  return (
    <section onClick={(event) => event.stopPropagation()} className={`${FACT_ASSOCIATION_ROWS_ZONE_CLASS} flex flex-col gap-1.5`}>
      {groups.map((group) => {
        const expanded = expandedTypes.has(group.type);
        const hidden = Math.max(0, group.rows.length - MILESTONE_ASSOCIATION_PREVIEW_LIMIT);
        const visible = expanded ? group.rows : group.rows.slice(0, MILESTONE_ASSOCIATION_PREVIEW_LIMIT);
        return (
          <div key={group.type} data-milestone-serving-type={group.type}>
            { }
            <div className={FACT_ASSOCIATION_ROWS_LIST_CLASS}>
              {visible.map((association, index) => (
                <FactAssociationCardRow
                  key={`${group.type}:${index}`}
                  association={association}
                  locale={locale}
                  unavailableLabel={t('objectList.associationUnavailable')}
                />
              ))}
            </div>
            { }
            {(hidden > 0 || expanded) && (
              <MilestoneDisclosureButton
                expanded={expanded}
                onToggle={() => setExpandedTypes((current) => {
                  const next = new Set(current);
                  if (next.has(group.type)) next.delete(group.type);
                  else next.add(group.type);
                  return next;
                })}
                label={expanded
                  ? t('objectList.milestoneServingCollapse')
                  : t('objectList.milestoneServingExpand', { count: String(hidden) })}
                className="mt-0.5"
              />
            )}
            { }
            {group.type === 'intent' && showProgress && (
              <div className="mt-1">
                <ServingIntentProgressBar
                  rows={intentRows}
                  unreadable={unreadableTypes}
                  progressLabel={t('objectList.milestoneIntentProgress')}
                  emptyLabel={t('objectList.milestoneIntentProgressEmpty')}
                  allDiscardedLabel={t('objectList.milestoneIntentProgressAllDiscarded')}
                  unavailableLabel={t('objectList.milestoneIntentProgressUnavailable')}
                  unknownStatusLabel={(count) => t('objectList.milestoneIntentProgressUnknown', { count: String(count) })}
                  variant={progressVariant}
                />
              </div>
            )}
          </div>
        );
      })}
      {unreadableTypes.length > 0 && (
        <p className={`ldvh-meta rounded-md border ${LDVH_WARN_SURFACE_CLASS} px-2 py-1.5 ${LDVH_WARN_TITLE_CLASS}`}>
          {t('objectList.milestoneServingUnreadable')}：{unreadableTypes.join('；')}
        </p>
      )}
    </section>
  );
}

export function MilestoneRowChips({
  order,
  status,
  children,
}: {
  order?: number;
  status?: string;
  children?: ReactNode;
}) {
  const { locale } = useI18n();
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <MilestoneOrderBadge value={order} />
      {status && status !== 'active' && (
        <span className="ldvh-chip-sm shrink-0" data-milestone-status={status}>
          {getObjectStatusLocale('milestone', status, locale)}
        </span>
      )}
      {children}
    </div>
  );
}
