import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Check,
  ChevronRight,
  Copy,
  Eye,
  GitCommitHorizontal,
  ShieldAlert,
} from 'lucide-react';
import { HELP_ICONS, HELP_TAB_ICONS, NAV_ICONS, ObjectTypeIcon } from '@/components/SemanticIcon';
import { getTypeLabel, type LocaleKey } from '@/i18n/locales';
import { getCategoryColor } from '@/utils/categoryColors';
import { copyText } from '@/utils/clipboard';
import { useI18n } from '@/i18n/context';

const TABS = [
  { id: 'overview', icon: 'overview', label: 'help.tab.overview' },
  { id: 'workflow', icon: 'workflow', label: 'help.tab.workflow' },
  { id: 'reference', icon: 'reference', label: 'help.tab.reference' },
] as const;

type TabId = (typeof TABS)[number]['id'];

const LOOP_STEPS: { num: string; title: LocaleKey; body: LocaleKey }[] = [
  { num: '1', title: 'help.overview.loop.step1.title', body: 'help.overview.loop.step1.body' },
  { num: '2', title: 'help.overview.loop.step2.title', body: 'help.overview.loop.step2.body' },
  { num: '3', title: 'help.overview.loop.step3.title', body: 'help.overview.loop.step3.body' },
  { num: '4', title: 'help.overview.loop.step4.title', body: 'help.overview.loop.step4.body' },
];

const FACT_CARDS: {
  type: 'goal' | 'intent' | 'norm' | 'pitfall';
  enName: string;
  to: string;
  path: string;
  desc: LocaleKey;
}[] = [
  { type: 'goal', enName: 'Goal', to: '/goal', path: 'ldvh-base/goal.md', desc: 'help.overview.fact.goal.desc' },
  { type: 'intent', enName: 'Intent', to: '/', path: 'ldvh-base/intents/', desc: 'help.overview.fact.intent.desc' },
  { type: 'norm', enName: 'Norm', to: '/objects/norm', path: 'ldvh-base/norms/', desc: 'help.overview.fact.norm.desc' },
  { type: 'pitfall', enName: 'Pitfall', to: '/objects/pitfall', path: 'ldvh-base/pitfalls/', desc: 'help.overview.fact.pitfall.desc' },
];

const SETUP_STEPS: {
  key: string;
  title: LocaleKey;
  body: LocaleKey;
  cta: LocaleKey;
  to: string;
}[] = [
  { key: 's1', title: 'help.overview.setup.s1.title', body: 'help.overview.setup.s1.body', cta: 'help.overview.setup.s1.cta', to: '/settings' },
  { key: 's2', title: 'help.overview.setup.s2.title', body: 'help.overview.setup.s2.body', cta: 'help.overview.setup.s2.cta', to: '/goal' },
  { key: 's3', title: 'help.overview.setup.s3.title', body: 'help.overview.setup.s3.body', cta: 'help.overview.setup.s3.cta', to: '/diagnostics' },
];

const WORKFLOW_PROMPTS: { key: string; label: LocaleKey; text: LocaleKey }[] = [
  { key: 'p1', label: 'help.workflow.prompt1.label', text: 'help.workflow.prompt1.text' },
  { key: 'p2', label: 'help.workflow.prompt2.label', text: 'help.workflow.prompt2.text' },
  { key: 'p3', label: 'help.workflow.prompt3.label', text: 'help.workflow.prompt3.text' },
  { key: 'p4', label: 'help.workflow.prompt4.label', text: 'help.workflow.prompt4.text' },
];

const HUMAN_GATE_RULES: LocaleKey[] = [
  'help.workflow.gate.1',
  'help.workflow.gate.2',
  'help.workflow.gate.3',
  'help.workflow.gate.4',
  'help.workflow.gate.5',
];

