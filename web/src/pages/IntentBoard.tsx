import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Check,
  Copy,
  ExternalLink,
  FolderGit2,
  GitBranch,
  Inbox,
  Lightbulb,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import GoalSection from '@/components/GoalSection';
import ObjectReferenceCopyButton from '@/components/ObjectReferenceCopyButton';
import PriorityIcon from '@/components/PriorityIcon';
import ProjectScopeBar from '@/components/ProjectScopeBar';
import { ObjectTypeIcon } from '@/components/SemanticIcon';
import StatusBadge from '@/components/StatusBadge';
import { useRefreshKey } from '@/hooks/useReadingRefresh';
import { useI18n } from '@/i18n/context';
import { getObjectStatusDisplayLabel, getTypeLabel } from '@/i18n/locales';
import {
  dismissInboxDraft,
  fetchIntentBoard,
  promoteInboxDraft,
  updateIntentBoardStatus,
  type IntentBoardData,
  type IntentBoardItem,
  type IntentInboxDraft,
} from '@/utils/api';
import { CATEGORY_COLORS } from '@/utils/categoryColors';
import { copyText } from '@/utils/clipboard';
import { usePanel } from '@/utils/panelContext';
import { useProjectScope } from '@/utils/projectContext';
import {
  LDVH_ERROR_SURFACE_CLASS,
  LDVH_ERROR_TEXT_CLASS,
  LDVH_ERROR_TITLE_CLASS,
  LDVH_INFO_CHIP_HUE_CLASS,
  LDVH_WARN_CHIP_HUE_CLASS,
} from '@/utils/semanticColors';

