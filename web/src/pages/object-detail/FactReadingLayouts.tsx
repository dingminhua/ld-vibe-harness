import { useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { formatDateTime } from '@/utils/dateFormat';
import { useI18n } from '@/i18n/context';
import { getFieldLabel, getFieldValueLabel, getObjectStatusLocale } from '@/i18n/locales';
import { normalizeSignature } from '../../../shared/signature';
import { FactAssociationsSection } from '@/pages/object-detail/FactAssociationsSection';
import { sortRelatedContentEntries, type RelatedContentEntry } from '@/pages/object-detail/model';
import {
  fieldIssue,
  type FieldPresentationIssue,
} from '@/pages/object-detail/fieldIssues';
import {
  ReadingNodeSection,
  RelatedContentSection,
  ResearchTextNodeContent,
  getReadingNodeNextState,
  type ReadingNodeState,
} from '@/pages/ObjectDetail';
import { LDVH_WARN_CHIP_HUE_CLASS, LDVH_WARN_SURFACE_CLASS, LDVH_WARN_TITLE_CLASS } from '@/utils/semanticColors';

export interface StructuredTextIssue {
  field: 'scope' | 'summary' | string;
  kind: string;
  message: string;
}

export function StructuredTextProblems({
  issues,
  field,
}: {
  issues?: StructuredTextIssue[];
  field: 'scope' | 'summary';
}) {
  const { t } = useI18n();
  const mine = Array.isArray(issues) ? issues.filter((i) => i.field === field) : [];
  if (mine.length === 0) return null;
  return (
    <div className={`ldvh-meta rounded-md border ${LDVH_WARN_SURFACE_CLASS} px-3 py-2 ${LDVH_WARN_TITLE_CLASS}`}>
      <div className="font-medium">
        {t('objectDetail.structuredTextIssue')}
        <span className="ml-1 font-normal opacity-75">{t('objectDetail.structuredTextIssueHint')}</span>
      </div>
      <ul className="mt-1 grid min-w-0 gap-0.5">
        {mine.map((issue, index) => (
          <li key={`${issue.kind}-${index}`} className="min-w-0 break-words">
            · {issue.message}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function FieldProblem({ issue }: { issue?: FieldPresentationIssue }) {
  const { t } = useI18n();
  if (!issue) return null;
  const text = issue.reason === 'missing'
    ? t('objectDetail.fieldMissing')
    : issue.reason === 'type_mismatch'
      ? t('objectDetail.fieldTypeMismatch')
      : t('objectDetail.fieldIdentityMismatch');
  return <p className={`ldvh-meta rounded-md border ${LDVH_WARN_SURFACE_CLASS} px-3 py-2 ${LDVH_WARN_TITLE_CLASS}`}>{text}</p>;
}

type ChangeLogEntry = {
  key: string;
  at: string;
  summary: string;
  productName?: string;
  modelName?: string;
};

export function ChangeLogReadingNode({
  value,
  issue,
  locale,
}: {
  value: unknown;
  issue?: FieldPresentationIssue;
  locale: string;
}) {
  const [state, setState] = useState<ReadingNodeState>('collapsed');
  const entries = parseChangeLogEntries(value);
  if (entries.length === 0 && !issue) return null;

  return (
    <ReadingNodeSection
      title={getFieldLabel('change_log', locale)}
      state={state}
      locale={locale}
      headerMeta={entries.length > 0 ? <span className="ldvh-meta-muted">{entries.length}</span> : undefined}
      onToggle={() => setState((current) => getReadingNodeNextState(current))}
    >
      {issue ? <FieldProblem issue={issue} /> : (
        <div className="divide-y divide-ldvh-border/60">
          {entries.map((entry) => (
            <div key={entry.key} className="py-2.5 first:pt-0 last:pb-0">
              <div className="ldvh-meta flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 font-medium text-ldvh-text-primary/80">
                <span aria-hidden="true" className="h-1 w-1 shrink-0 self-center rounded-full bg-ldvh-text-primary/55" />
                <span className="tabular-nums">
                  {formatDateTime(entry.at)}
                </span>
                {entry.modelName && <><span aria-hidden="true">·</span><span>{entry.modelName}</span></>}
                {entry.productName && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{entry.productName}</span>
                  </>
                )}
              </div>
              <p className="mt-1 ldvh-meta text-ldvh-text-secondary/80">{entry.summary}</p>
            </div>
          ))}
        </div>
      )}
    </ReadingNodeSection>
  );
}

function parseChangeLogEntries(value: unknown): ChangeLogEntry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
    const record = item as Record<string, unknown>;
    const at = typeof record.at === 'string' ? record.at.trim() : '';
    const summary = typeof record.summary === 'string' ? record.summary.trim() : '';
    if (!at || !summary) return [];
    const signature = record.signature;
    const signatureRecord = signature && typeof signature === 'object' && !Array.isArray(signature)
      ? signature as Record<string, unknown>
      : null;
    const normalizedSignature = normalizeSignature({
      productName: signatureRecord?.product_name,
      modelName: signatureRecord?.model_name,
      provider: record.provider,
      model: record.model,
    });
    const productName = normalizedSignature.productName || undefined;
    const modelName = normalizedSignature.modelName || undefined;
    return [{
      key: `${index}-${at}`,
      at,
      summary,
      productName,
      modelName,
    }];
  }).reverse();
}

function ProseNode({
  title,
  value,
  locale,
  issue,
}: {
  title: string;
  value: string;
  locale: string;
  issue?: FieldPresentationIssue;
}) {
  const [state, setState] = useState<ReadingNodeState>('expanded');
  if (!value && !issue) return null;

  return (
    <ReadingNodeSection
      title={title}
      state={state}
      locale={locale}
      onToggle={() => setState((current) => getReadingNodeNextState(current))}
    >
      {issue ? <FieldProblem issue={issue} /> : (
        <ResearchTextNodeContent value={value} />
      )}
    </ReadingNodeSection>
  );
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map((item) => item.trim());
}

function BindingChipsRow({ label, items }: { label: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="ldvh-meta-muted">{label}</div>
      <div className="flex flex-wrap gap-1.5">
        {items.map((item) => (
          <span key={item} className="ldvh-chip rounded-md border border-ldvh-border bg-ldvh-bg px-2 py-0.5 font-mono text-xs text-ldvh-text-primary">
            {item}
          </span>
        ))}
      </div>
    </div>
  );
}

const PITFALL_BODY_SECTION_ORDER = ['症状', '触发条件', '根因', '解决', '规避', '验证', '影响范围', '影响与适用范围', '证据'] as const;
const PITFALL_KNOWN_SECTION_SET = new Set<string>(PITFALL_BODY_SECTION_ORDER);

type PitfallBodySection = { title: string; body: string };

function parsePitfallBodySections(body: string): PitfallBodySection[] {
  const lines = body.split('\n');
  const sections: Array<{ title: string; body: string[] }> = [];
  let current: { title: string; body: string[] } | null = null;
  for (const line of lines) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      current = { title: heading[1].trim(), body: [] };
      sections.push(current);
      continue;
    }
    current?.body.push(line);
  }
  return sections
    .map((section) => ({ title: section.title, body: section.body.join('\n').trim() }))
    .filter((section) => section.body.length > 0 && section.title.length > 0)
    .sort((a, b) => {
      const aIndex = PITFALL_BODY_SECTION_ORDER.indexOf(a.title as (typeof PITFALL_BODY_SECTION_ORDER)[number]);
      const bIndex = PITFALL_BODY_SECTION_ORDER.indexOf(b.title as (typeof PITFALL_BODY_SECTION_ORDER)[number]);
      if (aIndex !== -1 && bIndex !== -1) return aIndex - bIndex;
      if (aIndex !== -1) return -1;
      if (bIndex !== -1) return 1;
      return 0;
    });
}