const DASHBOARD_PAGES: {
  to: string;
  labelKey: LocaleKey;
  descKey: LocaleKey;
  kind: 'object' | 'nav';
  iconKey: string;
}[] = [
  { to: '/', labelKey: 'nav.intentBoard', descKey: 'help.reference.page.intent.desc', kind: 'object', iconKey: 'intent' },
  { to: '/objects/norm', labelKey: 'nav.normsAndGoal', descKey: 'help.reference.page.norm.desc', kind: 'object', iconKey: 'norm' },
  { to: '/objects/pitfall', labelKey: 'nav.pitfalls', descKey: 'help.reference.page.pitfall.desc', kind: 'object', iconKey: 'pitfall' },
  { to: '/project-files', labelKey: 'nav.projectFiles', descKey: 'help.reference.page.files.desc', kind: 'nav', iconKey: 'projectFiles' },
  { to: '/changes', labelKey: 'nav.changes', descKey: 'help.reference.page.changes.desc', kind: 'nav', iconKey: 'changes' },
  { to: '/changelog', labelKey: 'nav.changelog', descKey: 'help.reference.page.commits.desc', kind: 'object', iconKey: 'changelog' },
  { to: '/diagnostics', labelKey: 'nav.diagnostics', descKey: 'help.reference.page.diagnostics.desc', kind: 'nav', iconKey: 'diagnostics' },
  { to: '/settings', labelKey: 'nav.settings', descKey: 'help.reference.page.settings.desc', kind: 'nav', iconKey: 'settings' },
];

const HOST_MATRIX: {
  name: string;
  mcp: boolean;
  hook: boolean;
  subagent: boolean;
  uiKey: LocaleKey;
}[] = [
  { name: 'Antigravity', mcp: true, hook: true, subagent: true, uiKey: 'help.reference.host.antigravity.ui' },
  { name: 'Codex', mcp: true, hook: true, subagent: true, uiKey: 'help.reference.host.codex.ui' },
  { name: 'DSH', mcp: true, hook: false, subagent: true, uiKey: 'help.reference.host.dsh.ui' },
];

const QUICK_CHECKS: LocaleKey[] = [
  'help.reference.check1',
  'help.reference.check2',
  'help.reference.check3',
  'help.reference.check4',
];

const FAQ_ITEMS: { key: string; q: LocaleKey; a: LocaleKey }[] = [
  { key: 'faq1', q: 'help.reference.faq1.q', a: 'help.reference.faq1.a' },
  { key: 'faq2', q: 'help.reference.faq2.q', a: 'help.reference.faq2.a' },
  { key: 'faq3', q: 'help.reference.faq3.q', a: 'help.reference.faq3.a' },
  { key: 'faq4', q: 'help.reference.faq4.q', a: 'help.reference.faq4.a' },
];

