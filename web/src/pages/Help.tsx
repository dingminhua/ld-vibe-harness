import { Fragment, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  GitCommitHorizontal,
  Globe,
  MonitorSmartphone,
  ShieldAlert,
} from 'lucide-react';
import PageHeader from '@/components/PageHeader';
import { HELP_ICONS, HELP_TAB_ICONS, NAV_ICONS, ObjectTypeIcon, SYSTEM_ICONS } from '@/components/SemanticIcon';
import { getTypeLabel, type LocaleKey } from '@/i18n/locales';
import { getCategoryColor } from '@/utils/categoryColors';
import { copyText } from '@/utils/clipboard';
import { useI18n } from '@/i18n/context';

const TABS = [
  { id: 'quickstart', icon: 'quickstart', label: 'help.tab.quickstart', title: 'help.panel.quickstart.title', lead: 'help.quickstart.lead' },
  { id: 'facts', icon: 'facts', label: 'help.tab.facts', title: 'help.panel.facts.title', lead: 'help.facts.lead' },
  { id: 'guards', icon: 'guards', label: 'help.tab.guards', title: 'help.panel.guards.title', lead: 'help.guards.lead' },
  { id: 'workspace', icon: 'workspace', label: 'help.tab.workspace', title: 'help.panel.workspace.title', lead: 'help.workspace.lead' },
  { id: 'verify', icon: 'verify', label: 'help.tab.verify', title: 'help.panel.verify.title', lead: 'help.verify.lead' },
] as const;

type TabId = (typeof TABS)[number]['id'];

const QUICKSTART_STEPS: {
  key: string;
  title: LocaleKey;
  body: LocaleKey;
  cta: LocaleKey;
  to: string;
}[] = [
  { key: 'step1', title: 'help.quickstart.step1.title', body: 'help.quickstart.step1.body', cta: 'help.quickstart.step1.cta', to: '/settings' },
  { key: 'step2', title: 'help.quickstart.step2.title', body: 'help.quickstart.step2.body', cta: 'help.quickstart.step2.cta', to: '/goal' },
  { key: 'step3', title: 'help.quickstart.step3.title', body: 'help.quickstart.step3.body', cta: 'help.quickstart.step3.cta', to: '/diagnostics' },
];

const QUICKSTART_PROMPTS: { key: string; label: LocaleKey; text: LocaleKey }[] = [
  { key: 'p1', label: 'help.quickstart.prompt1.label', text: 'help.quickstart.prompt1.text' },
  { key: 'p2', label: 'help.quickstart.prompt2.label', text: 'help.quickstart.prompt2.text' },
  { key: 'p3', label: 'help.quickstart.prompt3.label', text: 'help.quickstart.prompt3.text' },
  { key: 'p4', label: 'help.quickstart.prompt4.label', text: 'help.quickstart.prompt4.text' },
  { key: 'p5', label: 'help.quickstart.prompt5.label', text: 'help.quickstart.prompt5.text' },
];

const FACT_TYPES: {
  type: string;
  to: string;
  path: string;
  what: LocaleKey;
  when: LocaleKey;
  look: LocaleKey;
}[] = [
  { type: 'goal', to: '/goal', path: 'ldvh-base/goal.md', what: 'help.facts.goal.what', when: 'help.facts.goal.when', look: 'help.facts.goal.look' },
  { type: 'milestone', to: '/objects/milestone', path: 'ldvh-base/milestones/', what: 'help.facts.milestone.what', when: 'help.facts.milestone.when', look: 'help.facts.milestone.look' },
  { type: 'intent', to: '/objects/intent', path: 'ldvh-base/intents/', what: 'help.facts.intent.what', when: 'help.facts.intent.when', look: 'help.facts.intent.look' },
  { type: 'norm', to: '/objects/norm', path: 'ldvh-base/norms/', what: 'help.facts.norm.what', when: 'help.facts.norm.when', look: 'help.facts.norm.look' },
  { type: 'report', to: '/objects/report', path: 'ldvh-base/reports/', what: 'help.facts.report.what', when: 'help.facts.report.when', look: 'help.facts.report.look' },
  { type: 'pitfall', to: '/objects/pitfall', path: 'ldvh-base/pitfalls/', what: 'help.facts.pitfall.what', when: 'help.facts.pitfall.when', look: 'help.facts.pitfall.look' },
  { type: 'friction', to: '/objects/friction', path: 'ldvh-base/frictions/', what: 'help.facts.friction.what', when: 'help.facts.friction.when', look: 'help.facts.friction.look' },
];