export function PitfallReadingLayout({
  obj,
  relatedEntries,
  locale,
}: {
  obj: Record<string, unknown>;
  relatedEntries: RelatedContentEntry[];
  locale: string;
}) {
  const isEn = locale.startsWith('en');
  const rawBody = typeof obj.report_body === 'string' ? obj.report_body.trim() : '';
  const bodySections = parsePitfallBodySections(rawBody);
  const sectionOf = (title: string) => bodySections.find((section) => section.title === title);
  const proseFrom = (sectionTitle: string, fieldValue: unknown): string => {
    const body = sectionOf(sectionTitle)?.body;
    if (body) return body;
    return typeof fieldValue === 'string' && fieldValue.trim() ? fieldValue.trim() : '';
  };

  const symptoms = sectionOf('症状')?.body ?? '';
  const triggers = sectionOf('触发条件')?.body ?? '';
  const rootCause = sectionOf('根因')?.body ?? '';
  const resolutionApplied = sectionOf('解决')?.body ?? '';
  const avoidance = sectionOf('规避')?.body ?? '';
  const validation = sectionOf('验证')?.body ?? '';
  const scopeProse = sectionOf('影响范围')?.body ?? proseFrom('影响与适用范围', obj.scope);
  const evidence = sectionOf('证据')?.body ?? '';
  const triggerSignal = typeof obj.trigger_signal === 'string' && obj.trigger_signal.trim() ? obj.trigger_signal.trim() : '';
  const extraSections = bodySections.filter((section) => !PITFALL_KNOWN_SECTION_SET.has(section.title));
  const fallbackBody = bodySections.length === 0 ? rawBody : '';

  const paths = toStringArray(obj.paths);
  const symbols = toStringArray(obj.symbols);
  const hitCount = typeof obj.hit_count === 'number' ? obj.hit_count : null;
  const lastHitAt = typeof obj.last_hit_at === 'string' && obj.last_hit_at ? formatDateTime(obj.last_hit_at) : '';
  const deadPaths = obj.dead_paths === true;
  const showMetaCard = paths.length > 0 || symbols.length > 0 || hitCount !== null || deadPaths;

  return (
    <div className="mb-6 flex flex-col gap-5">
      {showMetaCard && (
        <section className="rounded-xl border border-ldvh-border bg-ldvh-panel p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="ldvh-section-title">{isEn ? 'Path Binding & Hit Stats' : '路径绑定与命中统计'}</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {hitCount !== null && (
                <span className="ldvh-chip-sm border-ldvh-border bg-ldvh-bg font-mono text-ldvh-text-secondary">
                  {isEn ? `Hits: ${hitCount}` : `命中 ${hitCount} 次`}
                  {lastHitAt ? ` · ${lastHitAt}` : ''}
                </span>
              )}
              {deadPaths && (
                <span className={`ldvh-chip-sm ${LDVH_WARN_CHIP_HUE_CLASS}`}>
                  {isEn ? 'Dead paths detected' : '绑定路径已失效，建议清理或退役'}
                </span>
              )}
            </div>
          </div>
          {(paths.length > 0 || symbols.length > 0) && (
            <div className="mt-3 flex flex-col gap-3">
              <BindingChipsRow label={isEn ? 'Bound Paths (paths)' : '绑定路径 (paths)'} items={paths} />
              <BindingChipsRow label={isEn ? 'Bound Symbols (symbols)' : '关联符号 (symbols)'} items={symbols} />
            </div>
          )}
        </section>
      )}
      <ProseNode title={getFieldLabel('pitfall_symptoms', locale)} value={symptoms} locale={locale} />
      <ProseNode title={getFieldLabel('pitfall_triggers', locale)} value={triggers} locale={locale} />
      <ProseNode title={getFieldLabel('root_cause', locale)} value={rootCause} locale={locale} />
      <ProseNode title={getFieldLabel('pitfall_resolution', locale)} value={resolutionApplied} locale={locale} />
      <ProseNode title={getFieldLabel('avoidance', locale)} value={avoidance} locale={locale} />
      <ProseNode title={getFieldLabel('validation_summary', locale)} value={validation} locale={locale} />
      <ProseNode title={getFieldLabel('pitfall_scope_section', locale)} value={scopeProse} locale={locale} issue={fieldIssue(obj, 'scope')} />
      <ProseNode title={getFieldLabel('evidence', locale)} value={evidence} locale={locale} />
      {extraSections.map((section) => (
        <ProseNode key={section.title} title={section.title} value={section.body} locale={locale} />
      ))}
      {fallbackBody && (
        <ProseNode title={isEn ? 'Content' : '内容'} value={fallbackBody} locale={locale} />
      )}
      <ProseNode title={getFieldLabel('trigger_signal', locale)} value={triggerSignal} locale={locale} issue={fieldIssue(obj, 'trigger_signal')} />
      <PitfallTerminalReadingNode obj={obj} locale={locale} />
      <FactAssociationsSection obj={obj} locale={locale} />
      <RelatedContentSection entries={sortRelatedContentEntries(relatedEntries)} locale={locale} />
      <ChangeLogReadingNode
        value={obj.change_log}
        issue={fieldIssue(obj, 'change_log')}
        locale={locale}
      />
    </div>
  );
}