export default function Help() {
  const { t } = useI18n();
  const [tab, setTab] = useState<TabId>('overview');
  const barRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const bar = barRef.current;
    const panel = contentRef.current;
    if (!bar || !panel) return;
    const barRect = bar.getBoundingClientRect();
    const panelRect = panel.getBoundingClientRect();
    if (panelRect.top >= barRect.bottom - 1) return;
    panel.style.scrollMarginTop = `${bar.offsetHeight}px`;
    panel.scrollIntoView({ block: 'start' });
  }, [tab]);

  return (
    <div className="ldvh-page-frame">
      <div ref={barRef} className="ldvh-page-topbar">
        <div className="ldvh-help-column flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="ldvh-page-title">{t('help.title')}</h1>
            <p className="ldvh-caption">{t('help.subtitle')}</p>
          </div>
          <div className="ldvh-help-index">
            <div className="ldvh-tab-list" role="tablist" aria-label={t('help.tabLabel')}>
              {TABS.map((entry) => {
                const Icon = HELP_TAB_ICONS[entry.icon];
                const active = tab === entry.id;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setTab(entry.id)}
                    className={`ldvh-tab-button ${active ? 'ldvh-tab-button-active' : 'ldvh-tab-button-idle'}`}
                  >
                    <Icon size={13} aria-hidden="true" />
                    <span>{t(entry.label)}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      <div ref={contentRef} className="ldvh-help-column min-w-0 pb-10 pt-5">
        {tab === 'overview' && <OverviewTab />}
        {tab === 'workflow' && <WorkflowTab />}
        {tab === 'reference' && <ReferenceTab />}

        <footer className="mt-8">
          <div className="ldvh-help-scope">
            <HELP_ICONS.info size={14} className="mt-0.5 shrink-0 text-ldvh-text-secondary" aria-hidden="true" />
            <p className="ldvh-caption min-w-0">{t('help.disclaimer')}</p>
          </div>
        </footer>
      </div>
    </div>
  );
}

function SectionHeading({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-7">
      <div className="mb-3 flex min-w-0 items-center gap-3">
        <h2 className="ldvh-section-title shrink-0">{title}</h2>
        <span className="h-px min-w-0 flex-1 bg-ldvh-border" aria-hidden="true" />
      </div>
      {children}
    </section>
  );
}

function OverviewTab() {
  const { t, locale } = useI18n();

  return (
    <div className="min-w-0">
      <header className="ldvh-help-opener">
        <div className="flex items-center gap-2.5">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-ldvh-accent text-white dark:text-ldvh-bg">
            <HELP_TAB_ICONS.overview size={15} aria-hidden="true" />
          </span>
          <h2 className="ldvh-region-title min-w-0">{t('help.overview.heroTitle')}</h2>
        </div>
        <p className="ldvh-body max-w-[46rem]">{t('help.overview.heroLead')}</p>
      </header>

      <SectionHeading title={t('help.overview.loopTitle')}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {LOOP_STEPS.map((step, index) => (
            <div
              key={step.num}
              className="relative flex min-w-0 flex-col rounded-lg border border-ldvh-border bg-ldvh-panel p-3.5"
            >
              <div className="flex items-center gap-2">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-ldvh-accent/15 text-xs font-semibold text-ldvh-accent">
                  {step.num}
                </span>
                <h3 className="ldvh-card-decision-title min-w-0 truncate">{t(step.title)}</h3>
              </div>
              <p className="ldvh-caption mt-2 leading-relaxed">{t(step.body)}</p>
              {index < LOOP_STEPS.length - 1 && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute -right-2.5 top-1/2 hidden -translate-y-1/2 rounded-full border border-ldvh-border bg-ldvh-bg p-0.5 text-ldvh-text-secondary lg:inline-flex"
                >
                  <ArrowRight size={10} />
                </span>
              )}
            </div>
          ))}
        </div>
      </SectionHeading>

      <SectionHeading title={t('help.overview.factsTitle')}>
        <div className="grid gap-3 sm:grid-cols-2">
          {FACT_CARDS.map((card) => {
            const color = getCategoryColor(card.type);
            return (
              <div key={card.type} className="ldvh-object-card-frame justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md"
                        style={{ backgroundColor: `${color}1f` }}
                      >
                        <ObjectTypeIcon type={card.type} size={14} style={{ color }} />
                      </span>
                      <span className="ldvh-card-title">{getTypeLabel(card.type, locale)}</span>
                      <span className="ldvh-meta">{card.enName}</span>
                    </div>
                    <Link
                      to={card.to}
                      className="ldvh-caption inline-flex items-center gap-1 text-ldvh-accent hover:underline"
                    >
                      <span>{t('help.overview.facts.open')}</span>
                      <ArrowRight size={12} aria-hidden="true" />
                    </Link>
                  </div>
                  <p className="ldvh-body mt-2">{t(card.desc)}</p>
                </div>
                <div className="pt-1">
                  <code className="rounded border border-ldvh-border bg-ldvh-bg px-1.5 py-0.5 font-mono text-[11px] text-ldvh-text-secondary">
                    {card.path}
                  </code>
                </div>
              </div>
            );
          })}
        </div>
      </SectionHeading>

      <SectionHeading title={t('help.overview.setupTitle')}>
        <ol className="ldvh-help-sheet">
          {SETUP_STEPS.map((step, index) => (
            <li key={step.key} className="ldvh-help-entry flex min-w-0 items-start gap-3">
              <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-ldvh-accent text-xs font-semibold text-white dark:text-ldvh-bg">
                {index + 1}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="ldvh-card-title">{t(step.title)}</h3>
                  <Link
                    to={step.to}
                    className="ldvh-caption inline-flex items-center gap-1 rounded-md border border-ldvh-border bg-ldvh-bg px-2.5 py-1 text-ldvh-accent transition-colors hover:border-ldvh-accent"
                  >
                    <span>{t(step.cta)}</span>
                    <ArrowRight size={12} aria-hidden="true" />
                  </Link>
                </div>
                <p className="ldvh-body mt-1">{t(step.body)}</p>
              </div>
            </li>
          ))}
        </ol>
      </SectionHeading>
    </div>
  );
}

