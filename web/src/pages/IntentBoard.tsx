import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FolderGit2,
  GitBranch,
  Inbox,
  Lightbulb,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import GoalSection from '@/components/GoalSection';
import PriorityIcon from '@/components/PriorityIcon';
import {
  dismissInboxDraft,
  fetchIntentBoard,
  promoteInboxDraft,
  updateIntentBoardStatus,
  type IntentBoardData,
  type IntentBoardItem,
  type IntentInboxDraft,
} from '@/utils/api';
import { copyText } from '@/utils/clipboard';
import { useI18n } from '@/i18n/context';
import { getObjectStatusDisplayLabel } from '@/i18n/locales';
import { useRefreshKey } from '@/hooks/useReadingRefresh';
import {
  LDVH_ERROR_SURFACE_CLASS,
  LDVH_ERROR_TEXT_CLASS,
  LDVH_INFO_CHIP_HUE_CLASS,
  LDVH_SUCCESS_CHIP_HUE_CLASS,
  LDVH_WARN_CHIP_HUE_CLASS,
} from '@/utils/semanticColors';

function buildStartupPrompt(item: IntentBoardItem): string {
  const shortId = `intent-${item.object_uid.slice(0, 8)}`;
  const lines = [
    `请继续推进已登记意图 ${shortId}「${item.title}」（${item.file}）。`,
  ];
  if (item.priority) lines.push(`优先级：${item.priority}`);
  if (Array.isArray(item.paths) && item.paths.length > 0) {
    lines.push(`关联路径线索：${item.paths.join('、')}`);
  }
  lines.push('请先读取该意图正文确认背景，然后告诉我当前可执行方案或下一步。');
  return lines.join('\n');
}

