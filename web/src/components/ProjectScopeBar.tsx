import { useI18n } from '@/i18n/context';
import { projectColorVar, resolvedProjectColorKey } from '@/shared/projectColors';
import { useProjectScope } from '@/utils/projectContext';

type BranchOption = { path: string; branch?: string; isMain?: boolean };

export default function ProjectScopeBar() {
  const { t } = useI18n();
  const { projects, selectedProjectId, selectedWorktreePath, selectProject, loading, error } = useProjectScope();

  if (loading || error || projects.length === 0) return null;

  const selectedProject = projects.find((project) => project.id === selectedProjectId) ?? null;
  const selectedColorKey = selectedProject ? resolvedProjectColorKey(selectedProject.color, selectedProject.id) : null;
  const selectedColor = selectedColorKey ? projectColorVar(selectedColorKey) : '';
  const branches: BranchOption[] = selectedProject
    ? (selectedProject.worktrees.length > 0 ? selectedProject.worktrees : [{ path: selectedProject.path, isMain: true }])
    : [];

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
          {branches.map((branch) => {
            const active = branch.path === (selectedWorktreePath ?? selectedProject.path);
            const label = branch.branch ?? (branch.isMain ? 'main' : branch.path);
            return (
              <button
                key={branch.path}
                type="button"
                role="tab"
                aria-selected={active}
                title={branch.path}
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
                <span className={`ldvh-scope-name ${active ? 'ldvh-scope-name-selected' : ''}`}>{label}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
