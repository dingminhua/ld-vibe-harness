import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Check, ChevronDown, ChevronRight, FolderGit2, GitBranch, Globe2, Loader2, RefreshCw } from 'lucide-react';
import { useI18n } from '@/i18n/context';
import { projectColorVar, resolvedProjectColorKey } from '@/shared/projectColors';
import { useProjectScope } from '@/utils/projectContext';
import { LDVH_ERROR_TEXT_CLASS } from '@/utils/semanticColors';
import { formatWorktreeDisplay, sortWorktreesForDisplay } from '@/utils/worktreeDisplay';

const DETACHED_AUTO_FOLD_THRESHOLD = 3;

export default function ProjectSwitcher({ collapsed }: { collapsed: boolean }) {
  const { t } = useI18n();
  const location = useLocation();
  const navigate = useNavigate();
  const { projects, selectedProject, selectedProjectId, selectedWorktree, selectedWorktreePath, loading, error, selectProject, reloadProjects } = useProjectScope();
  const [open, setOpen] = useState(false);
  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({});
  const [expandedDetachedProjects, setExpandedDetachedProjects] = useState<Record<string, boolean>>({});
  const containerRef = useRef<HTMLDivElement>(null);
  const federationActive = location.pathname === '/federation' || location.pathname.startsWith('/federation/');
  const detachedLabel = t('projectSwitcher.detached');
  const detachedShort = t('projectSwitcher.detachedShort');
  const detachedHint = t('projectSwitcher.detachedHint');
  const triggerLabel = federationActive ? t('projectSwitcher.allProjects') : (selectedProject?.name || t('projectSwitcher.choose'));
  const triggerWorktreeInfo = !federationActive && selectedWorktree
    ? formatWorktreeDisplay(selectedWorktree, detachedLabel, detachedHint)
    : null;
  const triggerBranch = federationActive
    ? ''
    : (triggerWorktreeInfo
      ? (triggerWorktreeInfo.isDetached ? `${triggerWorktreeInfo.label} (${detachedShort})` : triggerWorktreeInfo.label)
      : (selectedProject ? detachedLabel : ''));

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const toggleProjectCollapsed = (projectId: string, currentCollapsed: boolean) => {
    setCollapsedProjects((prev) => ({ ...prev, [projectId]: !currentCollapsed }));
  };

  const toggleDetachedExpanded = (projectId: string) => {
    setExpandedDetachedProjects((prev) => ({ ...prev, [projectId]: !prev[projectId] }));
  };

  return (
    <div ref={containerRef} className={`relative min-w-0 ${collapsed ? '' : 'flex-1'}`}>
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t('projectSwitcher.label')}
        title={collapsed ? `${triggerLabel}${triggerBranch ? ` · ${triggerBranch}` : ''}` : undefined}
        onClick={() => setOpen((current) => !current)}
        className={`flex min-w-0 items-center rounded-md border transition-colors ${
          open
            ? 'border-ldvh-accent/40 bg-ldvh-accent/10 text-ldvh-accent'
            : 'border-ldvh-border bg-ldvh-bg text-ldvh-text-secondary hover:border-ldvh-accent/35 hover:text-ldvh-text-primary'
        } ${collapsed ? 'h-9 w-9 justify-center' : 'h-12 w-full gap-2 px-2.5 text-left'}`}
      >
        {collapsed ? (
          federationActive ? <Globe2 size={15} className="shrink-0" /> : <FolderGit2 size={15} className="shrink-0" />
        ) : (
          <>
            <span className="min-w-0 flex-1">
              <span className="ldvh-card-title block truncate text-ldvh-text-primary">{triggerLabel}</span>
              {triggerBranch && <span className="ldvh-meta mt-0.5 flex items-center gap-1 truncate"><GitBranch size={11} className="shrink-0" />{triggerBranch}</span>}
            </span>
            <ChevronDown size={13} className={`shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
          </>
        )}
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={t('projectSwitcher.label')}
          className={`absolute z-[70] w-[22rem] overflow-hidden rounded-xl border border-ldvh-border bg-ldvh-panel shadow-xl shadow-black/20 ${
            collapsed ? 'left-full top-0 ml-2' : 'left-0 top-full mt-2'
          }`}
        >
          <div className="flex items-center gap-3 border-b border-ldvh-border px-3 py-2.5">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <p className="ldvh-caption-strong">{t('projectSwitcher.label')}</p>
                {!loading && !error && projects.length > 0 && (
                  <span className="ldvh-pill border-ldvh-text-secondary/20 bg-ldvh-bg text-ldvh-text-secondary">
                    {t('projectSwitcher.projectCount', { count: String(projects.length) })}
                  </span>
                )}
              </div>
              <p className="ldvh-meta mt-0.5">{t('projectSwitcher.worktreeScopeHint')}</p>
            </div>
            <button
              type="button"
              aria-label={t('projectSwitcher.refresh')}
              title={t('projectSwitcher.refresh')}
              disabled={loading}
              onClick={() => reloadProjects()}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-ldvh-border text-ldvh-text-secondary transition-colors hover:border-ldvh-accent/35 hover:bg-ldvh-accent/5 hover:text-ldvh-accent disabled:opacity-50"
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            </button>
          </div>

          <div className="max-h-[min(70vh,34rem)] overflow-y-auto p-2.5">
            <button
              type="button"
              role="option"
              aria-selected={federationActive}
              onClick={() => {
                navigate('/federation');
                setOpen(false);
              }}
              className={`group flex w-full min-w-0 items-center gap-2 rounded-md border px-2.5 py-1.5 text-left transition-colors ${
                federationActive
                  ? 'border-ldvh-accent/45 bg-ldvh-accent/10 text-ldvh-text-primary'
                  : 'border-transparent text-ldvh-text-primary hover:border-ldvh-border hover:bg-ldvh-panel'
              }`}
            >
              <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded ${federationActive ? 'bg-ldvh-accent text-white' : 'bg-ldvh-border/25 text-ldvh-text-secondary group-hover:text-ldvh-text-primary'}`}>
                <Globe2 size={12} />
              </span>
              <span className="ldvh-card-title min-w-0 flex-1 truncate">{t('projectSwitcher.allProjects')}</span>
              {projects.length > 0 && (
                <span className="ldvh-pill border-ldvh-text-secondary/20 bg-ldvh-panel/70 text-ldvh-text-secondary">
                  {t('projectSwitcher.projectCount', { count: String(projects.length) })}
                </span>
              )}
            </button>
            <div className="my-2 border-t border-ldvh-border" />
            {loading ? (
              <div className="ldvh-body-muted flex items-center justify-center gap-2 px-3 py-6">
                <Loader2 size={14} className="animate-spin" />
                {t('projectSwitcher.loading')}
              </div>
            ) : error ? (
              <div className="px-3 py-4">
                <p className={`ldvh-body-muted ${LDVH_ERROR_TEXT_CLASS}`}>{t('projectSwitcher.loadFailed')}</p>
                <p className="ldvh-meta mt-1 break-words">{error}</p>
              </div>
            ) : projects.length === 0 ? (
              <p className="ldvh-body-muted px-3 py-6 text-center">{t('projectSwitcher.noProjects')}</p>
            ) : (
              <div className="grid gap-2.5">
              {projects.map((project) => {
                const rawWorktrees = project.worktrees.length > 0
                  ? project.worktrees
                  : [{ path: project.path, isMain: true }];
                const worktrees = sortWorktreesForDisplay(rawWorktrees);
                const projectSelected = !federationActive && project.id === selectedProjectId;
                const projectColorKey = resolvedProjectColorKey(project.color, project.id);
                const projectColor = projectColorVar(projectColorKey);
                const isProjectCollapsed = collapsedProjects[project.id] ?? (!projectSelected && worktrees.length > 4);
                const showAllDetached = expandedDetachedProjects[project.id] === true;

                const detachedRest = worktrees.filter((wt) => {
                  const hasBranch = typeof wt.branch === 'string' && wt.branch.trim().length > 0;
                  const isCurrentSelected = projectSelected && wt.path === selectedWorktreePath;
                  return !wt.isMain && !hasBranch && !isCurrentSelected;
                });
                const shouldFoldDetached = !showAllDetached && detachedRest.length > DETACHED_AUTO_FOLD_THRESHOLD;
                const visibleWorktrees = shouldFoldDetached
                  ? worktrees.filter((wt) => !detachedRest.includes(wt))
                  : worktrees;

                return (
                  <section key={project.id} className="overflow-hidden rounded-lg border border-ldvh-text-secondary/25 bg-ldvh-panel shadow-sm shadow-black/[0.03]">
                    <div
                      className={`flex min-w-0 items-center gap-2 border-l-[3px] px-3 py-2.5 ${!isProjectCollapsed ? 'border-b border-ldvh-border' : ''} ${projectSelected ? 'bg-ldvh-accent/[0.06]' : 'bg-ldvh-text-secondary/[0.045]'}`}
                      style={{ borderLeftColor: projectColor }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          selectProject(project.id);
                          setOpen(false);
                          if (federationActive) navigate('/');
                        }}
                        title={project.path}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md ${projectSelected ? 'bg-ldvh-accent/15 text-ldvh-accent' : 'bg-ldvh-text-secondary/10 text-ldvh-text-secondary'}`}>
                          <FolderGit2 size={15} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5">
                            <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: projectColor }} title={projectColorKey} />
                            <span className="ldvh-card-title-prominent block truncate">{project.name || project.id}</span>
                          </span>
                          <span className="ldvh-meta mt-0.5 block truncate">{project.id}</span>
                        </span>
                      </button>
                      <button
                        type="button"
                        aria-expanded={!isProjectCollapsed}
                        aria-label={isProjectCollapsed ? t('projectSwitcher.expandWorktrees') : t('projectSwitcher.collapseWorktrees')}
                        title={isProjectCollapsed ? t('projectSwitcher.expandWorktrees') : t('projectSwitcher.collapseWorktrees')}
                        onClick={() => toggleProjectCollapsed(project.id, isProjectCollapsed)}
                        className="ldvh-pill inline-flex shrink-0 items-center gap-1 border-ldvh-text-secondary/25 bg-ldvh-panel/80 text-ldvh-text-secondary transition-colors hover:border-ldvh-accent/40 hover:text-ldvh-text-primary"
                      >
                        <span>{t('projectSwitcher.worktreeCount', { count: String(worktrees.length) })}</span>
                        {isProjectCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                      </button>
                    </div>

                    {!isProjectCollapsed && (
                      <div className="grid gap-1 bg-ldvh-bg/30 p-1.5">
                        {visibleWorktrees.map((worktree) => {
                          const selected = !federationActive && project.id === selectedProjectId && worktree.path === selectedWorktreePath;
                          const info = formatWorktreeDisplay(worktree, detachedLabel, detachedHint);
                          return (
                            <button
                              key={worktree.path}
                              type="button"
                              role="option"
                              aria-selected={selected}
                              title={info.tooltip}
                              onClick={() => {
                                selectProject(project.id, worktree.path);
                                setOpen(false);
                                if (federationActive) navigate('/');
                              }}
                              className={`group flex w-full min-w-0 items-center gap-2 rounded-md border px-2.5 py-1.5 text-left transition-colors ${
                                selected
                                  ? 'border-ldvh-accent/45 bg-ldvh-accent/10 text-ldvh-text-primary'
                                  : 'border-transparent text-ldvh-text-primary hover:border-ldvh-border hover:bg-ldvh-panel'
                              }`}
                            >
                              <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded ${selected ? 'bg-ldvh-accent text-white' : 'bg-ldvh-border/25 text-ldvh-text-secondary group-hover:text-ldvh-text-primary'}`}>
                                <GitBranch size={12} />
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="ldvh-card-title flex min-w-0 items-center gap-1.5">
                                  <span className="truncate">{info.label}</span>
                                  {worktree.isMain && (
                                    <span className="ldvh-pill shrink-0 border-ldvh-accent/25 bg-ldvh-panel font-medium text-ldvh-accent">
                                      {t('projectSwitcher.mainWorktree')}
                                    </span>
                                  )}
                                  {info.isDetached && (
                                    <span className="shrink-0 rounded border border-amber-500/35 bg-amber-500/10 px-1 py-0.5 text-[10px] font-medium leading-none text-amber-600 dark:text-amber-300">
                                      {detachedShort}
                                    </span>
                                  )}
                                </span>
                                {info.isDetached && info.shortHead && (
                                  <span className="ldvh-meta mt-0.5 block truncate font-mono text-[11px] opacity-80">
                                    @{info.shortHead} · {worktree.path}
                                  </span>
                                )}
                              </span>
                              {selected && <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-ldvh-accent text-white"><Check size={10} strokeWidth={3} /></span>}
                            </button>
                          );
                        })}

                        {detachedRest.length > DETACHED_AUTO_FOLD_THRESHOLD && (
                          <button
                            type="button"
                            onClick={() => toggleDetachedExpanded(project.id)}
                            className="flex w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-ldvh-border px-2.5 py-1.5 text-xs font-medium text-ldvh-text-secondary transition-colors hover:border-ldvh-accent/35 hover:bg-ldvh-panel hover:text-ldvh-text-primary"
                          >
                            {showAllDetached ? (
                              <>
                                <ChevronDown size={12} className="rotate-180" />
                                <span>{t('projectSwitcher.hideDetached')}</span>
                              </>
                            ) : (
                              <>
                                <ChevronDown size={12} />
                                <span>{t('projectSwitcher.showMoreDetached', { count: String(detachedRest.length) })}</span>
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    )}
                  </section>
                );
              })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
