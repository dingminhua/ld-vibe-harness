import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ChevronRight, RefreshCw, Trash2, X } from 'lucide-react';
import { useI18n } from '@/i18n/context';
import { useProjectScope } from '@/utils/projectContext';
import { useRefreshKey } from '@/hooks/useReadingRefresh';
import {
  clearGateDiagnostics,
  fetchGateReport,
  type GateEventSeverity,
  type GateReport,
} from '@/utils/api';
import { LDVH_ERROR_TEXT_CLASS, LDVH_WARN_TITLE_CLASS } from '@/utils/semanticColors';
import type { LocaleKey } from '@/i18n/locales';
import { GATE_CORRELATION_FIELDS, isGateCorrelationField, type GateCorrelation, type GateCorrelationField } from '@/shared/gateCorrelation';

type Translation = (key: LocaleKey, params?: Record<string, string>) => string;
type SourceKey = 'all' | 'mcp' | 'dsh' | 'hook' | 'cli' | 'git-gate';

const SOURCE_OPTIONS: SourceKey[] = ['all', 'mcp', 'dsh', 'hook', 'cli', 'git-gate'];

const CATEGORY_LABEL_KEYS = {
  missing_arguments: 'diagnostics.category.missingArguments',
  audit_summary_shape: 'diagnostics.category.auditSummaryShape',
  carrier_validation: 'diagnostics.category.carrierValidation',
  object_not_found: 'diagnostics.category.objectNotFound',
  shape_and_concurrency: 'diagnostics.category.shapeAndConcurrency',
  other: 'diagnostics.category.other',
  spec_lookup_miss: 'diagnostics.category.specLookupMiss',
  host_param_validation: 'diagnostics.category.hostParamValidation',
  human_gate_pending: 'diagnostics.category.humanGatePending',
  review_ask_pending: 'diagnostics.category.reviewAskPending',
  signature_single_channel: 'diagnostics.category.signatureSingleChannel',
  git_gate_blocked: 'diagnostics.category.gitGateBlocked',
  cli_usage_error: 'diagnostics.category.cliUsageError',
  execution_error: 'diagnostics.category.executionError',
  partial_result: 'diagnostics.category.partialResult',
  business_precondition: 'diagnostics.category.businessPrecondition',
  subagent_stopped: 'diagnostics.category.subagentStopped',
  observation_gap: 'diagnostics.category.observationGap',
  quote_not_in_window: 'diagnostics.category.quoteNotInWindow',
  quote_too_short: 'diagnostics.category.quoteTooShort',
  carrier_ineffective: 'diagnostics.category.carrierIneffective',
  title_too_long: 'diagnostics.category.titleTooLong',
  dispatch_unavailable: 'diagnostics.category.dispatchUnavailable',
} as const satisfies Record<string, LocaleKey>;

const STATUS_LABEL_KEYS = {
  rejected: 'diagnostics.status.rejected',
  invalid_request: 'diagnostics.status.invalidRequest',
  needs_human_gate: 'diagnostics.status.needsHumanGate',
  completed: 'diagnostics.status.completed',
  unknown: 'diagnostics.status.unknown',
  partial: 'diagnostics.status.partial',
  unavailable: 'diagnostics.status.unavailable',
  execution_error: 'diagnostics.status.executionError',
} as const satisfies Record<string, LocaleKey>;

const SOURCE_LABEL_KEYS = {
  mcp: 'diagnostics.source.mcp',
  dsh: 'diagnostics.source.dsh',
  hook: 'diagnostics.source.hook',
  cli: 'diagnostics.source.cli',
  'git-gate': 'diagnostics.source.git-gate',
  unknown: 'diagnostics.source.unknown',
} as const satisfies Record<string, LocaleKey>;