function WorkflowTab() {
  const { t } = useI18n();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const handleCopy = async (key: string, text: string) => {
    await copyText(text);
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey((curr) => (curr === key ? null : curr));
    }, 1600);
  };

  return (
    <div className="min-w-0">
      <SectionHeading title={t('help.workflow.promptsTitle')}>
        <div className="ldvh-help-sheet">
          {WORKFLOW_PROMPTS.map((item) => {
            const promptText = t(item.text);
            const isCopied = copiedKey === item.key;
            return (
              <div
                key={item.key}
                className="ldvh-help-entry flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 flex-1">
                  <span className="ldvh-caption-strong">{t(item.label)}</span>
                  <p className="ldvh-body mt-0.5 select-all">{promptText}</p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCopy(item.key, promptText)}
                  className={`ldvh-tab-button shrink-0 self-start sm:self-center ${
                    isCopied ? 'ldvh-tab-button-active' : 'ldvh-tab-button-idle bg-ldvh-bg'
                  }`}
                >
                  {isCopied ? <Check size={12} /> : <Copy size={12} />}
                  <span>{isCopied ? t('help.workflow.copied') : t('help.workflow.copy')}</span>
                </button>
              </div>
            );
          })}
        </div>
      </SectionHeading>

      <SectionHeading title={t('help.workflow.gateTitle')}>
        <p className="ldvh-body mb-3">{t('help.workflow.gateLead')}</p>
        <ul className="ldvh-help-sheet">
          {HUMAN_GATE_RULES.map((ruleKey) => (
            <li key={ruleKey} className="ldvh-help-entry flex items-center gap-2.5">
              <ShieldAlert size={15} className="shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
              <span className="ldvh-body">{t(ruleKey)}</span>
            </li>
          ))}
        </ul>
      </SectionHeading>

      <div className="mt-7 grid gap-4 md:grid-cols-2">
        <section className="rounded-lg border border-ldvh-border bg-ldvh-panel p-4">
          <div className="flex items-center gap-2">
            <GitCommitHorizontal size={16} className="shrink-0 text-ldvh-accent" aria-hidden="true" />
            <h2 className="ldvh-section-title">{t('help.workflow.gitTitle')}</h2>
          </div>
          <p className="ldvh-body mt-2">{t('help.workflow.gitBody')}</p>
          <pre className="mt-3 overflow-x-auto rounded-md border border-ldvh-border bg-ldvh-bg p-3 font-mono text-xs leading-relaxed text-ldvh-text-primary">
            {t('help.workflow.gitExample')}
          </pre>
        </section>

        <section className="rounded-lg border border-ldvh-border bg-ldvh-panel p-4">
          <div className="flex items-center gap-2">
            <Eye size={16} className="shrink-0 text-ldvh-accent" aria-hidden="true" />
            <h2 className="ldvh-section-title">{t('help.workflow.reviewTitle')}</h2>
          </div>
          <p className="ldvh-body mt-2">{t('help.workflow.reviewBody')}</p>
        </section>
      </div>
    </div>
  );
}

