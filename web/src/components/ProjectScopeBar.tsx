import { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, GitBranch } from 'lucide-react';
import { useI18n } from '@/i18n/context';
import { projectColorVar, resolvedProjectColorKey } from '@/shared/projectColors';
import { useProjectScope } from '@/utils/projectContext';
import { formatWorktreeDisplay, sortWorktreesForDisplay } from '@/utils/worktreeDisplay';

type BranchOption = { path: string; branch?: string; head?: string; isMain?: boolean };

const BRANCHES_COLLAPSED_STORAGE_KEY = 'ldvh-scope-branches-collapsed';
const AUTO_COLLAPSE_THRESHOLD = 4;

function readStoredBranchesCollapsed(): boolean | null {
  try {
    const raw = localStorage.getItem(BRANCHES_COLLAPSED_STORAGE_KEY);
    if (raw === '1') return true;
    if (raw === '0') return false;
    return null;
  } catch {
    return null;
  }
}

export default function ProjectScopeBar() {
  const { t } = useI18n();
  const { projects, selectedProjectId, selectedWorktreePath, selectProject, loading, error } = useProjectScope();
  const [manualCollapsed, setManualCollapsed] = useState<boolean | null>(readStoredBranchesCollapsed);

  const selectedProject = projects.find((project) => project.id === selectedProjectId) ?? null;
  const selectedColorKey = selectedProject ? resolvedProjectColorKey(selectedProject.color, selectedProject.id) : null;
  const selectedColor = selectedColorKey ? projectColorVar(selectedColorKey) : '';

  const branches = useMemo<BranchOption[]>(() => {
    if (!selectedProject) return [];
    const raw: BranchOption[] = selectedProject.worktrees.length > 0
      ? selectedProject.worktrees
      : [{ path: selectedProject.path, isMain: true }];
    return sortWorktreesForDisplay(raw);
  }, [selectedProject]);

  if (loading || error || projects.length === 0) return null;

  const activePath = selectedWorktreePath || selectedProject?.path || '';
  const activeBranch = branches.find((branch) => branch.path === activePath) ?? branches[0] ?? null;
  const effectiveCollapsed = manualCollapsed ?? (branches.length > AUTO_COLLAPSE_THRESHOLD);

  const toggleBranchesCollapsed = () => {
    const next = !effectiveCollapsed;
    setManualCollapsed(next);
    try {
      localStorage.setItem(BRANCHES_COLLAPSED_STORAGE_KEY, next ? '1' : '0');
    } catch {
      void 0;
    }
  };

  const visibleBranches = effectiveCollapsed
    ? (activeBranch ? [activeBranch] : [])
    : branches;

  const detachedLabel = t('projectSwitcher.detached');
  const detachedShort = t('projectSwitcher.detachedShort');
  const detachedHint = t('projectSwitcher.detachedHint');

  return (
    <div className="ldvh-scope-bar">
      <div className="ldvh-scope-tab-list" role="tablist" aria-label={t('projectSwitcher.label')}>
        {projects.map((project) => {
          const color = projectColorVar(resolvedProjectColorKey(project.color, project.id));
          const selected = project.id === selectedProjectId;
          const branchCount = project.worktrees.length > 0 ? project.worktrees.length : 1;
          return (
            <button
              key={project.id}
              type="button"
              role="tab"
              aria-selected={selected}
              title={project.path}
              onClick={() => selectProject(project.id)}
              className={`ldvh-scope-tab ${selected ? 'ldvh-scope-tab-selected' : ''}`}
              style={
                selected
                  ? {
                      borderColor: `color-mix(in oklab, ${color} 55%, transparent)`,
                      backgroundColor: `color-mix(in oklab, ${color} 12%, transparent)`,
                    }
                  : undefined
              }
            >
              <span className="ldvh-scope-dot" style={{ backgroundColor: color }} />
              <span className={`ldvh-scope-name ${selected ? 'ldvh-scope-name-selected' : ''}`}>
                {project.name ?? project.id}
              </span>
              {branchCount > 1 && (
                <span
                  className="ldvh-scope-count"
                  style={{
                    color,
                    borderColor: `color-mix(in oklab, ${color} 38%, transparent)`,
                    backgroundColor: `color-mix(in oklab, ${color} 10%, transparent)`,
                  }}
                >
                  {branchCount}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {selectedProject && branches.length > 1 && (
        <div className="ldvh-scope-tab-list" role="tablist" aria-label={t('projectSwitcher.branch')}>
          <button
            type="button"
            aria-expanded={!effectiveCollapsed}
            onClick={toggleBranchesCollapsed}
            className="ldvh-scope-tab border-dashed text-ldvh-text-secondary hover:text-ldvh-text-primary"
            title={effectiveCollapsed
              ? t('projectSwitcher.expandBranches', { count: String(branches.length) })
              : t('projectSwitcher.collapseBranches')}
          >
            <GitBranch size={12} className="shrink-0 opacity-75" />
            <span className="whitespace-nowrap">
              {effectiveCollapsed
                ? t('projectSwitcher.expandBranches', { count: String(branches.length) })
                : t('projectSwitcher.collapseBranches')}
            </span>
            {effectiveCollapsed
              ? <ChevronDown size={13} className="shrink-0 opacity-75" />
              : <ChevronUp size={13} className="shrink-0 opacity-75" />}
          </button>

          {visibleBranches.map((branch) => {
            const active = branch.path === activePath;
            const info = formatWorktreeDisplay(branch, detachedLabel, detachedHint);
            return (
              <button
                key={branch.path}
                type="button"
                role="tab"
                aria-selected={active}
                title={info.tooltip}
                onClick={() => selectProject(selectedProject.id, branch.path)}
                className={`ldvh-scope-tab ${active ? 'ldvh-scope-tab-selected' : ''}`}
                style={
                  active
                    ? {
                        borderColor: `color-mix(in oklab, ${selectedColor} 55%, transparent)`,
                        backgroundColor: `color-mix(in oklab, ${selectedColor} 12%, transparent)`,
                      }
                    : undefined
                }
              >
                <span className={`ldvh-scope-name ${active ? 'ldvh-scope-name-selected' : ''}`}>{info.label}</span>
                {info.isDetached && (
                  <span className="rounded border border-amber-500/35 bg-amber-500/10 px-1 py-0.5 text-[10px] font-medium leading-none text-amber-600 dark:text-amber-300">
                    {detachedShort}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