function PitfallTerminalReadingNode({ obj, locale }: { obj: Record<string, unknown>; locale: string }) {
  const { t } = useI18n();
  const isEn = locale.startsWith('en');
  const [state, setState] = useState<ReadingNodeState>('expanded');
  const disposition = typeof obj.disposition === 'string' && obj.disposition.trim().length > 0
    ? obj.disposition.trim()
    : (typeof obj.retirement_reason === 'string' && obj.retirement_reason.trim().length > 0
      ? obj.retirement_reason.trim()
      : null);
  const supersededBy = typeof obj.superseded_by === 'string' && obj.superseded_by.trim() ? obj.superseded_by.trim() : '';
  const retiredAt = typeof obj.retired_at === 'string' && obj.retired_at.trim() ? formatDateTime(obj.retired_at.trim()) : '';
  const isRetired = obj.status === 'retired';
  const isTerminal = isRetired || obj.status === 'discarded';
  if (!isTerminal && !disposition) return null;

  const title = isTerminal
    ? getObjectStatusLocale('pitfall', String(obj.status), locale)
    : getFieldLabel('disposition', locale);
  let content: string;
  if (isRetired) {
    const lines = [
      disposition ?? '',
      supersededBy ? `${getFieldLabel('superseded_by', locale)}：${supersededBy}` : '',
      retiredAt ? `${getFieldLabel('retired_at', locale)}：${retiredAt}` : '',
    ].filter(Boolean);
    content = lines.length > 0
      ? lines.join('\n')
      : (isEn ? 'Soft-retired (no longer auto-recalled by file paths).' : '已软退役（不再参与路径自动提醒）');
  } else {
    content = disposition ?? t('objectList.dispositionMissing');
  }

  return (
    <ReadingNodeSection
      title={title}
      state={state}
      locale={locale}
      onToggle={() => setState((current) => getReadingNodeNextState(current))}
    >
      <PitfallTextNodeContent value={content} />
    </ReadingNodeSection>
  );
}