function ReferenceTab() {
  const { t } = useI18n();

  return (
    <div className="min-w-0">
      <SectionHeading title={t('help.reference.pagesTitle')}>
        <div className="grid gap-2.5 sm:grid-cols-2">
          {DASHBOARD_PAGES.map((page) => {
            const NavIcon = page.kind === 'nav' ? NAV_ICONS[page.iconKey] : null;
            return (
              <div
                key={page.to}
                className="flex min-w-0 items-start gap-3 rounded-lg border border-ldvh-border bg-ldvh-panel p-3"
              >
                <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-ldvh-bg text-ldvh-text-secondary">
                  {page.kind === 'object' ? (
                    <ObjectTypeIcon type={page.iconKey} size={14} style={{ color: getCategoryColor(page.iconKey) }} />
                  ) : (
                    NavIcon && <NavIcon size={14} aria-hidden="true" />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="ldvh-card-decision-title">{t(page.labelKey)}</span>
                    <Link
                      to={page.to}
                      className="ldvh-caption inline-flex shrink-0 items-center gap-1 text-ldvh-accent hover:underline"
                    >
                      <span>{t('help.reference.go')}</span>
                      <ArrowRight size={12} aria-hidden="true" />
                    </Link>
                  </div>
                  <p className="ldvh-caption mt-1">{t(page.descKey)}</p>
                </div>
              </div>
            );
          })}
        </div>
      </SectionHeading>

      <SectionHeading title={t('help.reference.hostsTitle')}>
        <div className="ldvh-help-sheet overflow-x-auto">
          <table className="w-full min-w-[30rem] border-collapse text-left">
            <thead>
              <tr className="border-b border-ldvh-border bg-ldvh-bg/60">
                <th className="ldvh-caption-strong px-4 py-2">{t('help.reference.hostCol.name')}</th>
                <th className="ldvh-caption-strong px-3 py-2 text-center">{t('help.reference.hostCol.mcp')}</th>
                <th className="ldvh-caption-strong px-3 py-2 text-center">{t('help.reference.hostCol.hook')}</th>
                <th className="ldvh-caption-strong px-3 py-2 text-center">{t('help.reference.hostCol.subagent')}</th>
                <th className="ldvh-caption-strong px-4 py-2">{t('help.reference.hostCol.ui')}</th>
              </tr>
            </thead>
            <tbody>
              {HOST_MATRIX.map((row) => (
                <tr key={row.name} className="border-t border-ldvh-border/75">
                  <td className="ldvh-card-decision-title px-4 py-2">{row.name}</td>
                  <td className="ldvh-body px-3 py-2 text-center">{row.mcp ? '✓' : '—'}</td>
                  <td className="ldvh-body px-3 py-2 text-center">{row.hook ? '✓' : '—'}</td>
                  <td className="ldvh-body px-3 py-2 text-center">{row.subagent ? '✓' : '—'}</td>
                  <td className="ldvh-body px-4 py-2">{t(row.uiKey)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="ldvh-caption mt-2.5">{t('help.reference.sharedNote')}</p>
      </SectionHeading>

      <SectionHeading title={t('help.reference.verifyTitle')}>
        <ul className="ldvh-help-sheet">
          {QUICK_CHECKS.map((key) => (
            <li key={key} className="ldvh-help-entry flex items-start gap-2.5">
              <Check size={14} className="mt-1 shrink-0 text-ldvh-accent" aria-hidden="true" />
              <span className="ldvh-body">{t(key)}</span>
            </li>
          ))}
        </ul>
      </SectionHeading>

      <SectionHeading title={t('help.reference.faqTitle')}>
        <div className="ldvh-help-sheet">
          {FAQ_ITEMS.map((item) => (
            <details key={item.key} className="ldvh-help-faq ldvh-help-entry group">
              <summary className="flex cursor-pointer items-center justify-between gap-2 select-none">
                <span className="ldvh-card-decision-title">{t(item.q)}</span>
                <ChevronRight
                  size={15}
                  className="ldvh-help-faq-chevron shrink-0 text-ldvh-text-secondary transition-transform"
                  aria-hidden="true"
                />
              </summary>
              <p className="ldvh-body mt-2 text-ldvh-text-secondary">{t(item.a)}</p>
            </details>
          ))}
        </div>
      </SectionHeading>
    </div>
  );
}