const SYSTEMS: {
  key: string;
  icon: string;
  title: LocaleKey;
  duty: LocaleKey;
  mechanism: LocaleKey;
  limit: LocaleKey;
  objects: { to: string; type: string }[];
}[] = [
  {
    key: 'goalPlanning',
    icon: 'goalPlanning',
    title: 'help.systems.goalPlanning.title',
    duty: 'help.systems.goalPlanning.duty',
    mechanism: 'help.systems.goalPlanning.mechanism',
    limit: 'help.systems.goalPlanning.limit',
    objects: [{ to: '/goal', type: 'goal' }, { to: '/objects/milestone', type: 'milestone' }],
  },
  {
    key: 'intentRecord',
    icon: 'intentRecord',
    title: 'help.systems.intentRecord.title',
    duty: 'help.systems.intentRecord.duty',
    mechanism: 'help.systems.intentRecord.mechanism',
    limit: 'help.systems.intentRecord.limit',
    objects: [{ to: '/objects/intent', type: 'intent' }],
  },
  {
    key: 'dualRecall',
    icon: 'dualRecall',
    title: 'help.systems.dualRecall.title',
    duty: 'help.systems.dualRecall.duty',
    mechanism: 'help.systems.dualRecall.mechanism',
    limit: 'help.systems.dualRecall.limit',
    objects: [],
  },
  {
    key: 'workOrder',
    icon: 'workOrder',
    title: 'help.systems.workOrder.title',
    duty: 'help.systems.workOrder.duty',
    mechanism: 'help.systems.workOrder.mechanism',
    limit: 'help.systems.workOrder.limit',
    objects: [],
  },
  {
    key: 'researchAbsorb',
    icon: 'researchAbsorb',
    title: 'help.systems.researchAbsorb.title',
    duty: 'help.systems.researchAbsorb.duty',
    mechanism: 'help.systems.researchAbsorb.mechanism',
    limit: 'help.systems.researchAbsorb.limit',
    objects: [{ to: '/objects/report', type: 'report' }],
  },
  {
    key: 'experience',
    icon: 'experience',
    title: 'help.systems.experience.title',
    duty: 'help.systems.experience.duty',
    mechanism: 'help.systems.experience.mechanism',
    limit: 'help.systems.experience.limit',
    objects: [{ to: '/objects/pitfall', type: 'pitfall' }],
  },
  {
    key: 'friction',
    icon: 'friction',
    title: 'help.systems.friction.title',
    duty: 'help.systems.friction.duty',
    mechanism: 'help.systems.friction.mechanism',
    limit: 'help.systems.friction.limit',
    objects: [{ to: '/objects/friction', type: 'friction' }],
  },
];

const DEFENSE_LAYERS: { key: string; title: LocaleKey; body: LocaleKey }[] = [
  { key: 'l1', title: 'help.guards.layer1.title', body: 'help.guards.layer1.body' },
  { key: 'l2', title: 'help.guards.layer2.title', body: 'help.guards.layer2.body' },
  { key: 'l3', title: 'help.guards.layer3.title', body: 'help.guards.layer3.body' },
  { key: 'l4', title: 'help.guards.layer4.title', body: 'help.guards.layer4.body' },
];

const HUMAN_GATES: LocaleKey[] = [
  'help.guards.gate.1',
  'help.guards.gate.2',
  'help.guards.gate.3',
  'help.guards.gate.4',
  'help.guards.gate.5',
];