export function PitfallTextNodeContent({ value }: { value: unknown }) {
  return (
    <div className="ldvh-research-node-content">
      <div className="ldvh-inline-markdown max-w-none">
        <Markdown remarkPlugins={[remarkGfm]}>{String(value)}</Markdown>
      </div>
    </div>
  );
}

const INTENT_BODY_SECTION_ORDER = ['当前理解', '调查问题', '调查边界', '演变'] as const;
const INTENT_KNOWN_SECTION_SET = new Set<string>(INTENT_BODY_SECTION_ORDER);

type IntentBodySection = { title: string; body: string };

function parseIntentBodySections(body: string): IntentBodySection[] {
  const lines = body.split('\n');
  const sections: Array<{ title: string; body: string[] }> = [];
  let current: { title: string; body: string[] } | null = null;
  for (const line of lines) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      current = { title: heading[1].trim(), body: [] };
      sections.push(current);
      continue;
    }
    current?.body.push(line);
  }
  return sections
    .map((section) => ({ title: section.title, body: section.body.join('\n').trim() }))
    .filter((section) => section.body.length > 0 && section.title.length > 0)
    .sort((a, b) => {
      const aIndex = INTENT_BODY_SECTION_ORDER.indexOf(a.title as (typeof INTENT_BODY_SECTION_ORDER)[number]);
      const bIndex = INTENT_BODY_SECTION_ORDER.indexOf(b.title as (typeof INTENT_BODY_SECTION_ORDER)[number]);
      if (aIndex !== -1 && bIndex !== -1) return aIndex - bIndex;
      if (aIndex !== -1) return -1;
      if (bIndex !== -1) return 1;
      return 0;
    });
}

type IntentEvolutionEntry = { key: string; at: string; summary: string };