export default function IntentBoard() {
  const { t, locale } = useI18n();
  const refreshKey = useRefreshKey();
  const [board, setBoard] = useState<IntentBoardData | null>(null);
  const [includeTerminal, setIncludeTerminal] = useState(false);
  const [showTerminal, setShowTerminal] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copiedUid, setCopiedUid] = useState<string | null>(null);

  const loadBoard = useCallback(async (withTerminal: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchIntentBoard(withTerminal);
      setBoard(data);
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBoard(includeTerminal);
  }, [loadBoard, includeTerminal, refreshKey]);

  async function handlePromote(draft: IntentInboxDraft, status: 'active' | 'parked' | 'idea') {
    setBusyKey(`inbox:${draft.draft_id}`);
    setActionError(null);
    try {
      await promoteInboxDraft(draft.draft_id, { status });
      await loadBoard(includeTerminal);
    } catch (caught: unknown) {
      setActionError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleDismiss(draft: IntentInboxDraft) {
    setBusyKey(`inbox:${draft.draft_id}`);
    setActionError(null);
    try {
      await dismissInboxDraft(draft.draft_id);
      await loadBoard(includeTerminal);
    } catch (caught: unknown) {
      setActionError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleStatusMove(
    item: IntentBoardItem,
    nextStatus: 'active' | 'parked' | 'idea' | 'done' | 'dropped',
  ) {
    setBusyKey(`intent:${item.object_uid}`);
    setActionError(null);
    try {
      await updateIntentBoardStatus(item.object_uid, nextStatus);
      await loadBoard(includeTerminal || nextStatus === 'done' || nextStatus === 'dropped');
    } catch (caught: unknown) {
      setActionError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCopyStartup(item: IntentBoardItem) {
    await copyText(buildStartupPrompt(item));
    setCopiedUid(item.object_uid);
    window.setTimeout(() => {
      setCopiedUid((current) => (current === item.object_uid ? null : current));
    }, 1600);
  }

  const items = board?.items ?? [];
  const activeItems = items.filter((i) => i.status === 'active');
  const parkedItems = items.filter((i) => i.status === 'parked');
  const ideaItems = items.filter((i) => i.status === 'idea');
  const terminalItems = items.filter((i) => i.status === 'done' || i.status === 'dropped');
  const inbox = board?.inbox ?? [];
  const otherBranches = board?.otherBranches ?? [];

  const renderSectionCards = (
    sectionItems: IntentBoardItem[],
    emptyHint: string,
  ) => {
    if (sectionItems.length === 0) {
      return <p className="ldvh-body-muted rounded-lg border border-dashed border-ldvh-border px-4 py-5 text-center">{emptyHint}</p>;
    }
    return (
      <div className="grid gap-3 md:grid-cols-2">
        {sectionItems.map((item) => {
          const shortRef = `intent-${item.object_uid.slice(0, 8)}`;
          const isBusy = busyKey === `intent:${item.object_uid}`;
          const isCopied = copiedUid === item.object_uid;
          const isTerminal = item.status === 'done' || item.status === 'dropped';
          return (
            <article
              key={item.object_uid}
              className="flex min-w-0 flex-col justify-between gap-3 rounded-xl border border-ldvh-border bg-ldvh-panel p-4 transition-colors hover:border-ldvh-accent/35"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="ldvh-chip-sm font-mono text-ldvh-text-secondary">{shortRef}</span>
                    <PriorityIcon source={item} type="intent" locale={locale} size="xs" />
                    <span className="ldvh-chip-sm border-ldvh-border bg-ldvh-bg text-ldvh-text-secondary">
                      {getObjectStatusDisplayLabel('intent', item.status, locale)}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopyStartup(item)}
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition-colors ${
                      isCopied
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300'
                        : 'border-ldvh-border bg-ldvh-bg text-ldvh-text-secondary hover:border-ldvh-accent/40 hover:text-ldvh-text-primary'
                    }`}
                  >
                    {isCopied ? <Check size={12} /> : <Copy size={12} />}
                    <span>{isCopied ? t('intentBoard.copied') : t('intentBoard.copyStartup')}</span>
                  </button>
                </div>

                <Link
                  to={`/objects/intent/${shortRef}`}
                  className="ldvh-card-title mt-2 block break-words text-ldvh-text-primary hover:text-ldvh-accent"
                >
                  {item.title}
                </Link>

                {Array.isArray(item.paths) && item.paths.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {item.paths.map((p) => (
                      <span
                        key={p}
                        className="rounded border border-ldvh-border/80 bg-ldvh-bg px-1.5 py-0.5 font-mono text-[11px] text-ldvh-text-secondary"
                      >
                        {p}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {!isTerminal && (
                <div className="flex flex-wrap items-center gap-1.5 border-t border-ldvh-border/60 pt-2.5">
                  {item.status !== 'active' && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleStatusMove(item, 'active')}
                      className="inline-flex items-center gap-1 rounded border border-ldvh-border px-2 py-1 text-xs text-ldvh-text-secondary hover:border-ldvh-accent/40 hover:text-ldvh-accent disabled:opacity-50"
                    >
                      <PlayCircle size={12} />
                      <span>{t('intentBoard.moveActive')}</span>
                    </button>
                  )}
                  {item.status !== 'parked' && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleStatusMove(item, 'parked')}
                      className="inline-flex items-center gap-1 rounded border border-ldvh-border px-2 py-1 text-xs text-ldvh-text-secondary hover:border-amber-500/40 hover:text-amber-600 dark:hover:text-amber-300 disabled:opacity-50"
                    >
                      <PauseCircle size={12} />
                      <span>{t('intentBoard.moveParked')}</span>
                    </button>
                  )}
                  {item.status !== 'idea' && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleStatusMove(item, 'idea')}
                      className="inline-flex items-center gap-1 rounded border border-ldvh-border px-2 py-1 text-xs text-ldvh-text-secondary hover:border-sky-500/40 hover:text-sky-600 dark:hover:text-sky-300 disabled:opacity-50"
                    >
                      <Lightbulb size={12} />
                      <span>{t('intentBoard.moveIdea')}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleStatusMove(item, 'done')}
                    className="ml-auto inline-flex items-center gap-1 rounded border border-emerald-500/35 bg-emerald-500/10 px-2 py-1 text-xs text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300 disabled:opacity-50"
                  >
                    <Check size={12} />
                    <span>{t('intentBoard.markDone')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleStatusMove(item, 'dropped')}
                    className="inline-flex items-center gap-1 rounded border border-ldvh-border px-2 py-1 text-xs text-ldvh-text-secondary hover:border-red-500/40 hover:text-red-500 disabled:opacity-50"
                  >
                    <Trash2 size={12} />
                    <span>{t('intentBoard.markDropped')}</span>
                  </button>
                </div>
              )}
            </article>
          );
        })}
      </div>
    );
  };

  return (
    <div className="ldvh-page-frame">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="ldvh-page-title flex items-center gap-2">
            <Sparkles size={20} className="text-ldvh-accent" aria-hidden="true" />
            <span>{t('intentBoard.title')}</span>
          </h1>
          <p className="ldvh-body-muted mt-1">{t('intentBoard.subtitle')}</p>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => void loadBoard(includeTerminal)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-ldvh-border bg-ldvh-panel px-3 py-1.5 text-xs font-medium text-ldvh-text-secondary hover:border-ldvh-accent/40 hover:text-ldvh-text-primary disabled:opacity-50"
        >
          <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
          <span>{t('intentBoard.refresh')}</span>
        </button>
      </div>

      <GoalSection />

      {actionError && (
        <div role="alert" className={`mb-4 rounded-lg border px-4 py-2.5 text-xs ${LDVH_ERROR_SURFACE_CLASS} ${LDVH_ERROR_TEXT_CLASS}`}>
          {actionError}
        </div>
      )}

      {loading && !board ? (
        <div className="flex items-center justify-center py-16">
          <div className="ldvh-spinner" />
        </div>
      ) : error ? (
        <div className={`rounded-xl border p-6 text-center ${LDVH_ERROR_SURFACE_CLASS}`}>
          <p className="ldvh-body">{t('common.loadFailed')}</p>
          <p className={`ldvh-meta mt-1 break-words ${LDVH_ERROR_TEXT_CLASS}`}>{error}</p>
        </div>
      ) : (
        <div className="space-y-6">
          {/* 1. 本机待认领 Inbox */}
          <section className="rounded-xl border border-amber-500/25 bg-amber-500/[0.04] p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="ldvh-section-title flex items-center gap-2">
                <Inbox size={16} className="text-amber-500" aria-hidden="true" />
                <span>{t('intentBoard.inboxTitle')}</span>
                <span className={`ldvh-chip-sm ${LDVH_WARN_CHIP_HUE_CLASS}`}>{inbox.length}</span>
              </h2>
              <span className="ldvh-meta">{t('intentBoard.inboxHint')}</span>
            </div>
            {inbox.length === 0 ? (
              <p className="ldvh-body-muted py-2">{t('intentBoard.inboxEmpty')}</p>
            ) : (
              <div className="grid gap-3 md:grid-cols-2">
                {inbox.map((draft) => {
                  const isBusy = busyKey === `inbox:${draft.draft_id}`;
                  return (
                    <div key={draft.draft_id} className="rounded-lg border border-ldvh-border bg-ldvh-panel p-3.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {draft.priority && <span className="ldvh-chip-sm font-mono">{draft.priority}</span>}
                            <span className="ldvh-card-title break-words">{draft.title}</span>
                          </div>
                          {draft.body && (
                            <p className="ldvh-body-muted mt-1 line-clamp-3 break-words">{draft.body}</p>
                          )}
                          {draft.paths.length > 0 && (
                            <div className="mt-2 flex flex-wrap gap-1">
                              {draft.paths.map((p) => (
                                <span key={p} className="rounded border border-ldvh-border bg-ldvh-bg px-1.5 py-0.5 font-mono text-[11px] text-ldvh-text-secondary">
                                  {p}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                      <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-ldvh-border/60 pt-2.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handlePromote(draft, 'active')}
                          className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300 disabled:opacity-50"
                        >
                          <Check size={12} />
                          <span>{t('intentBoard.promoteActive')}</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handlePromote(draft, 'parked')}
                          className="inline-flex items-center gap-1 rounded border border-ldvh-border px-2 py-1 text-xs text-ldvh-text-secondary hover:border-amber-500/40 hover:text-amber-600 dark:hover:text-amber-300 disabled:opacity-50"
                        >
                          <PauseCircle size={12} />
                          <span>{t('intentBoard.promoteParked')}</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handlePromote(draft, 'idea')}
                          className="inline-flex items-center gap-1 rounded border border-ldvh-border px-2 py-1 text-xs text-ldvh-text-secondary hover:border-sky-500/40 hover:text-sky-600 dark:hover:text-sky-300 disabled:opacity-50"
                        >
                          <Lightbulb size={12} />
                          <span>{t('intentBoard.promoteIdea')}</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDismiss(draft)}
                          className="ml-auto inline-flex items-center gap-1 rounded border border-ldvh-border px-2 py-1 text-xs text-ldvh-text-secondary hover:border-red-500/40 hover:text-red-500 disabled:opacity-50"
                        >
                          <Trash2 size={12} />
                          <span>{t('intentBoard.dismiss')}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* 2. 推进中 */}
          <section>
            <h2 className="ldvh-section-title mb-3 flex items-center gap-2">
              <PlayCircle size={16} className="text-emerald-500" aria-hidden="true" />
              <span>{t('intentBoard.sectionActive')}</span>
              <span className={`ldvh-chip-sm ${LDVH_SUCCESS_CHIP_HUE_CLASS}`}>{activeItems.length}</span>
            </h2>
            {renderSectionCards(activeItems, t('intentBoard.emptyActive'))}
          </section>

          {/* 3. 暂搁置 */}
          <section>
            <h2 className="ldvh-section-title mb-3 flex items-center gap-2">
              <PauseCircle size={16} className="text-amber-500" aria-hidden="true" />
              <span>{t('intentBoard.sectionParked')}</span>
              <span className={`ldvh-chip-sm ${LDVH_WARN_CHIP_HUE_CLASS}`}>{parkedItems.length}</span>
            </h2>
            {renderSectionCards(parkedItems, t('intentBoard.emptyParked'))}
          </section>

          {/* 4. 灵感库 */}
          <section>
            <h2 className="ldvh-section-title mb-3 flex items-center gap-2">
              <Lightbulb size={16} className="text-sky-500" aria-hidden="true" />
              <span>{t('intentBoard.sectionIdea')}</span>
              <span className={`ldvh-chip-sm ${LDVH_INFO_CHIP_HUE_CLASS}`}>{ideaItems.length}</span>
            </h2>
            {renderSectionCards(ideaItems, t('intentBoard.emptyIdea'))}
          </section>

          {/* 5. 跨分支只读角标透视 */}
          {otherBranches.length > 0 && (
            <section className="rounded-xl border border-ldvh-border bg-ldvh-panel p-4">
              <h2 className="ldvh-section-title mb-3 flex items-center gap-2">
                <FolderGit2 size={16} className="text-ldvh-accent" aria-hidden="true" />
                <span>{t('intentBoard.otherBranchesTitle')}</span>
                <span className="ldvh-chip-sm">{otherBranches.length}</span>
              </h2>
              <div className="grid gap-2.5 md:grid-cols-2">
                {otherBranches.map((item) => (
                  <div
                    key={`${item.branch_badge}:${item.object_uid}`}
                    className="flex flex-col gap-1.5 rounded-lg border border-ldvh-border/80 bg-ldvh-bg/60 p-3"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`ldvh-chip-sm gap-1 font-mono ${LDVH_INFO_CHIP_HUE_CLASS}`}>
                        <GitBranch size={11} />
                        {item.branch_badge}
                      </span>
                      <span className="ldvh-chip-sm">
                        {getObjectStatusDisplayLabel('intent', item.status, locale)}
                      </span>
                      {item.priority && <span className="ldvh-chip-sm font-mono">{item.priority}</span>}
                    </div>
                    <p className="ldvh-card-title break-words">{item.title}</p>
                    {Array.isArray(item.paths) && item.paths.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {item.paths.map((p) => (
                          <span key={p} className="rounded border border-ldvh-border px-1.5 py-0.5 font-mono text-[11px] text-ldvh-text-secondary">
                            {p}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 6. 已完结 / 已放弃（折叠查看） */}
          <section className="rounded-xl border border-ldvh-border bg-ldvh-panel p-4">
            <button
              type="button"
              onClick={() => {
                const nextShow = !showTerminal;
                setShowTerminal(nextShow);
                if (nextShow && !includeTerminal) setIncludeTerminal(true);
              }}
              className="flex w-full items-center justify-between text-left"
            >
              <span className="ldvh-section-title flex items-center gap-2">
                {showTerminal ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                <span>{t('intentBoard.terminalTitle')}</span>
                {includeTerminal && <span className="ldvh-chip-sm">{terminalItems.length}</span>}
              </span>
              <span className="ldvh-meta">{t('intentBoard.terminalHint')}</span>
            </button>
            {showTerminal && (
              <div className="mt-3">
                {renderSectionCards(terminalItems, t('intentBoard.emptyTerminal'))}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
