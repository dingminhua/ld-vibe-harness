import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ChevronRight } from 'lucide-react';
import PageHeader from '@/components/PageHeader';
import { useI18n } from '@/i18n/context';
import {
  fetchGateReport,
  type GateReport,
} from '@/utils/api';
import { LDVH_ERROR_TEXT_CLASS, LDVH_WARN_TITLE_CLASS } from '@/utils/semanticColors';
import type { LocaleKey } from '@/i18n/locales';

type Tab = 'gate';

type Translation = (key: LocaleKey, params?: Record<string, string>) => string;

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
  completed: 'diagnostics.status.completed',
  unknown: 'diagnostics.status.unknown',
  partial: 'diagnostics.status.partial',
  unavailable: 'diagnostics.status.unavailable',
  execution_error: 'diagnostics.status.executionError',
} as const satisfies Record<string, LocaleKey>;

function categoryLabel(t: Translation, category: string): string {
  const key = (CATEGORY_LABEL_KEYS as Record<string, LocaleKey | undefined>)[category];
  return key ? t(key) : category;
}

function statusLabel(t: Translation, status: string): string {
  const key = (STATUS_LABEL_KEYS as Record<string, LocaleKey | undefined>)[status];
  return key ? t(key) : status;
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

function ShareBar({ value, total }: { value: number; total: number }) {
  const percent = total > 0 ? Math.round((value / total) * 100) : 0;
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-ldvh-border">
      <div className="h-full rounded-full bg-ldvh-accent" style={{ width: `${percent}%` }} />
    </div>
  );
}