const TRUST_LAYERS: {
  key: string;
  title: LocaleKey;
  hint: LocaleKey;
  body: LocaleKey;
  markClass: string;
  hintClass: string;
}[] = [
  {
    key: 'confirmed',
    title: 'help.trust.layers.confirmed.title',
    hint: 'help.trust.layers.confirmed.hint',
    body: 'help.trust.layers.confirmed.body',
    markClass: 'bg-ldvh-accent',
    hintClass: 'text-ldvh-accent',
  },
  {
    key: 'unconfirmed',
    title: 'help.trust.layers.unconfirmed.title',
    hint: 'help.trust.layers.unconfirmed.hint',
    body: 'help.trust.layers.unconfirmed.body',
    markClass: 'border border-ldvh-text-secondary/70 bg-transparent',
    hintClass: 'text-ldvh-text-secondary',
  },
  {
    key: 'residual',
    title: 'help.trust.layers.residual.title',
    hint: 'help.trust.layers.residual.hint',
    body: 'help.trust.layers.residual.body',
    markClass: 'border border-dashed border-amber-600 bg-amber-500/10 dark:border-amber-400',
    hintClass: 'text-amber-700 dark:text-amber-300',
  },
];

const NOT_PROOF_ITEMS: LocaleKey[] = [
  'help.trust.notproof.1',
  'help.trust.notproof.2',
  'help.trust.notproof.3',
  'help.trust.notproof.4',
  'help.trust.notproof.5',
  'help.trust.notproof.6',
  'help.trust.notproof.7',
];

const STOP_ITEMS: LocaleKey[] = [
  'help.gates.stop.1',
  'help.gates.stop.2',
  'help.gates.stop.3',
  'help.gates.stop.4',
  'help.gates.stop.5',
];

const WORKSPACE_ENTRIES: { icon: string; to: string; title: LocaleKey; body: LocaleKey }[] = [
  { icon: 'cognition', to: '/', title: 'help.entries.focus.title', body: 'help.entries.focus.body' },
  { icon: 'projectFiles', to: '/project-files', title: 'help.entries.directory.title', body: 'help.entries.directory.body' },
  { icon: 'changes', to: '/changes', title: 'help.entries.changes.title', body: 'help.entries.changes.body' },
  { icon: 'changelog', to: '/changelog', title: 'help.entries.commits.title', body: 'help.entries.commits.body' },
  { icon: 'diagnostics', to: '/diagnostics', title: 'help.entries.diagnostics.title', body: 'help.entries.diagnostics.body' },
  { icon: 'federation', to: '/federation', title: 'help.entries.federation.title', body: 'help.entries.federation.body' },
  { icon: 'settings', to: '/settings', title: 'help.entries.settings.title', body: 'help.entries.settings.body' },
];

const HOST_MATRIX: {
  name: string;
  mcp: boolean;
  hook: boolean;
  subagent: boolean;
  uiKey: LocaleKey;
}[] = [
  { name: 'Antigravity', mcp: true, hook: true, subagent: true, uiKey: 'help.workspace.host.antigravity.ui' },
  { name: 'Codex', mcp: true, hook: false, subagent: false, uiKey: 'help.workspace.host.codex.ui' },
  { name: 'DSH', mcp: true, hook: false, subagent: true, uiKey: 'help.workspace.host.dsh.ui' },
  { name: 'Claude Code', mcp: true, hook: false, subagent: false, uiKey: 'help.workspace.host.claude.ui' },
];

const VERIFY_CHECKS: {
  key: string;
  title: LocaleKey;
  body: LocaleKey;
  cta?: LocaleKey;
  to?: string;
}[] = [
  { key: 'c1', title: 'help.verify.check1.title', body: 'help.verify.check1.body' },
  { key: 'c2', title: 'help.verify.check2.title', body: 'help.verify.check2.body' },
  { key: 'c3', title: 'help.verify.check3.title', body: 'help.verify.check3.body', cta: 'help.verify.check3.cta', to: '/diagnostics' },
  { key: 'c4', title: 'help.verify.check4.title', body: 'help.verify.check4.body' },
  { key: 'c5', title: 'help.verify.check5.title', body: 'help.verify.check5.body', cta: 'help.verify.check5.cta', to: '/settings' },
];