export function IntentReadingLayout({
  obj,
  locale,
}: {
  obj: Record<string, unknown>;
  locale: string;
}) {
  const isEn = locale.startsWith('en');
  const rawBody = typeof obj.report_body === 'string' ? obj.report_body.trim() : '';
  const bodySections = parseIntentBodySections(rawBody);
  const sectionOf = (title: string) => bodySections.find((section) => section.title === title);
  const proseFrom = (sectionTitle: string, fieldValue: unknown): string => {
    const body = sectionOf(sectionTitle)?.body;
    if (body) return body;
    return typeof fieldValue === 'string' && fieldValue.trim() ? fieldValue.trim() : '';
  };

  const question = proseFrom('调查问题', obj.question);
  const boundary = proseFrom('调查边界', obj.scope_boundary);
  const purpose = typeof obj.purpose === 'string' && obj.purpose.trim() ? obj.purpose.trim() : '';
  const understanding = proseFrom('当前理解', obj.summary);
  const evolutionEntries = Array.isArray(obj.evolution) && obj.evolution.length > 0 ? obj.evolution : null;
  const evolutionProse = evolutionEntries === null ? sectionOf('演变')?.body ?? '' : '';
  const extraSections = bodySections.filter((section) => !INTENT_KNOWN_SECTION_SET.has(section.title));
  const fallbackBody = bodySections.length === 0 && rawBody && rawBody !== understanding && rawBody !== purpose ? rawBody : '';

  const paths = toStringArray(obj.paths);
  const branch = typeof obj.branch === 'string' && obj.branch.trim() ? obj.branch.trim() : '';

  return (
    <div className="mb-6 flex flex-col gap-5">
      {(paths.length > 0 || branch) && (
        <section className="rounded-xl border border-ldvh-border bg-ldvh-panel p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="ldvh-section-title">{isEn ? 'Scope & Branch' : '关联范围与分支'}</span>
            {branch && (
              <span className="ldvh-chip-sm border-ldvh-border bg-ldvh-bg font-mono text-ldvh-text-secondary">
                {isEn ? `Branch: ${branch}` : `分支：${branch}`}
              </span>
            )}
          </div>
          {paths.length > 0 && (
            <div className="mt-3">
              <BindingChipsRow label={isEn ? 'Related Paths (paths)' : '关联路径 (paths)'} items={paths} />
            </div>
          )}
        </section>
      )}
      <IntentProseNode title={getFieldLabel('question', locale)} value={question} locale={locale} issue={fieldIssue(obj, 'question')} />
      <IntentProseNode title={getFieldLabel('scope_boundary', locale)} value={boundary} locale={locale} issue={fieldIssue(obj, 'scope_boundary')} />
      <IntentProseNode title={getFieldLabel('purpose', locale)} value={purpose} locale={locale} issue={fieldIssue(obj, 'purpose')} />
      <IntentProseNode title={getFieldLabel('current_understanding', locale)} value={understanding} locale={locale} issue={fieldIssue(obj, 'summary')} />
      {extraSections.map((section) => (
        <IntentProseNode key={section.title} title={section.title} value={section.body} locale={locale} />
      ))}
      {fallbackBody && (
        <IntentProseNode title={isEn ? 'Details' : '说明'} value={fallbackBody} locale={locale} />
      )}
      <IntentEvolutionReadingNode entries={evolutionEntries} prose={evolutionProse} locale={locale} issue={fieldIssue(obj, 'evolution')} />
      <IntentTerminalReadingNode obj={obj} locale={locale} />
      <FactAssociationsSection
        obj={obj}
        locale={locale}
        title={getFieldLabel('fact_associations', locale)}
      />
      <ChangeLogReadingNode
        value={obj.change_log}
        issue={fieldIssue(obj, 'change_log')}
        locale={locale}
      />
    </div>
  );
}

function IntentProseNode({
  title,
  value,
  locale,
  issue,
}: {
  title: string;
  value: string;
  locale: string;
  issue?: FieldPresentationIssue;
}) {
  const [state, setState] = useState<ReadingNodeState>('expanded');
  if (!value && !issue) return null;

  return (
    <ReadingNodeSection
      title={title}
      state={state}
      locale={locale}
      onToggle={() => setState((current) => getReadingNodeNextState(current))}
    >
      {issue ? <FieldProblem issue={issue} /> : (
        <ResearchTextNodeContent value={value} className="ldvh-intent-reading-prose" />
      )}
    </ReadingNodeSection>
  );
}

function IntentEvolutionReadingNode({
  entries,
  prose,
  locale,
  issue,
}: {
  entries: unknown[] | null;
  prose: string;
  locale: string;
  issue?: FieldPresentationIssue;
}) {
  const [state, setState] = useState<ReadingNodeState>('expanded');
  const hasContent = (entries !== null && entries.length > 0) || prose.length > 0;
  if (!hasContent && !issue) return null;

  return (
    <ReadingNodeSection
      title={getFieldLabel('evolution', locale)}
      state={state}
      locale={locale}
      onToggle={() => setState((current) => getReadingNodeNextState(current))}
    >
      {issue ? <FieldProblem issue={issue} /> : entries !== null
        ? <IntentEvolutionNode value={entries} />
        : <ResearchTextNodeContent value={prose} className="ldvh-intent-reading-prose" />}
    </ReadingNodeSection>
  );
}