function MetricCard({ label, value, hint, tone, wrap }: { label: string; value: string; hint?: string; tone?: 'error' | 'warning'; wrap?: boolean }) {
  const toneClass = tone === 'error' ? LDVH_ERROR_TEXT_CLASS : tone === 'warning' ? LDVH_WARN_TITLE_CLASS : 'text-ldvh-text-primary';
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

function ScopeNotice({ limits, generatedAt, cachedAt, t }: { limits: string[]; generatedAt?: string; cachedAt?: string; t?: Translation }) {
  if (limits.length === 0 && !generatedAt) return null;
  return (
    <div className="rounded-lg border border-ldvh-border bg-ldvh-panel p-3">
      <div className="flex items-start gap-2">
        <AlertTriangle size={15} className={`mt-0.5 shrink-0 ${LDVH_WARN_TITLE_CLASS}`} />
        <div className="min-w-0">
          <p className="ldvh-meta font-medium text-ldvh-text-primary">scope</p>
          {generatedAt && t ? (
            <p className="ldvh-meta-muted mt-1">
              {cachedAt
                ? t('diagnostics.gate.cachedAt', { at: formatTime(cachedAt) })
                : t('diagnostics.gate.freshAt', { at: formatTime(generatedAt) })}
            </p>
          ) : null}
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

function GatePanel({ report, t }: { report: GateReport; t: Translation }) {
  const failureRate = report.totals.calls > 0 ? Math.round((report.totals.failed / report.totals.calls) * 100) : 0;
  const worstTool = report.byTool.find((row) => row.failed > 0);
  return (
    <div className="flex flex-col gap-4">
      <div className="ldvh-metric-grid">
        <MetricCard label={t('diagnostics.gate.calls')} value={String(report.totals.calls)} />
        <MetricCard
          label={t('diagnostics.gate.failed')}
          value={String(report.totals.failed)}
          hint={t('diagnostics.gate.failureRate', { rate: String(failureRate) })}
          tone={report.totals.failed > 0 ? 'error' : undefined}
        />
        <MetricCard
          label={t('diagnostics.gate.worstTool')}
          value={worstTool ? worstTool.tool : '—'}
          hint={worstTool ? `${worstTool.failed}/${worstTool.calls}` : undefined}
          tone="warning"
          wrap
        />
        <MetricCard label={t('diagnostics.gate.sessions')} value={String(report.scope.sessionsScanned ?? 0)} />
      </div>

      <ScopeNotice
        limits={report.scope.limits ?? []}
        generatedAt={report.generatedAt}
        cachedAt={report.scope.cachedAt}
        t={t}
      />

      { }
      <section className="rounded-lg border border-ldvh-border bg-ldvh-panel p-3">
        <h2 className="ldvh-card-title">{t('diagnostics.gate.byStatus')}</h2>
        <p className="ldvh-meta mt-1 text-ldvh-text-secondary">{t('diagnostics.gate.byStatusHint')}</p>
        <div className="mt-3 flex flex-col gap-2">
          {(report.byStatus ?? []).length === 0 ? (
            <p className="ldvh-body-muted">{t('diagnostics.gate.empty')}</p>
          ) : (report.byStatus ?? []).map((row) => (
            <div key={row.status} className="grid grid-cols-[minmax(0,10rem)_1fr_2.5rem] items-center gap-2">
              <span className="ldvh-meta truncate text-ldvh-text-primary">{statusLabel(t, row.status)}</span>
              <ShareBar value={row.count} total={report.totals.calls} />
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
            <div key={row.category} className="grid grid-cols-[minmax(0,10rem)_1fr_2.5rem] items-center gap-2">
              <span className="ldvh-meta truncate text-ldvh-text-primary">{categoryLabel(t, row.category)}</span>
              <ShareBar value={row.count} total={report.totals.failed} />
              <span className="ldvh-meta font-mono text-right text-ldvh-text-secondary">{row.count}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-lg border border-ldvh-border bg-ldvh-panel p-3">
        <h2 className="ldvh-card-title">{t('diagnostics.gate.byTool')}</h2>
        <table className="mt-2 w-full table-fixed text-left">
          <thead>
            <tr className="ldvh-meta-muted border-b border-ldvh-border">
              <th className="w-[55%] py-1 font-normal">{t('diagnostics.gate.toolColumn')}</th>
              <th className="w-[20%] py-1 text-right font-normal">{t('diagnostics.gate.calls')}</th>
              <th className="w-[25%] py-1 text-right font-normal">{t('diagnostics.gate.failed')}</th>
            </tr>
          </thead>
          <tbody>
            {report.byTool.map((row) => (
              <tr key={row.tool} className="border-b border-ldvh-border/50 last:border-0">
                <td className="font-mono truncate py-1.5 text-[12px] text-ldvh-text-primary">{row.tool}</td>
                <td className="font-mono py-1.5 text-right text-[12px] text-ldvh-text-secondary">{row.calls}</td>
                <td className={`font-mono py-1.5 text-right text-[12px] ${row.failed > 0 ? LDVH_ERROR_TEXT_CLASS : 'text-ldvh-text-secondary'}`}>
                  {row.failed}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="rounded-lg border border-ldvh-border bg-ldvh-panel p-3">
        <h2 className="ldvh-card-title">{t('diagnostics.gate.recentFailures')}</h2>
        <div className="mt-2 flex flex-col">
          {report.recentFailures.length === 0 ? (
            <p className="ldvh-body-muted py-2">{t('diagnostics.gate.empty')}</p>
          ) : report.recentFailures.map((row, index) => (
            <details key={`${row.at ?? 'na'}-${row.tool}-${index}`} className="border-b border-ldvh-border/50 py-1.5 last:border-0">
              <summary className="flex cursor-pointer list-none items-center gap-2">
                <ChevronRight size={12} className="shrink-0 text-ldvh-text-secondary" />
                <span className="font-mono w-[5.5rem] shrink-0 text-[11px] text-ldvh-text-secondary">{formatTime(row.at)}</span>
                <span className="font-mono min-w-0 flex-1 truncate text-[12px] text-ldvh-text-primary">{row.tool}</span>
                <span className={`ldvh-chip-sm shrink-0 ${LDVH_ERROR_TEXT_CLASS}`}>{statusLabel(t, row.status)}</span>
              </summary>
              <pre className="font-mono mt-1.5 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded bg-ldvh-bg p-2 text-[11px] text-ldvh-text-secondary">
                {row.detail || '—'}
              </pre>
            </details>
          ))}
        </div>
      </section>
    </div>
  );
}

export default function Diagnostics() {
  const { t } = useI18n();
  const [tab, setTab] = useState<Tab>('gate');
  const [gate, setGate] = useState<GateReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    fetchGateReport()
      .then((result) => {
        if (!cancelled) setGate(result);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [tab]);

  const current = gate;
  const tabs = useMemo(() => ([
    { key: 'gate' as Tab, label: t('diagnostics.tab.gate') },
  ]), [t]);

  return (
    <div className="ldvh-page-frame">
      <div className="ldvh-page-topbar mb-4">
        <PageHeader>
          <div className="flex flex-wrap items-center gap-2">
            <div className="ldvh-tab-list">
              {tabs.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setTab(item.key)}
                  className={`ldvh-tab-button ${tab === item.key ? 'ldvh-tab-button-active' : 'ldvh-tab-button-idle'}`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        </PageHeader>
      </div>

      {error ? (
        <div className="rounded-lg border border-dashed border-ldvh-border bg-ldvh-panel px-4 py-8 text-center">
          <p className="ldvh-body-muted">{t('diagnostics.loadFailed')}</p>
          <p className={`ldvh-meta ${LDVH_ERROR_TEXT_CLASS}`}>{error}</p>
        </div>
      ) : !current ? (
        <div className="flex justify-center py-10">
          <div className="ldvh-spinner" />
        </div>
      ) : tab === 'gate' && gate ? (
        <GatePanel report={gate} t={t} />
      ) : null}
    </div>
  );
}