type BoardTab = 'overview' | 'inbox' | 'active' | 'parked' | 'idea' | 'terminal';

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
  const { selectedProjectId } = useProjectScope();
  const { openPanel } = usePanel();

  const [board, setBoard] = useState<IntentBoardData | null>(null);
  const [activeTab, setActiveTab] = useState<BoardTab>('overview');
  const [includeTerminal, setIncludeTerminal] = useState(false);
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

  const handleTabChange = (nextTab: BoardTab) => {
    setActiveTab(nextTab);
    if (nextTab === 'terminal' && !includeTerminal) {
      setIncludeTerminal(true);
    }
  };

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
  const intentColor = CATEGORY_COLORS.intent;
  const terminalCount = board ? board.counts.done + board.counts.dropped : terminalItems.length;

  const tabs: { key: BoardTab; label: string; count?: number; highlightWarn?: boolean }[] = [
    { key: 'overview', label: t('intentBoard.tabOverview') },
    { key: 'inbox', label: t('intentBoard.tabInbox'), count: inbox.length, highlightWarn: inbox.length > 0 },
    { key: 'active', label: t('intentBoard.tabActive'), count: activeItems.length },
    { key: 'parked', label: t('intentBoard.tabParked'), count: parkedItems.length },
    { key: 'idea', label: t('intentBoard.tabIdea'), count: ideaItems.length },
    { key: 'terminal', label: t('intentBoard.tabTerminal'), count: terminalCount },
  ];

  const renderSectionCards = (sectionItems: IntentBoardItem[], emptyHint: string) => {
    if (sectionItems.length === 0) {
      return (
        <div className="ldvh-body-muted rounded-lg border border-dashed border-ldvh-border bg-ldvh-panel/40 px-4 py-8 text-center">
          {emptyHint}
        </div>
      );
    }
    return (
      <div className="ldvh-section-grid">
        {sectionItems.map((item) => {
          const fullObjectId = `intent-${item.object_uid}`;
          const isBusy = busyKey === `intent:${item.object_uid}`;
          const isCopied = copiedUid === item.object_uid;
          const isTerminal = item.status === 'done' || item.status === 'dropped';
          const openIntentDrawer = () => openPanel({
            type: 'object',
            title: item.title,
            objectType: 'intent',
            objectId: fullObjectId,
          });
          return (
            <article key={item.object_uid} className="ldvh-object-card-frame">
              {/* 顶行 Meta：与 ObjectCardFrame 完全一致 */}
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span
                    className="ldvh-chip-sm"
                    style={{
                      backgroundColor: `${intentColor}18`,
                      borderColor: `${intentColor}55`,
                      color: intentColor,
                    }}
                  >
                    {getTypeLabel('intent', locale)}
                  </span>
                  <PriorityIcon source={item} type="intent" locale={locale} size="xs" />
                  <StatusBadge
                    status={item.status}
                    statusLabel={getObjectStatusDisplayLabel('intent', item.status, locale)}
                    objectType="intent"
                    size="xs"
                    variant="compact"
                  />
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <ObjectReferenceCopyButton projectId={selectedProjectId} objectId={fullObjectId} />
                  <button
                    type="button"
                    onClick={() => void handleCopyStartup(item)}
                    className={`ldvh-tab-button ${
                      isCopied
                        ? 'ldvh-tab-button-active'
                        : 'ldvh-tab-button-idle bg-ldvh-bg'
                    }`}
                  >
                    {isCopied ? <Check size={12} /> : <Copy size={12} />}
                    <span>{isCopied ? t('intentBoard.copied') : t('intentBoard.copyStartup')}</span>
                  </button>
                </div>
              </div>

              {/* 标题托盘：点击打开右侧阅读抽屉，同时保留详情直达链接 */}
              <div className="flex min-w-0 items-stretch gap-1.5">
                <div
                  role="button"
                  tabIndex={0}
                  onClick={openIntentDrawer}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' && event.key !== ' ') return;
                    event.preventDefault();
                    openIntentDrawer();
                  }}
                  className="ldvh-object-title-tray ldvh-object-title-tray-compact flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 px-2.5 text-left transition-colors hover:bg-ldvh-border/25 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ldvh-accent/50"
                >
                  <ObjectTypeIcon type="intent" size={14} className="shrink-0" style={{ color: intentColor }} />
                  <h2 className="ldvh-card-title min-w-0 flex-1 whitespace-normal break-words">
                    {item.title}
                  </h2>
                </div>
                <Link
                  to={`/objects/intent/${fullObjectId}`}
                  state={{ from: '/' }}
                  title={t('intentBoard.openDetail')}
                  aria-label={t('intentBoard.openDetail')}
                  className="inline-flex shrink-0 items-center justify-center rounded-md border border-ldvh-border/60 bg-ldvh-bg/40 px-2 text-ldvh-text-secondary transition-colors hover:border-ldvh-accent/40 hover:text-ldvh-accent"
                >
                  <ExternalLink size={13} />
                </Link>
              </div>

              {/* 路径线索 */}
              {Array.isArray(item.paths) && item.paths.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {item.paths.map((p) => (
                    <span
                      key={p}
                      className="rounded border border-ldvh-border bg-ldvh-bg px-1.5 py-0.5 font-mono text-[11px] text-ldvh-text-secondary"
                    >
                      {p}
                    </span>
                  ))}
                </div>
              )}

              {/* 底部流转动作条：克制中性按钮风格 */}
              {!isTerminal && (
                <div className="mt-auto flex flex-wrap items-center gap-1.5 border-t border-ldvh-border/60 pt-2.5">
                  {item.status !== 'active' && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleStatusMove(item, 'active')}
                      className="ldvh-tab-button ldvh-tab-button-idle disabled:opacity-50"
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
                      className="ldvh-tab-button ldvh-tab-button-idle disabled:opacity-50"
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
                      className="ldvh-tab-button ldvh-tab-button-idle disabled:opacity-50"
                    >
                      <Lightbulb size={12} />
                      <span>{t('intentBoard.moveIdea')}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleStatusMove(item, 'done')}
                    className="ldvh-tab-button ldvh-tab-button-idle ml-auto hover:border-ldvh-accent hover:text-ldvh-accent disabled:opacity-50"
                  >
                    <Check size={12} />
                    <span>{t('intentBoard.markDone')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleStatusMove(item, 'dropped')}
                    className="ldvh-tab-button ldvh-tab-button-idle hover:border-ldvh-danger/50 hover:text-ldvh-danger disabled:opacity-50"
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

  const showInboxSection = activeTab === 'inbox' || (activeTab === 'overview' && inbox.length > 0);
  const showActiveSection = activeTab === 'active' || (activeTab === 'overview' && activeItems.length > 0);
  const showParkedSection = activeTab === 'parked' || (activeTab === 'overview' && parkedItems.length > 0);
  const showIdeaSection = activeTab === 'idea' || (activeTab === 'overview' && ideaItems.length > 0);
  const showTerminalSection = activeTab === 'terminal';
  const showOtherBranchesSection = (activeTab === 'overview' || activeTab === 'active') && otherBranches.length > 0;
  const overviewAllEmpty = activeTab === 'overview'
    && inbox.length === 0
    && activeItems.length === 0
    && parkedItems.length === 0
    && ideaItems.length === 0
    && otherBranches.length === 0;

  return (
    <div className="ldvh-page-frame">
      {/* 全站统一的吸顶顶部工具栏 */}
      <div className="ldvh-page-topbar mb-4">
        <ProjectScopeBar />
        <div className="mt-2.5 flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="ldvh-tab-list min-w-0" role="tablist" aria-label={t('intentBoard.title')}>
            {tabs.map((tab) => {
              const active = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => handleTabChange(tab.key)}
                  className={`ldvh-tab-button ${active ? 'ldvh-tab-button-active' : 'ldvh-tab-button-idle'}`}
                >
                  <span>{tab.label}</span>
                  {typeof tab.count === 'number' && (
                    <span className={`ldvh-tab-count ${tab.highlightWarn && !active ? 'text-amber-500 dark:text-amber-400' : ''}`}>
                      {tab.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadBoard(includeTerminal)}
            className="ldvh-page-toolbar-action shrink-0"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            <span>{t('intentBoard.refresh')}</span>
          </button>
        </div>
      </div>

      <GoalSection />

      {actionError && (
        <div role="alert" className={`mb-4 rounded-lg border px-4 py-2.5 text-xs ${LDVH_ERROR_SURFACE_CLASS} ${LDVH_ERROR_TITLE_CLASS}`}>
          {actionError}
        </div>
      )}

      {loading && !board ? (
        <div className="flex items-center justify-center py-16">
          <div className="ldvh-spinner" />
        </div>
      ) : error ? (
        <div className={`rounded-lg border p-6 text-center ${LDVH_ERROR_SURFACE_CLASS}`}>
          <p className="ldvh-body">{t('common.loadFailed')}</p>
          <p className={`ldvh-meta mt-1 break-words ${LDVH_ERROR_TEXT_CLASS}`}>{error}</p>
        </div>
      ) : overviewAllEmpty ? (
        <div className="ldvh-body-muted rounded-lg border border-dashed border-ldvh-border bg-ldvh-panel/40 px-6 py-16 text-center">
          {t('intentBoard.emptyOverview')}
        </div>
      ) : (
        <div className="space-y-6">
          {showInboxSection && (
            <section className="rounded-lg border border-ldvh-border bg-ldvh-panel p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="ldvh-section-title flex items-center gap-2">
                  <Inbox size={15} className="text-ldvh-accent" aria-hidden="true" />
                  <span>{t('intentBoard.inboxTitle')}</span>
                  <span className={`ldvh-chip-sm ${LDVH_WARN_CHIP_HUE_CLASS}`}>{inbox.length}</span>
                </h2>
                <span className="ldvh-caption">{t('intentBoard.inboxHint')}</span>
              </div>
              {inbox.length === 0 ? (
                <p className="ldvh-body-muted py-4 text-center">{t('intentBoard.inboxEmpty')}</p>
              ) : (
                <div className="ldvh-section-grid">
                  {inbox.map((draft) => {
                    const isBusy = busyKey === `inbox:${draft.draft_id}`;
                    return (
                      <div key={draft.draft_id} className="ldvh-object-card-frame bg-ldvh-bg/50">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {draft.priority && (
                              <span className="ldvh-chip-sm border-ldvh-border bg-ldvh-panel font-mono text-ldvh-text-secondary">
                                {draft.priority}
                              </span>
                            )}
                            <span className="ldvh-card-title break-words">{draft.title}</span>
                          </div>
                          {draft.body && (
                            <p className="ldvh-body-muted mt-1.5 line-clamp-3 break-words">{draft.body}</p>
                          )}
                          {draft.paths.length > 0 && (
                            <div className="mt-2 flex flex-wrap gap-1">
                              {draft.paths.map((p) => (
                                <span key={p} className="rounded border border-ldvh-border bg-ldvh-panel px-1.5 py-0.5 font-mono text-[11px] text-ldvh-text-secondary">
                                  {p}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                        <div className="mt-auto flex flex-wrap items-center gap-1.5 border-t border-ldvh-border/60 pt-2.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handlePromote(draft, 'active')}
                            className="ldvh-tab-button ldvh-tab-button-active disabled:opacity-50"
                          >
                            <Check size={12} />
                            <span>{t('intentBoard.promoteActive')}</span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handlePromote(draft, 'parked')}
                            className="ldvh-tab-button ldvh-tab-button-idle disabled:opacity-50"
                          >
                            <PauseCircle size={12} />
                            <span>{t('intentBoard.promoteParked')}</span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handlePromote(draft, 'idea')}
                            className="ldvh-tab-button ldvh-tab-button-idle disabled:opacity-50"
                          >
                            <Lightbulb size={12} />
                            <span>{t('intentBoard.promoteIdea')}</span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDismiss(draft)}
                            className="ldvh-tab-button ldvh-tab-button-idle ml-auto hover:border-ldvh-danger/50 hover:text-ldvh-danger disabled:opacity-50"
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
          )}

          {showActiveSection && (
            <section>
              <h2 className="ldvh-section-title mb-3 flex items-center gap-2">
                <PlayCircle size={15} className="text-ldvh-accent" aria-hidden="true" />
                <span>{t('intentBoard.sectionActive')}</span>
                <span className="ldvh-chip-sm border-ldvh-border bg-ldvh-panel text-ldvh-text-secondary">{activeItems.length}</span>
              </h2>
              {renderSectionCards(activeItems, t('intentBoard.emptyActive'))}
            </section>
          )}

          {showParkedSection && (
            <section>
              <h2 className="ldvh-section-title mb-3 flex items-center gap-2">
                <PauseCircle size={15} className="text-amber-500" aria-hidden="true" />
                <span>{t('intentBoard.sectionParked')}</span>
                <span className="ldvh-chip-sm border-ldvh-border bg-ldvh-panel text-ldvh-text-secondary">{parkedItems.length}</span>
              </h2>
              {renderSectionCards(parkedItems, t('intentBoard.emptyParked'))}
            </section>
          )}

          {showIdeaSection && (
            <section>
              <h2 className="ldvh-section-title mb-3 flex items-center gap-2">
                <Lightbulb size={15} className="text-sky-500" aria-hidden="true" />
                <span>{t('intentBoard.sectionIdea')}</span>
                <span className="ldvh-chip-sm border-ldvh-border bg-ldvh-panel text-ldvh-text-secondary">{ideaItems.length}</span>
              </h2>
              {renderSectionCards(ideaItems, t('intentBoard.emptyIdea'))}
            </section>
          )}

          {showOtherBranchesSection && (
            <section className="rounded-lg border border-ldvh-border bg-ldvh-panel p-4">
              <h2 className="ldvh-section-title mb-3 flex items-center gap-2">
                <FolderGit2 size={15} className="text-ldvh-accent" aria-hidden="true" />
                <span>{t('intentBoard.otherBranchesTitle')}</span>
                <span className="ldvh-chip-sm border-ldvh-border bg-ldvh-bg text-ldvh-text-secondary">{otherBranches.length}</span>
              </h2>
              <div className="ldvh-section-grid">
                {otherBranches.map((item) => (
                  <div
                    key={`${item.branch_badge}:${item.object_uid}`}
                    className="flex flex-col gap-1.5 rounded-lg border border-ldvh-border bg-ldvh-bg/50 p-3"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`ldvh-chip-sm gap-1 font-mono ${LDVH_INFO_CHIP_HUE_CLASS}`}>
                        <GitBranch size={11} />
                        {item.branch_badge}
                      </span>
                      <StatusBadge
                        status={item.status}
                        statusLabel={getObjectStatusDisplayLabel('intent', item.status, locale)}
                        objectType="intent"
                        size="xs"
                        variant="compact"
                      />
                      {item.priority && (
                        <span className="ldvh-chip-sm border-ldvh-border bg-ldvh-panel font-mono text-ldvh-text-secondary">
                          {item.priority}
                        </span>
                      )}
                    </div>
                    <p className="ldvh-card-title break-words">{item.title}</p>
                    {Array.isArray(item.paths) && item.paths.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {item.paths.map((p) => (
                          <span key={p} className="rounded border border-ldvh-border bg-ldvh-panel px-1.5 py-0.5 font-mono text-[11px] text-ldvh-text-secondary">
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

          {showTerminalSection && (
            <section>
              <h2 className="ldvh-section-title mb-3 flex items-center gap-2">
                <span>{t('intentBoard.terminalTitle')}</span>
                <span className="ldvh-chip-sm border-ldvh-border bg-ldvh-panel text-ldvh-text-secondary">{terminalItems.length}</span>
              </h2>
              {renderSectionCards(terminalItems, t('intentBoard.emptyTerminal'))}
            </section>
          )}
        </div>
      )}
    </div>
  );
}