const CORRELATION_LABELS = {
  sessionId: 'diagnostics.detail.session',
  turnId: 'diagnostics.trace.turn',
  agentId: 'diagnostics.trace.agent',
  objectUid: 'diagnostics.trace.object',
  snapshotIdentity: 'diagnostics.trace.snapshot',
  reviewContentIdentity: 'diagnostics.trace.reviewContent',
} as const satisfies Record<GateCorrelationField, LocaleKey>;

function categoryLabel(t: Translation, category: string): string {
  const key = (CATEGORY_LABEL_KEYS as Record<string, LocaleKey | undefined>)[category];
  return key ? t(key) : category;
}

function statusLabel(t: Translation, status: string): string {
  const key = (STATUS_LABEL_KEYS as Record<string, LocaleKey | undefined>)[status];
  return key ? t(key) : status;
}

function sourceLabel(t: Translation, source?: string): string {
  const key = source ? (SOURCE_LABEL_KEYS as Record<string, LocaleKey | undefined>)[source] : undefined;
  return key ? t(key) : (source || t('diagnostics.source.unknown'));
}

function formatTime(value: string | null | undefined): string {
  if (!value) return '—';
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return '—';
  const date = new Date(parsed);
  const pad = (n: number) => String(n).padStart(2, '0');
  const now = new Date();
  const sameYear = date.getFullYear() === now.getFullYear();
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const day = `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return sameYear ? `${day} ${time}` : `${date.getFullYear()}-${day} ${time}`;
}

function severityTextClass(severity?: GateEventSeverity): string {
  if (severity === 'error') return LDVH_ERROR_TEXT_CLASS;
  if (severity === 'pending') return LDVH_WARN_TITLE_CLASS;
  return 'text-ldvh-text-secondary';
}

function ShareBar({
  value,
  total,
  tone = 'accent',
}: {
  value: number;
  total: number;
  tone?: 'accent' | 'error' | 'warning';
}) {
  const percent = total > 0 ? Math.round((value / total) * 100) : 0;
  const barClass = tone === 'error'
    ? 'bg-red-500/80'
    : tone === 'warning'
      ? 'bg-amber-500/80'
      : 'bg-ldvh-accent';
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-ldvh-border">
      <div className={`h-full rounded-full ${barClass}`} style={{ width: `${percent}%` }} />
    </div>
  );
}

function MetricCard({
  label,
  value,
  hint,
  tone,
  wrap,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: 'error' | 'warning';
  wrap?: boolean;
}) {
  const toneClass = tone === 'error'
    ? LDVH_ERROR_TEXT_CLASS
    : tone === 'warning'
      ? LDVH_WARN_TITLE_CLASS
      : 'text-ldvh-text-primary';
  return (
    <div className="min-w-0 rounded-lg border border-ldvh-border bg-ldvh-panel p-3">
      <p className="ldvh-meta-muted">{label}</p>
      <p
        className={`mt-1 font-semibold ${toneClass} ${wrap ? 'break-all text-base' : 'text-xl'}`}
        title={value}
      >
        {value}
      </p>
      {hint && <p className="ldvh-meta-muted mt-1">{hint}</p>}
    </div>
  );
}

function ScopeNotice({
  limits,
  generatedAt,
  cachedAt,
  totalUnfiltered,
  t,
}: {
  limits: string[];
  generatedAt?: string;
  cachedAt?: string;
  totalUnfiltered?: number;
  t: Translation;
}) {
  if (limits.length === 0 && !generatedAt) return null;
  return (
    <div className="rounded-lg border border-ldvh-border bg-ldvh-panel p-3">
      <div className="flex items-start gap-2">
        <AlertTriangle size={15} className={`mt-0.5 shrink-0 ${LDVH_WARN_TITLE_CLASS}`} />
        <div className="min-w-0">
          <p className="ldvh-meta font-medium text-ldvh-text-primary">{t('diagnostics.scope.title')}</p>
          {generatedAt && (
            <p className="ldvh-meta-muted mt-1">
              {cachedAt
                ? t('diagnostics.gate.cachedAt', { at: formatTime(cachedAt) })
                : t('diagnostics.gate.freshAt', {
                    at: formatTime(generatedAt),
                    total: String(totalUnfiltered ?? 0),
                  })}
            </p>
          )}
          <ul className="mt-1 space-y-1">
            {limits.map((limit) => (
              <li key={limit} className="ldvh-meta-muted">{limit}</li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

function GatePanel({
  report,
  sourceFilter,
  onSelectSource,
  selectedTool,
  onSelectTool,
  failureMode,
  onChangeFailureMode,
  t,
}: {
  report: GateReport;
  sourceFilter: SourceKey;
  onSelectSource: (source: SourceKey) => void;
  selectedTool: string | null;
  onSelectTool: (tool: string | null) => void;
  failureMode: 'errors' | 'all';
  onChangeFailureMode: (mode: 'errors' | 'all') => void;
  t: Translation;
}) {
  const errorRate = report.totals.calls > 0
    ? Math.round((report.totals.errors / report.totals.calls) * 100)
    : 0;
  const worstTool = report.byTool.find((row) => row.errors > 0);

  const visibleFailures = useMemo(() => {
    return report.recentFailures.filter((row) => {
      if (selectedTool && row.tool !== selectedTool) return false;
      if (failureMode === 'errors') return row.severity !== 'pending';
      return true;
    });
  }, [report.recentFailures, selectedTool, failureMode]);

  return (
    <div className="flex flex-col gap-4">
      <div className="ldvh-metric-grid">
        <MetricCard
          label={t('diagnostics.gate.calls')}
          value={String(report.totals.calls)}
          hint={t('diagnostics.gate.sessions', { count: String(report.scope.sessionsScanned ?? 0) })}
        />
        <MetricCard
          label={t('diagnostics.gate.errors')}
          value={String(report.totals.errors)}
          hint={t('diagnostics.gate.errorRate', { rate: String(errorRate) })}
          tone={report.totals.errors > 0 ? 'error' : undefined}
        />
        <MetricCard
          label={t('diagnostics.gate.pending')}
          value={String(report.totals.pending)}
          hint={t('diagnostics.gate.pendingHint')}
          tone={report.totals.pending > 0 ? 'warning' : undefined}
        />
        <MetricCard
          label={t('diagnostics.gate.worstTool')}
          value={worstTool ? worstTool.tool : t('diagnostics.gate.noErrors')}
          hint={worstTool ? `${worstTool.errors}/${worstTool.calls}` : undefined}
          tone={worstTool ? 'error' : undefined}
          wrap
        />
      </div>

      <section className="rounded-lg border border-ldvh-border bg-ldvh-panel p-3">
        <h2 className="ldvh-card-title">{t('diagnostics.gate.bySource')}</h2>
        <p className="ldvh-meta mt-1 text-ldvh-text-secondary">{t('diagnostics.gate.bySourceHint')}</p>
        <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {(report.bySource ?? []).map((row) => {
            const active = sourceFilter === row.source;
            const clickable = SOURCE_OPTIONS.includes(row.source as SourceKey);
            return (
              <button
                key={row.source}
                type="button"
                disabled={!clickable}
                onClick={() => {
                  if (!clickable) return;
                  onSelectSource(active ? 'all' : (row.source as SourceKey));
                }}
                className={`rounded-md border p-2.5 text-left transition-colors ${
                  active
                    ? 'border-ldvh-accent bg-ldvh-accent/10'
                    : 'border-ldvh-border bg-ldvh-bg/50 hover:border-ldvh-accent/50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="ldvh-meta font-medium text-ldvh-text-primary">{sourceLabel(t, row.source)}</span>
                  <span className="font-mono text-[12px] text-ldvh-text-secondary">{row.calls}</span>
                </div>
                <div className="mt-1.5 flex items-center gap-3 text-[11px]">
                  <span className={row.errors > 0 ? LDVH_ERROR_TEXT_CLASS : 'text-ldvh-text-secondary'}>
                    {t('diagnostics.gate.errorsColumn')}: {row.errors}
                  </span>
                  <span className={row.pending > 0 ? LDVH_WARN_TITLE_CLASS : 'text-ldvh-text-secondary'}>
                    {t('diagnostics.gate.pendingColumn')}: {row.pending}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-lg border border-ldvh-border bg-ldvh-panel p-3">
          <h2 className="ldvh-card-title">{t('diagnostics.gate.byStatus')}</h2>
          <p className="ldvh-meta mt-1 text-ldvh-text-secondary">{t('diagnostics.gate.byStatusHint')}</p>
          <div className="mt-3 flex flex-col gap-2">
            {(report.byStatus ?? []).length === 0 ? (
              <p className="ldvh-body-muted">{t('diagnostics.gate.empty')}</p>
            ) : (report.byStatus ?? []).map((row) => (
              <div key={row.status} className="grid grid-cols-[minmax(0,10rem)_1fr_2.5rem] items-center gap-2">
                <span className={`ldvh-meta truncate ${row.severity === 'error' ? LDVH_ERROR_TEXT_CLASS : row.severity === 'pending' ? LDVH_WARN_TITLE_CLASS : 'text-ldvh-text-primary'}`}>
                  {statusLabel(t, row.status)}
                </span>
                <ShareBar
                  value={row.count}
                  total={report.totals.calls}
                  tone={row.severity === 'error' ? 'error' : row.severity === 'pending' ? 'warning' : 'accent'}
                />
                <span className="ldvh-meta font-mono text-right text-ldvh-text-secondary">{row.count}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-lg border border-ldvh-border bg-ldvh-panel p-3">
          <h2 className="ldvh-card-title">{t('diagnostics.gate.byCategory')}</h2>
          <div className="mt-3 flex flex-col gap-2">
            {report.byCategory.length === 0 ? (
              <p className="ldvh-body-muted">{t('diagnostics.gate.empty')}</p>
            ) : report.byCategory.map((row) => (
              <div key={row.category} className="grid grid-cols-[minmax(0,11rem)_1fr_2.5rem] items-center gap-2">
                <span className={`ldvh-meta truncate ${row.severity === 'pending' ? LDVH_WARN_TITLE_CLASS : 'text-ldvh-text-primary'}`}>
                  {categoryLabel(t, row.category)}
                </span>
                <ShareBar
                  value={row.count}
                  total={report.totals.failed}
                  tone={row.severity === 'pending' ? 'warning' : 'error'}
                />
                <span className="ldvh-meta font-mono text-right text-ldvh-text-secondary">{row.count}</span>
              </div>
            ))}
          </div>
        </section>
      </div>

      <section className="rounded-lg border border-ldvh-border bg-ldvh-panel p-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="ldvh-card-title">{t('diagnostics.gate.byTool')}</h2>
          <span className="ldvh-meta-muted">{t('diagnostics.gate.byToolHint')}</span>
        </div>
        {report.byTool.length === 0 ? (
          <p className="ldvh-body-muted mt-2">{t('diagnostics.gate.empty')}</p>
        ) : (
          <table className="mt-2 w-full table-fixed text-left">
            <thead>
              <tr className="ldvh-meta-muted border-b border-ldvh-border">
                <th className="w-[52%] py-1 font-normal">{t('diagnostics.gate.toolColumn')}</th>
                <th className="w-[16%] py-1 text-right font-normal">{t('diagnostics.gate.calls')}</th>
                <th className="w-[16%] py-1 text-right font-normal">{t('diagnostics.gate.pendingColumn')}</th>
                <th className="w-[16%] py-1 text-right font-normal">{t('diagnostics.gate.errorsColumn')}</th>
              </tr>
            </thead>
            <tbody>
              {report.byTool.map((row) => {
                const active = selectedTool === row.tool;
                return (
                  <tr
                    key={row.tool}
                    onClick={() => onSelectTool(active ? null : row.tool)}
                    className={`cursor-pointer border-b border-ldvh-border/50 last:border-0 transition-colors ${
                      active ? 'bg-ldvh-accent/10' : 'hover:bg-ldvh-border/30'
                    }`}
                  >
                    <td className="py-1.5 pr-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="font-mono truncate text-[12px] text-ldvh-text-primary">{row.tool}</span>
                        {row.sources?.map((src) => (
                          <span key={src} className="ldvh-chip-sm shrink-0 border border-ldvh-border text-ldvh-text-secondary">
                            {sourceLabel(t, src)}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="font-mono py-1.5 text-right text-[12px] text-ldvh-text-secondary">{row.calls}</td>
                    <td className={`font-mono py-1.5 text-right text-[12px] ${row.pending > 0 ? LDVH_WARN_TITLE_CLASS : 'text-ldvh-text-secondary'}`}>
                      {row.pending}
                    </td>
                    <td className={`font-mono py-1.5 text-right text-[12px] ${row.errors > 0 ? LDVH_ERROR_TEXT_CLASS : 'text-ldvh-text-secondary'}`}>
                      {row.errors}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <section className="rounded-lg border border-ldvh-border bg-ldvh-panel p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="ldvh-card-title">{t('diagnostics.gate.recentFailures')}</h2>
            {selectedTool && (
              <button
                type="button"
                onClick={() => onSelectTool(null)}
                className="ldvh-chip-sm inline-flex items-center gap-1 border border-ldvh-accent/50 bg-ldvh-accent/10 text-ldvh-accent"
              >
                <span>{t('diagnostics.filter.toolSelected', { tool: selectedTool })}</span>
                <X size={11} />
              </button>
            )}
          </div>
          <div className="ldvh-tab-list">
            <button
              type="button"
              onClick={() => onChangeFailureMode('errors')}
              className={`ldvh-tab-button ${failureMode === 'errors' ? 'ldvh-tab-button-active' : 'ldvh-tab-button-idle'}`}
            >
              {t('diagnostics.filter.errorsOnly', { count: String(report.totals.errors) })}
            </button>
            <button
              type="button"
              onClick={() => onChangeFailureMode('all')}
              className={`ldvh-tab-button ${failureMode === 'all' ? 'ldvh-tab-button-active' : 'ldvh-tab-button-idle'}`}
            >
              {t('diagnostics.filter.allNonCompleted', { count: String(report.totals.failed) })}
            </button>
          </div>
        </div>

        <div className="mt-2 flex flex-col">
          {visibleFailures.length === 0 ? (
            <p className="ldvh-body-muted py-2">
              {failureMode === 'errors' && report.totals.pending > 0
                ? t('diagnostics.gate.noErrorsHint', { count: String(report.totals.pending) })
                : t('diagnostics.gate.empty')}
            </p>
          ) : visibleFailures.map((row, index) => (
            <details key={`${row.at ?? 'na'}-${row.tool}-${index}`} className="border-b border-ldvh-border/50 py-1.5 last:border-0">
              <summary className="flex cursor-pointer list-none items-center gap-2">
                <ChevronRight size={12} className="shrink-0 text-ldvh-text-secondary" />
                <span className="font-mono w-[5.5rem] shrink-0 text-[11px] text-ldvh-text-secondary">{formatTime(row.at)}</span>
                <span className="ldvh-chip-sm shrink-0 border border-ldvh-border text-ldvh-text-secondary">
                  {sourceLabel(t, row.source)}
                </span>
                <span className="font-mono min-w-0 flex-1 truncate text-[12px] text-ldvh-text-primary">{row.tool}</span>
                {row.projectName && (
                  <span className="hidden max-w-[9rem] truncate text-[11px] text-ldvh-text-secondary sm:inline">
                    {row.projectName}
                  </span>
                )}
                {row.category && (
                  <span className="hidden shrink-0 text-[11px] text-ldvh-text-secondary md:inline">
                    {categoryLabel(t, row.category)}
                  </span>
                )}
                <span className={`ldvh-chip-sm shrink-0 ${severityTextClass(row.severity)}`}>
                  {statusLabel(t, row.status)}
                </span>
              </summary>
              <div className="mt-1.5 space-y-1.5 rounded bg-ldvh-bg p-2">
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-ldvh-text-secondary">
                  {typeof row.durationMs === 'number' && (
                    <span>{t('diagnostics.detail.duration')}: <code className="font-mono">{row.durationMs} ms</code></span>
                  )}
                  {row.cwd && (
                    <span className="break-all">{t('diagnostics.detail.cwd')}: <code className="font-mono">{row.cwd}</code></span>
                  )}
                  {row.sessionId && (
                    <span className="break-all">{t('diagnostics.detail.session')}: <code className="font-mono">{row.sessionId}</code></span>
                  )}
                </div>
                {row.codes && row.codes.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="text-[11px] text-ldvh-text-secondary">{t('diagnostics.detail.codes')}:</span>
                    {row.codes.map((code, codeIdx) => (
                      <code key={`${code}-${codeIdx}`} className="rounded border border-ldvh-border px-1.5 py-0.5 font-mono text-[11px] text-ldvh-text-primary">
                        {code}
                      </code>
                    ))}
                  </div>
                )}
                <pre className="font-mono max-h-48 overflow-auto whitespace-pre-wrap break-all text-[11px] text-ldvh-text-secondary">
                  {row.detail || t('diagnostics.detail.emptyDetail')}
                </pre>
              </div>
            </details>
          ))}
        </div>
      </section>

      <ScopeNotice
        limits={report.scope.limits ?? []}
        generatedAt={report.generatedAt}
        cachedAt={report.scope.cachedAt}
        totalUnfiltered={report.scope.totalUnfiltered}
        t={t}
      />
    </div>
  );
}

function GateTracePanel({ report, correlation, onFilter, t }: {
  report: GateReport;
  correlation: GateCorrelation | null;
  onFilter: (filter: GateCorrelation | null) => void;
  t: Translation;
}) {
  const [field, setField] = useState<GateCorrelationField>('sessionId');
  const [identifier, setIdentifier] = useState('');
  const events = report.recentEvents ?? [];
  const apply = (next: GateCorrelation) => {
    setField(next.field);
    setIdentifier(next.value);
    onFilter(next);
  };

  return (
    <section className="mb-3 rounded-lg border border-ldvh-border bg-ldvh-panel p-3">
      <h2 className="ldvh-card-title">{t('diagnostics.trace.title')}</h2>
      <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={(event) => {
        event.preventDefault();
        if (identifier.trim()) apply({ field, value: identifier.trim() });
      }}>
        <label className="flex flex-col gap-1 text-xs text-ldvh-text-secondary">
          <span>{t('diagnostics.trace.field')}</span>
          <select value={field} className="min-h-9 rounded-md border border-ldvh-border bg-ldvh-bg px-2 text-ldvh-text-primary"
            onChange={(event) => { if (isGateCorrelationField(event.target.value)) setField(event.target.value); }}>
            {GATE_CORRELATION_FIELDS.map((item) => <option key={item} value={item}>{t(CORRELATION_LABELS[item])}</option>)}
          </select>
        </label>
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-ldvh-text-secondary">
          <span>{t('diagnostics.trace.identifier')}</span>
          <input type="search" value={identifier} maxLength={120} onChange={(event) => setIdentifier(event.target.value)}
            className="min-h-9 rounded-md border border-ldvh-border bg-ldvh-bg px-2 font-mono text-ldvh-text-primary" />
        </label>
        <button type="submit" disabled={!identifier.trim()}
          className="min-h-9 rounded-md border border-ldvh-border px-3 text-xs text-ldvh-accent disabled:opacity-50">
          {t('diagnostics.trace.filter')}
        </button>
        {correlation && (
          <button type="button" onClick={() => { setIdentifier(''); onFilter(null); }}
            className="min-h-9 rounded-md border border-ldvh-border px-3 text-xs text-ldvh-text-primary">
            {t('diagnostics.trace.clear')}
          </button>
        )}
      </form>
      {events.length === 0 ? (
        <p role="status" className="ldvh-body-muted py-2">{t('diagnostics.trace.empty')}</p>
      ) : (
        <ul className="mt-2 divide-y divide-ldvh-border/50">
          {events.map((row, index) => (
            <li key={`${row.at ?? 'event'}-${row.tool}-${index}`} className="py-1.5">
              <details>
                <summary className="flex cursor-pointer flex-wrap items-center gap-2 text-xs">
                  <span className="font-mono text-ldvh-text-secondary">{formatTime(row.at)}</span>
                  <span className="break-all font-mono text-ldvh-text-primary">{row.tool}</span>
                  <span className="text-ldvh-text-secondary">{sourceLabel(t, row.source)}</span>
                  <span className={severityTextClass(row.severity)}>{statusLabel(t, row.status)}</span>
                </summary>
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {GATE_CORRELATION_FIELDS.map((item) => {
                    const value = row[item];
                    return value && (
                      <button key={item} type="button" onClick={() => apply({ field: item, value })}
                        aria-pressed={correlation?.field === item && correlation.value === value}
                        className="max-w-full break-all rounded-md border border-ldvh-border px-2 py-1 text-left text-xs text-ldvh-text-primary hover:border-ldvh-accent">
                        <span className="mr-1 text-ldvh-text-secondary">{t(CORRELATION_LABELS[item])}</span>
                        <code>{value}</code>
                      </button>
                    );
                  })}
                </div>
                {row.detail && <p className="mt-1 break-all text-xs text-ldvh-text-secondary">{row.detail}</p>}
              </details>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default function Diagnostics() {
  const { t } = useI18n();
  const { selectedProject } = useProjectScope();
  const refreshKey = useRefreshKey();
  const [projectScope, setProjectScope] = useState<'all' | 'current'>('all');
  const [sourceFilter, setSourceFilter] = useState<SourceKey>('all');
  const [selectedTool, setSelectedTool] = useState<string | null>(null);
  const [correlation, setCorrelation] = useState<GateCorrelation | null>(null);
  const [failureMode, setFailureMode] = useState<'errors' | 'all'>('errors');
  const [hasManualFailureMode, setHasManualFailureMode] = useState(false);
  const [gate, setGate] = useState<GateReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [localRefresh, setLocalRefresh] = useState(0);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);

  const effectiveScope: 'all' | 'current' = projectScope === 'current' && selectedProject ? 'current' : 'all';

  useEffect(() => {
    let cancelled = false;
    setError(null);
    fetchGateReport({ projectScope: effectiveScope, source: sourceFilter, correlation })
      .then((result) => {
        if (cancelled) return;
        setGate(result);
        setSelectedTool((currentTool) => (
          currentTool && result.byTool.some((row) => row.tool === currentTool) ? currentTool : null
        ));
        if (!hasManualFailureMode) {
          setFailureMode(result.totals.errors === 0 && result.totals.pending > 0 ? 'all' : 'errors');
        }
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [effectiveScope, sourceFilter, selectedProject?.id, refreshKey, localRefresh, hasManualFailureMode, correlation]);

  const handleClear = useCallback(async () => {
    setClearing(true);
    try {
      await clearGateDiagnostics();
      setConfirmClear(false);
      setSelectedTool(null);
      setLocalRefresh((n) => n + 1);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setClearing(false);
    }
  }, []);

  const sourceCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const row of gate?.bySource ?? []) {
      map.set(row.source, row.calls);
    }
    return map;
  }, [gate]);

  return (
    <div className="ldvh-page-frame">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="ldvh-tab-list">
            <button
              type="button"
              onClick={() => setProjectScope('all')}
              className={`ldvh-tab-button ${effectiveScope === 'all' ? 'ldvh-tab-button-active' : 'ldvh-tab-button-idle'}`}
            >
              {t('diagnostics.filter.allProjects')}
            </button>
            {selectedProject && (
              <button
                type="button"
                onClick={() => setProjectScope('current')}
                className={`ldvh-tab-button ${effectiveScope === 'current' ? 'ldvh-tab-button-active' : 'ldvh-tab-button-idle'}`}
              >
                {t('diagnostics.filter.currentProject', { name: selectedProject.name || selectedProject.id })}
              </button>
            )}
          </div>

          <div className="ldvh-tab-list">
            {SOURCE_OPTIONS.map((option) => {
              const active = sourceFilter === option;
              const label = option === 'all' ? t('diagnostics.filter.allSources') : sourceLabel(t, option);
              const count = option === 'all' ? undefined : sourceCounts.get(option);
              return (
                <button
                  key={option}
                  type="button"
                  onClick={() => setSourceFilter(option)}
                  className={`ldvh-tab-button ${active ? 'ldvh-tab-button-active' : 'ldvh-tab-button-idle'}`}
                >
                  <span>{label}</span>
                  {typeof count === 'number' && <span className="ldvh-tab-count">{count}</span>}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setLocalRefresh((n) => n + 1)}
            className="inline-flex items-center gap-1.5 rounded-md border border-ldvh-border bg-ldvh-panel px-2.5 py-1.5 text-xs text-ldvh-text-primary transition-colors hover:border-ldvh-accent/50"
          >
            <RefreshCw size={13} />
            <span>{t('diagnostics.action.refresh')}</span>
          </button>

          {confirmClear ? (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={clearing}
                onClick={handleClear}
                className="inline-flex items-center gap-1 rounded-md border border-red-500/50 bg-red-500/10 px-2.5 py-1.5 text-xs text-red-500 transition-colors hover:bg-red-500/20 disabled:opacity-50"
              >
                <span>{clearing ? t('diagnostics.action.clearing') : t('diagnostics.action.clearConfirm')}</span>
              </button>
              <button
                type="button"
                disabled={clearing}
                onClick={() => setConfirmClear(false)}
                className="rounded-md border border-ldvh-border bg-ldvh-panel px-2.5 py-1.5 text-xs text-ldvh-text-secondary hover:text-ldvh-text-primary"
              >
                {t('diagnostics.action.cancel')}
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              className="inline-flex items-center gap-1.5 rounded-md border border-ldvh-border bg-ldvh-panel px-2.5 py-1.5 text-xs text-ldvh-text-secondary transition-colors hover:border-red-500/40 hover:text-red-500"
            >
              <Trash2 size={13} />
              <span>{t('diagnostics.action.clear')}</span>
            </button>
          )}
        </div>
      </div>

      {error ? (
        <div className="rounded-lg border border-dashed border-ldvh-border bg-ldvh-panel px-4 py-8 text-center">
          <p className="ldvh-body-muted">{t('diagnostics.loadFailed')}</p>
          <p className={`ldvh-meta ${LDVH_ERROR_TEXT_CLASS}`}>{error}</p>
        </div>
      ) : !gate ? (
        <div className="flex justify-center py-10">
          <div className="ldvh-spinner" />
        </div>
      ) : (
        <>
          <GateTracePanel report={gate} correlation={correlation} onFilter={setCorrelation} t={t} />
          <GatePanel
            report={gate}
            sourceFilter={sourceFilter}
            onSelectSource={setSourceFilter}
            selectedTool={selectedTool}
            onSelectTool={setSelectedTool}
            failureMode={failureMode}
            onChangeFailureMode={(mode) => {
              setHasManualFailureMode(true);
              setFailureMode(mode);
            }}
            t={t}
          />
        </>
      )}
    </div>
  );
}