function IntentEvolutionNode({ value }: { value: unknown }) {
  if (!Array.isArray(value)) return <ResearchTextNodeContent value={value} />;
  const entries = value
    .map((item, index) => parseIntentEvolutionEntry(item, index))
    .filter((entry): entry is IntentEvolutionEntry => Boolean(entry))
    .reverse();

  if (entries.length === 0) return null;

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {entries.map((entry) => (
        <div key={entry.key} className="min-w-0 rounded-md border border-ldvh-border/45 bg-ldvh-bg/45 px-3 py-2">
          <div className="mb-1.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-ldvh-accent" aria-hidden="true" />
            <IntentEvolutionTime value={entry.at} />
          </div>
          <ResearchTextNodeContent value={entry.summary} compact />
        </div>
      ))}
    </div>
  );
}

function parseIntentEvolutionEntry(item: unknown, index: number): IntentEvolutionEntry | null {
  if (!item || typeof item !== 'object') return null;
  const record = item as Record<string, unknown>;
  const at = typeof record.at === 'string' ? record.at.trim() : '';
  const summary = typeof record.summary === 'string' ? record.summary.trim() : '';
  if (!at || !summary) return null;
  return {
    key: `${index}-${at}`,
    at,
    summary,
  };
}

function IntentEvolutionTime({ value }: { value: string }) {
  const [date, time] = formatDateTime(value).split(' ');
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 font-mono tabular-nums">
      <span className="ldvh-caption-strong min-w-0 break-words text-ldvh-text-secondary">{date}</span>
      {time && <span className="ldvh-meta-muted min-w-0 break-words leading-4">{time}</span>}
    </div>
  );
}

function IntentTerminalReadingNode({ obj, locale }: { obj: Record<string, unknown>; locale: string }) {
  const { t } = useI18n();
  const [state, setState] = useState<ReadingNodeState>('expanded');
  const disposition = typeof obj.disposition === 'string' && obj.disposition.trim().length > 0
    ? obj.disposition.trim()
    : null;
  const isTerminal = ['done', 'dropped', 'implemented', 'discarded'].includes(String(obj.status));
  if (!isTerminal && !disposition) return null;

  const title = isTerminal
    ? getObjectStatusLocale('intent', String(obj.status), locale)
    : getFieldLabel('disposition', locale);
  const content = disposition ?? t('objectList.dispositionMissing');

  return (
    <ReadingNodeSection
      title={title}
      state={state}
      locale={locale}
      onToggle={() => setState((current) => getReadingNodeNextState(current))}
    >
      <ResearchTextNodeContent value={content} compact />
    </ReadingNodeSection>
  );
}

const NORM_BODY_SECTION_ORDER = ['方向定位与适用范围', '核心规则体系', '约束与反模式', '验证与遵从性检查'] as const;
const NORM_KNOWN_SECTION_SET = new Set<string>(NORM_BODY_SECTION_ORDER);

type NormBodySection = { title: string; body: string };

function parseNormBodySections(body: string): NormBodySection[] {
  const lines = body.split('\n');
  const sections: Array<{ title: string; body: string[] }> = [];
  let current: { title: string; body: string[] } | null = null;
  for (const line of lines) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      current = { title: heading[1].trim(), body: [] };
      sections.push(current);
      continue;
    }
    current?.body.push(line);
  }
  return sections
    .map((section) => ({ title: section.title, body: section.body.join('\n').trim() }))
    .filter((section) => section.body.length > 0 && section.title.length > 0)
    .sort((a, b) => {
      const aIndex = NORM_BODY_SECTION_ORDER.indexOf(a.title as (typeof NORM_BODY_SECTION_ORDER)[number]);
      const bIndex = NORM_BODY_SECTION_ORDER.indexOf(b.title as (typeof NORM_BODY_SECTION_ORDER)[number]);
      if (aIndex !== -1 && bIndex !== -1) return aIndex - bIndex;
      if (aIndex !== -1) return -1;
      if (bIndex !== -1) return 1;
      return 0;
    });
}