const VERIFY_FAQS: { key: string; q: LocaleKey; a: LocaleKey }[] = [
  { key: 'f1', q: 'help.verify.faq1.q', a: 'help.verify.faq1.a' },
  { key: 'f2', q: 'help.verify.faq2.q', a: 'help.verify.faq2.a' },
  { key: 'f3', q: 'help.verify.faq3.q', a: 'help.verify.faq3.a' },
  { key: 'f4', q: 'help.verify.faq4.q', a: 'help.verify.faq4.a' },
];

export default function Help() {
  const { t } = useI18n();
  const [tab, setTab] = useState<TabId>('quickstart');
  const barRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const bar = barRef.current;
    const panel = panelRef.current;
    if (!bar || !panel) return;
    const barRect = bar.getBoundingClientRect();
    const panelRect = panel.getBoundingClientRect();
    if (panelRect.top >= barRect.bottom - 1) return;
    panel.style.scrollMarginTop = `${bar.offsetHeight}px`;
    panel.scrollIntoView({ block: 'start' });
  }, [tab]);

  const current = TABS.find((entry) => entry.id === tab) ?? TABS[0];
  const ChapterIcon = HELP_TAB_ICONS[current.icon];

  return (
    <div className="ldvh-page-frame">
      <div className="ldvh-help-column">
        <div className="ldvh-page-toolbar min-w-0 shrink-0">
          <PageHeader title={t('help.title')} subtitle={t('help.subtitle')} compact />
        </div>
      </div>

      <div ref={barRef} className="sticky top-0 z-20 -mx-6 mt-3 border-b border-ldvh-border bg-ldvh-bg/95 px-6 py-2.5 backdrop-blur">
        <div className="ldvh-help-column ldvh-help-index">
          <div className="ldvh-tab-list" aria-label={t('help.tabLabel')}>
            {TABS.map((entry) => {
              const Icon = HELP_TAB_ICONS[entry.icon];
              return (
                <button
                  key={entry.id}
                  type="button"
                  aria-pressed={tab === entry.id}
                  onClick={() => setTab(entry.id)}
                  className={`ldvh-tab-button ${tab === entry.id ? 'ldvh-tab-button-active' : 'ldvh-tab-button-idle'}`}
                >
                  <Icon size={13} aria-hidden="true" />
                  {t(entry.label)}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <article ref={panelRef} className="ldvh-help-column min-w-0 pb-10">
        <header className="ldvh-help-opener mt-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-ldvh-accent text-white dark:text-ldvh-bg">
              <ChapterIcon size={15} aria-hidden="true" />
            </span>
            <h2 className="ldvh-region-title min-w-0">{t(current.title)}</h2>
          </div>
          <p className="ldvh-body max-w-[44rem]">{t(current.lead)}</p>
        </header>

        {tab === 'quickstart' && <QuickStartChapter />}
        {tab === 'facts' && <FactsChapter />}
        {tab === 'guards' && <GuardsChapter />}
        {tab === 'workspace' && <WorkspaceChapter />}
        {tab === 'verify' && <VerifyChapter />}

        <ChapterFooter tab={tab} onJump={setTab} />

        <div className="mt-6">
          <div data-presentation="notice" className="ldvh-help-scope">
            <span className="flex h-5 w-4 shrink-0 items-center justify-center text-ldvh-text-secondary">
              <HELP_ICONS.info size={14} aria-hidden="true" />
            </span>
            <p className="ldvh-caption min-w-0">{t('help.disclaimer')}</p>
          </div>
        </div>
      </article>
    </div>
  );
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="mt-8">
      <div className="flex min-w-0 items-center gap-3">
        <p className="ldvh-section-title">{label}</p>
        <span className="h-px min-w-0 flex-1 bg-ldvh-text-secondary/30" aria-hidden="true" />
      </div>
      <div className="mt-4">{children}</div>
    </section>
  );
}

function ChapterFooter({ tab, onJump }: { tab: TabId; onJump: (id: TabId) => void }) {
  const { t } = useI18n();
  const index = TABS.findIndex((entry) => entry.id === tab);
  const prev = index > 0 ? TABS[index - 1] : null;
  const next = index < TABS.length - 1 ? TABS[index + 1] : null;
  return (
    <div className="ldvh-help-chapter-foot">
      {prev ? (
        <button
          type="button"
          onClick={() => onJump(prev.id)}
          className="ldvh-body inline-flex min-w-0 items-center gap-1.5 rounded-sm text-ldvh-text-secondary transition-colors hover:text-ldvh-accent"
        >
          <ArrowLeft size={14} className="shrink-0" aria-hidden="true" />
          <span className="truncate">{t('help.prevChapter')}: {t(prev.label)}</span>
        </button>
      ) : <span />}
      {next ? (
        <button
          type="button"
          onClick={() => onJump(next.id)}
          className="ldvh-body inline-flex min-w-0 items-center gap-1.5 rounded-sm text-ldvh-accent transition-colors hover:underline"
        >
          <span className="truncate">{t('help.nextChapter')}: {t(next.label)}</span>
          <ArrowRight size={14} className="shrink-0" aria-hidden="true" />
        </button>
      ) : <span />}
    </div>
  );
}

function TypeLink({ to, type }: { to: string; type: string }) {
  const { locale } = useI18n();
  return (
    <Link
      to={to}
      className="ldvh-body inline-flex min-w-0 items-center gap-1.5 rounded-sm transition-colors hover:text-ldvh-accent"
    >
      <ObjectTypeIcon type={type} size={13} style={{ color: getCategoryColor(type) }} />
      <span className="truncate">{getTypeLabel(type, locale)}</span>
      <ArrowRight size={13} className="shrink-0 text-ldvh-text-secondary/70" aria-hidden="true" />
    </Link>
  );
}

function QuickStartChapter() {
  const { t } = useI18n();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const handleCopy = async (key: string, text: string) => {
    await copyText(text);
    setCopiedKey(key);
    setTimeout(() => {
      setCopiedKey((curr) => (curr === key ? null : curr));
    }, 1800);
  };

  return (
    <div className="min-w-0">
      <Section label={t('help.quickstart.pillarsTitle')}>
        <div className="grid gap-3 md:grid-cols-2">
          <div className="rounded-xl border border-ldvh-accent/35 bg-ldvh-accent/5 p-4">
            <div className="flex items-center gap-2">
              <HELP_ICONS.human size={16} className="text-ldvh-accent" aria-hidden="true" />
              <h3 className="ldvh-card-title">{t('help.quickstart.vibe.title')}</h3>
            </div>
            <p className="ldvh-caption mt-2">{t('help.quickstart.vibe.problem')}</p>
            <p className="ldvh-body mt-2">{t('help.quickstart.vibe.solution')}</p>
          </div>
          <div className="rounded-xl border border-ldvh-border bg-ldvh-panel p-4">
            <div className="flex items-center gap-2">
              <HELP_ICONS.ai size={16} className="text-ldvh-text-secondary" aria-hidden="true" />
              <h3 className="ldvh-card-title">{t('help.quickstart.coding.title')}</h3>
            </div>
            <p className="ldvh-caption mt-2">{t('help.quickstart.coding.problem')}</p>
            <p className="ldvh-body mt-2">{t('help.quickstart.coding.solution')}</p>
          </div>
        </div>
      </Section>

      <Section label={t('help.quickstart.stepsTitle')}>
        <ol className="ldvh-help-sheet">
          {QUICKSTART_STEPS.map((step, index) => (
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
                <p className="ldvh-body mt-1.5 max-w-[44rem]">{t(step.body)}</p>
              </div>
            </li>
          ))}
        </ol>
      </Section>

      <Section label={t('help.quickstart.promptsTitle')}>
        <div className="ldvh-help-sheet">
          {QUICKSTART_PROMPTS.map((item) => {
            const promptText = t(item.text);
            const isCopied = copiedKey === item.key;
            return (
              <div key={item.key} className="ldvh-help-entry flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 flex-1">
                  <span className="ldvh-caption-strong">{t(item.label)}</span>
                  <p className="ldvh-body mt-0.5 select-all">{promptText}</p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCopy(item.key, promptText)}
                  className="ldvh-caption inline-flex shrink-0 items-center gap-1.5 self-start rounded-md border border-ldvh-border bg-ldvh-bg px-2.5 py-1.5 transition-colors hover:border-ldvh-accent hover:text-ldvh-accent sm:self-center"
                >
                  {isCopied ? <Check size={13} className="text-ldvh-accent" /> : <Copy size={13} />}
                  <span>{isCopied ? t('help.quickstart.copied') : t('help.quickstart.copy')}</span>
                </button>
              </div>
            );
          })}
        </div>
      </Section>
    </div>
  );
}

function FactsChapter() {
  const { t, locale } = useI18n();
  return (
    <div className="min-w-0">
      <Section label={t('help.facts.objectsTitle')}>
        <div className="ldvh-help-sheet">
          {FACT_TYPES.map((item) => {
            const color = getCategoryColor(item.type);
            return (
              <article key={item.type} className="ldvh-help-entry">
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md"
                      style={{ backgroundColor: `${color}1f` }}
                    >
                      <ObjectTypeIcon type={item.type} size={15} style={{ color }} />
                    </span>
                    <h3 className="ldvh-card-title">{getTypeLabel(item.type, locale)}</h3>
                    <code className="rounded bg-ldvh-bg px-1.5 py-0.5 font-mono text-[11px] text-ldvh-text-secondary">
                      {item.path}
                    </code>
                  </div>
                  <Link
                    to={item.to}
                    className="ldvh-caption inline-flex items-center gap-1 text-ldvh-accent hover:underline"
                  >
                    <span>{t('help.facts.openLabel')}</span>
                    <ArrowRight size={12} aria-hidden="true" />
                  </Link>
                </div>
                <dl className="ldvh-help-fields">
                  <dt className="ldvh-caption-strong">{t('help.facts.whatLabel')}</dt>
                  <dd className="ldvh-body">{t(item.what)}</dd>
                  <dt className="ldvh-caption-strong">{t('help.facts.whenLabel')}</dt>
                  <dd className="ldvh-body">{t(item.when)}</dd>
                  <dt className="ldvh-caption-strong">{t('help.facts.lookLabel')}</dt>
                  <dd className="ldvh-body">{t(item.look)}</dd>
                </dl>
              </article>
            );
          })}
        </div>
      </Section>

      <Section label={t('help.facts.systemsTitle')}>
        <div className="ldvh-help-sheet">
          {SYSTEMS.map((sys) => {
            const Icon = SYSTEM_ICONS[sys.icon];
            return (
              <article key={sys.key} className="ldvh-help-entry">
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-ldvh-bg text-ldvh-text-secondary">
                      <Icon size={14} aria-hidden="true" />
                    </span>
                    <h3 className="ldvh-card-title">{t(sys.title)}</h3>
                  </div>
                  {sys.objects.length > 0 ? (
                    <div className="flex flex-wrap gap-3">
                      {sys.objects.map((obj) => (
                        <TypeLink key={obj.type} to={obj.to} type={obj.type} />
                      ))}
                    </div>
                  ) : null}
                </div>
                <dl className="ldvh-help-fields">
                  <dt className="ldvh-caption-strong">{t('help.systems.dutyLabel')}</dt>
                  <dd className="ldvh-body">{t(sys.duty)}</dd>
                  <dt className="ldvh-caption-strong">{t('help.systems.mechanismLabel')}</dt>
                  <dd className="ldvh-body">{t(sys.mechanism)}</dd>
                </dl>
                <dl className="ldvh-help-fields ldvh-help-limit">
                  <dt className="ldvh-caption-strong">{t('help.systems.limitLabel')}</dt>
                  <dd className="ldvh-body-muted">{t(sys.limit)}</dd>
                </dl>
              </article>
            );
          })}
        </div>
      </Section>
    </div>
  );
}

function GuardsChapter() {
  const { t } = useI18n();
  return (
    <div className="min-w-0">
      <Section label={t('help.guards.layersTitle')}>
        <div className="grid gap-3 sm:grid-cols-2">
          {DEFENSE_LAYERS.map((layer) => (
            <div key={layer.key} className="rounded-xl border border-ldvh-border bg-ldvh-panel p-3.5">
              <h3 className="ldvh-card-title">{t(layer.title)}</h3>
              <p className="ldvh-body mt-1">{t(layer.body)}</p>
            </div>
          ))}
        </div>
      </Section>

      <Section label={t('help.guards.humanGateTitle')}>
        <p className="ldvh-body mb-3">{t('help.guards.humanGateLead')}</p>
        <ul className="ldvh-help-sheet">
          {HUMAN_GATES.map((item) => (
            <li key={item} className="ldvh-help-entry flex items-center gap-2.5">
              <ShieldAlert size={15} className="shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
              <span className="ldvh-body">{t(item)}</span>
            </li>
          ))}
        </ul>
      </Section>

      <Section label={t('help.guards.commitTitle')}>
        <div className="rounded-xl border border-ldvh-border bg-ldvh-panel p-4">
          <div className="flex items-start gap-2.5">
            <GitCommitHorizontal size={16} className="mt-1 shrink-0 text-ldvh-accent" aria-hidden="true" />
            <p className="ldvh-body">{t('help.guards.commitBody')}</p>
          </div>
          <pre className="mt-3 overflow-x-auto rounded-lg border border-ldvh-border bg-ldvh-bg p-3 font-mono text-xs leading-relaxed text-ldvh-text-primary">
            {t('help.guards.commitExample')}
          </pre>
        </div>
      </Section>

      <Section label={t('help.guards.trustTitle')}>
        <div className="ldvh-help-sheet">
          {TRUST_LAYERS.map((layer) => (
            <div key={layer.key} className="ldvh-help-entry flex min-w-0 items-start gap-3">
              <span className="flex h-6 w-2.5 shrink-0 items-center" aria-hidden="true">
                <span className={`ldvh-help-mark ${layer.markClass}`} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="ldvh-card-title">{t(layer.title)}</h3>
                  <span className={`ldvh-chip ${layer.hintClass}`}>{t(layer.hint)}</span>
                </div>
                <p className="ldvh-body mt-0.5">{t(layer.body)}</p>
              </div>
            </div>
          ))}
        </div>

        <p className="ldvh-caption-strong mt-5">{t('help.trust.notproof.title')}</p>
        <ul className="mt-2.5 flex flex-wrap gap-2">
          {NOT_PROOF_ITEMS.map((item) => (
            <li key={item} className="ldvh-chip-tag">
              {t(item)}
            </li>
          ))}
        </ul>

        <p className="ldvh-caption-strong mt-5">{t('help.guards.stopTitle')}</p>
        <ul className="ldvh-help-sheet mt-2.5">
          {STOP_ITEMS.map((item) => (
            <li key={item} className="ldvh-help-entry flex items-start gap-2.5">
              <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-ldvh-accent" aria-hidden="true" />
              <span className="ldvh-body">{t(item)}</span>
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}

function WorkspaceChapter() {
  const { t } = useI18n();
  return (
    <div className="min-w-0">
      <Section label={t('help.workspace.entriesTitle')}>
        <ul className="ldvh-help-sheet">
          {WORKSPACE_ENTRIES.map((entry) => {
            const Icon = NAV_ICONS[entry.icon];
            return (
              <li key={entry.to} className="ldvh-help-entry flex items-start gap-3">
                <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-ldvh-bg text-ldvh-text-secondary">
                  <Icon size={14} aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <h3 className="ldvh-card-title">{t(entry.title)}</h3>
                  <p className="ldvh-body mt-0.5">{t(entry.body)}</p>
                </div>
                <Link
                  to={entry.to}
                  className="ldvh-caption inline-flex shrink-0 items-center gap-1 text-ldvh-accent hover:underline"
                >
                  <span>{t('help.entries.goLabel')}</span>
                  <ArrowRight size={12} aria-hidden="true" />
                </Link>
              </li>
            );
          })}
        </ul>
      </Section>

      <Section label={t('help.workspace.hostsTitle')}>
        <div className="ldvh-help-sheet overflow-x-auto">
          <table className="w-full min-w-[34rem] border-collapse text-left">
            <thead>
              <tr className="border-b border-ldvh-border bg-ldvh-bg/60">
                <th className="ldvh-caption-strong px-4 py-2.5">{t('help.workspace.hostCol.name')}</th>
                <th className="ldvh-caption-strong px-3 py-2.5 text-center">{t('help.workspace.hostCol.mcp')}</th>
                <th className="ldvh-caption-strong px-3 py-2.5 text-center">{t('help.workspace.hostCol.hook')}</th>
                <th className="ldvh-caption-strong px-3 py-2.5 text-center">{t('help.workspace.hostCol.subagent')}</th>
                <th className="ldvh-caption-strong px-4 py-2.5">{t('help.workspace.hostCol.ui')}</th>
              </tr>
            </thead>
            <tbody>
              {HOST_MATRIX.map((row) => (
                <tr key={row.name} className="border-t border-ldvh-border/75">
                  <td className="ldvh-card-title px-4 py-2.5">{row.name}</td>
                  <td className="ldvh-body px-3 py-2.5 text-center">{row.mcp ? '✓' : '—'}</td>
                  <td className="ldvh-body px-3 py-2.5 text-center">{row.hook ? '✓' : '—'}</td>
                  <td className="ldvh-body px-3 py-2.5 text-center">{row.subagent ? '✓' : '—'}</td>
                  <td className="ldvh-body px-4 py-2.5">{t(row.uiKey)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="ldvh-help-note">
          <HELP_ICONS.info size={15} className="mt-0.5 shrink-0 text-ldvh-accent" aria-hidden="true" />
          <p className="ldvh-body">{t('help.workspace.sharedDirNote')}</p>
        </div>
      </Section>

      <Section label={t('help.workspace.accessTitle')}>
        <div className="grid gap-3 md:grid-cols-2">
          <div className="rounded-xl border border-ldvh-border bg-ldvh-panel p-4">
            <div className="flex items-center gap-2">
              <MonitorSmartphone size={16} className="text-ldvh-accent" aria-hidden="true" />
              <h3 className="ldvh-card-title">{t('help.workspace.access.mcpApp.title')}</h3>
            </div>
            <p className="ldvh-body mt-1.5">{t('help.workspace.access.mcpApp.body')}</p>
          </div>
          <div className="rounded-xl border border-ldvh-border bg-ldvh-panel p-4">
            <div className="flex items-center gap-2">
              <Globe size={16} className="text-ldvh-text-secondary" aria-hidden="true" />
              <h3 className="ldvh-card-title">{t('help.workspace.access.lan.title')}</h3>
            </div>
            <p className="ldvh-body mt-1.5">{t('help.workspace.access.lan.body')}</p>
          </div>
        </div>
      </Section>
    </div>
  );
}

function VerifyChapter() {
  const { t } = useI18n();
  return (
    <div className="min-w-0">
      <Section label={t('help.verify.checklistTitle')}>
        <div className="ldvh-help-sheet">
          {VERIFY_CHECKS.map((item) => (
            <div key={item.key} className="ldvh-help-entry">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="ldvh-card-title">{t(item.title)}</h3>
                {item.to && item.cta ? (
                  <Link
                    to={item.to}
                    className="ldvh-caption inline-flex items-center gap-1 rounded-md border border-ldvh-border bg-ldvh-bg px-2.5 py-1 text-ldvh-accent transition-colors hover:border-ldvh-accent"
                  >
                    <span>{t(item.cta)}</span>
                    <ArrowRight size={12} aria-hidden="true" />
                  </Link>
                ) : null}
              </div>
              <p className="ldvh-body mt-1">{t(item.body)}</p>
            </div>
          ))}
        </div>
      </Section>

      <Section label={t('help.verify.faqTitle')}>
        <div className="ldvh-help-sheet">
          {VERIFY_FAQS.map((faq) => (
            <Fragment key={faq.key}>
              <div className="ldvh-help-entry">
                <h3 className="ldvh-card-title">{t(faq.q)}</h3>
                <p className="ldvh-body mt-1">{t(faq.a)}</p>
              </div>
            </Fragment>
          ))}
        </div>
      </Section>
    </div>
  );
}
