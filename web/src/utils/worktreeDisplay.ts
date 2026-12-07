export interface WorktreeDisplayInput {
  path: string;
  branch?: string;
  head?: string;
  isMain?: boolean;
}

export interface FormattedWorktreeLabel {
  /** 主展示名：优先本地分支名；游离 HEAD 时取工作树目录末段名（如 v6.3.0-20261208）而非整条绝对路径。 */
  label: string;
  /** 是否处于游离 HEAD（未挂在本地分支上）。 */
  isDetached: boolean;
  /** 短提交哈希（若有）。 */
  shortHead: string;
  /** 悬停完整说明。 */
  tooltip: string;
}

export function worktreeDirName(worktreePath: string): string {
  const cleaned = String(worktreePath || '').trim().replace(/[\\/]+$/, '');
  if (!cleaned) return '';
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : cleaned;
}

export function formatWorktreeDisplay(
  worktree: WorktreeDisplayInput,
  detachedFallback: string,
  detachedHint?: string,
): FormattedWorktreeLabel {
  const branch = typeof worktree.branch === 'string' ? worktree.branch.trim() : '';
  const shortHead = typeof worktree.head === 'string' ? worktree.head.trim() : '';
  if (branch) {
    const tooltip = shortHead ? `${branch} (${shortHead})\n${worktree.path}` : `${branch}\n${worktree.path}`;
    return {
      label: branch,
      isDetached: false,
      shortHead,
      tooltip,
    };
  }

  const dirName = worktreeDirName(worktree.path);
  const label = dirName || (shortHead ? `@${shortHead}` : (worktree.isMain ? 'main' : detachedFallback));
  const detachedMeta = shortHead ? `${detachedFallback} @ ${shortHead}` : detachedFallback;
  const tooltipLines = [
    `${label} — ${detachedMeta}`,
    ...(detachedHint ? [detachedHint] : []),
    worktree.path,
  ];
  return {
    label,
    isDetached: true,
    shortHead,
    tooltip: tooltipLines.join('\n'),
  };
}

/**
 * 排序优先级：主工作区 > 带本地分支的工作树（名称升序） > 游离 HEAD 工作树（目录名自然倒序，最新发版靠前）。
 */
export function sortWorktreesForDisplay<T extends WorktreeDisplayInput>(worktrees: readonly T[]): T[] {
  return [...worktrees].sort((a, b) => {
    if (Boolean(a.isMain) !== Boolean(b.isMain)) {
      return a.isMain ? -1 : 1;
    }
    const aBranch = typeof a.branch === 'string' ? a.branch.trim() : '';
    const bBranch = typeof b.branch === 'string' ? b.branch.trim() : '';
    const aHasBranch = aBranch.length > 0;
    const bHasBranch = bBranch.length > 0;
    if (aHasBranch !== bHasBranch) {
      return aHasBranch ? -1 : 1;
    }
    if (aHasBranch && bHasBranch) {
      return aBranch.localeCompare(bBranch, undefined, { numeric: true });
    }
    const aDir = worktreeDirName(a.path);
    const bDir = worktreeDirName(b.path);
    const byDirDesc = bDir.localeCompare(aDir, undefined, { numeric: true });
    if (byDirDesc !== 0) return byDirDesc;
    return b.path.localeCompare(a.path);
  });
}