export function NormReadingLayout({
  obj,
  locale,
}: {
  obj: Record<string, unknown>;
  locale: string;
}) {
  const isEn = locale.startsWith('en');
  const rawBody = typeof obj.report_body === 'string' ? obj.report_body.trim() : '';
  const bodySections = parseNormBodySections(rawBody);
  const sectionOf = (title: string) => bodySections.find((section) => section.title === title);

  const positioning = sectionOf('方向定位与适用范围')?.body ?? '';
  const rules = sectionOf('核心规则体系')?.body ?? '';
  const constraints = sectionOf('约束与反模式')?.body ?? '';
  const compliance = sectionOf('验证与遵从性检查')?.body ?? '';
  const extraSections = bodySections.filter((section) => !NORM_KNOWN_SECTION_SET.has(section.title));
  const fallbackBody = bodySections.length === 0 ? rawBody : '';

  const whenToRead = typeof obj.when_to_read === 'string' && obj.when_to_read.trim() ? obj.when_to_read.trim() : '';
  const paths = toStringArray(obj.paths);

  return (
    <div className="mb-6 flex flex-col gap-5">
      {whenToRead && (
        <ProseNode title={isEn ? 'When to Read' : '何时查阅'} value={whenToRead} locale={locale} />
      )}
      {paths.length > 0 && (
        <section className="rounded-xl border border-ldvh-border bg-ldvh-panel p-4">
          <BindingChipsRow label={isEn ? 'Bound Paths (paths)' : '绑定路径 (paths)'} items={paths} />
        </section>
      )}
      <ProseNode title={getFieldLabel('norm_positioning', locale)} value={positioning} locale={locale} />
      <ProseNode title={getFieldLabel('norm_rules', locale)} value={rules} locale={locale} />
      <ProseNode title={getFieldLabel('norm_constraints', locale)} value={constraints} locale={locale} />
      <ProseNode title={getFieldLabel('norm_compliance', locale)} value={compliance} locale={locale} />
      {extraSections.map((section) => (
        <ProseNode key={section.title} title={section.title} value={section.body} locale={locale} />
      ))}
      {fallbackBody && (
        <ProseNode title={isEn ? 'Norm Content' : '规范正文'} value={fallbackBody} locale={locale} />
      )}
      <NormTerminalReadingNode obj={obj} locale={locale} />
      <ChangeLogReadingNode
        value={obj.change_log}
        issue={fieldIssue(obj, 'change_log')}
        locale={locale}
      />
    </div>
  );
}

function NormTerminalReadingNode({ obj, locale }: { obj: Record<string, unknown>; locale: string }) {
  const { t } = useI18n();
  const [state, setState] = useState<ReadingNodeState>('expanded');
  const isRetired = obj.status === 'retired';
  if (!isRetired) return null;

  const reason = typeof obj.retirement_reason === 'string' && obj.retirement_reason.trim()
    ? obj.retirement_reason.trim()
    : null;
  const retiredAt = typeof obj.retired_at === 'string' && obj.retired_at ? formatDateTime(obj.retired_at) : '';

  const reasonText = reason ? getFieldValueLabel('retirement_reason', reason, locale) || reason : t('objectList.dispositionMissing');
  const content = [
    `${getFieldLabel('retirement_reason', locale)}：${reasonText}`,
    retiredAt ? `${getFieldLabel('retired_at', locale)}：${retiredAt}` : '',
  ].filter(Boolean).join('\n');

  return (
    <ReadingNodeSection
      title={getObjectStatusLocale('norm', 'retired', locale)}
      state={state}
      locale={locale}
      onToggle={() => setState((current) => getReadingNodeNextState(current))}
    >
      <ResearchTextNodeContent value={content} compact />
    </ReadingNodeSection>
  );
}

export function GoalReadingLayout({
  obj,
  locale,
}: {
  obj: Record<string, unknown>;
  locale: string;
}) {
  const statement = typeof obj.statement === 'string' && obj.statement.trim()
    ? obj.statement.trim()
    : '';

  return (
    <div className="mb-6 flex flex-col gap-5">
      { }
      <ProseNode title={getFieldLabel('goal_statement', locale)} value={statement} locale={locale} />
      <ChangeLogReadingNode
        value={obj.change_log}
        locale={locale}
      />
    </div>
  );
}

