import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowUp,
  Check,
  Folder,
  FolderGit2,
  HardDrive,
  Home,
  Loader2,
  Monitor,
  Search,
  X,
} from 'lucide-react';

interface RootItem {
  id: string;
  label: string;
  labelEn: string;
  path: string;
  kind: 'home' | 'drive' | 'folder' | 'root';
}

interface DirectoryEntry {
  name: string;
  path: string;
  isGitRepo: boolean;
}

interface ListDirectoriesPayload {
  platform: string;
  currentPath: string;
  parentPath: string | null;
  homeDir: string;
  isGitRepo: boolean;
  roots: RootItem[];
  entries: DirectoryEntry[];
  truncated: boolean;
}

interface DirectoryPickerModalProps {
  open: boolean;
  initialPath?: string;
  apiRoot: string;
  isEn: boolean;
  onClose: () => void;
  onSelect: (selectedPath: string) => void;
}

export default function DirectoryPickerModal({
  open,
  initialPath = '',
  apiRoot,
  isEn,
  onClose,
  onSelect,
}: DirectoryPickerModalProps) {
  const [data, setData] = useState<ListDirectoriesPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [nativePicking, setNativePicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filterText, setFilterText] = useState('');
  const [showHidden, setShowHidden] = useState(false);

  const loadDirectory = useCallback(
    async (targetPath: string, hidden: boolean, allowFallbackHome = false) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        if (targetPath.trim()) params.set('path', targetPath.trim());
        if (hidden) params.set('showHidden', 'true');
        const res = await fetch(`${apiRoot}/fs/list-directories?${params.toString()}`).then((r) => r.json()) as {
          ok?: boolean;
          value?: ListDirectoriesPayload;
          error?: { message?: string };
        };
        if (!res?.ok || !res.value) {
          if (allowFallbackHome && targetPath.trim()) {
            const fallbackRes = await fetch(
              `${apiRoot}/fs/list-directories${hidden ? '?showHidden=true' : ''}`,
            ).then((r) => r.json()) as {
              ok?: boolean;
              value?: ListDirectoriesPayload;
              error?: { message?: string };
            };
            if (fallbackRes?.ok && fallbackRes.value) {
              setData(fallbackRes.value);
              return;
            }
          }
          setError(res?.error?.message || (isEn ? 'Failed to load directory.' : '读取目录失败。'));
          return;
        }
        setData(res.value);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [apiRoot, isEn],
  );

  useEffect(() => {
    if (!open) return;
    setFilterText('');
    setError(null);
    void loadDirectory(initialPath, showHidden, true);
  }, [open, initialPath, showHidden, loadDirectory]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !nativePicking) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, nativePicking, onClose]);

  const filteredEntries = useMemo(() => {
    const entries = data?.entries ?? [];
    const q = filterText.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((entry) => entry.name.toLowerCase().includes(q));
  }, [data?.entries, filterText]);

  const handleOpenNativePicker = async () => {
    setNativePicking(true);
    setError(null);
    try {
      const res = await fetch(`${apiRoot}/fs/pick-directory`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          initialPath: data?.currentPath || initialPath || '',
          title: isEn ? 'Select Local Git Repository Folder' : '选择本地 Git 仓库目录',
        }),
      }).then((r) => r.json()) as {
        ok?: boolean;
        value?: { cancelled?: boolean; path?: string | null };
        error?: { code?: string; message?: string };
      };
      if (!res?.ok) {
        setError(
          res?.error?.message
            || (isEn
              ? 'Native folder dialog is unavailable here. Please pick from the directory browser below.'
              : '当前环境无法打开系统目录弹窗，请直接用下方目录浏览器选择。'),
        );
        return;
      }
      if (res.value?.cancelled || !res.value?.path) {
        return;
      }
      onSelect(res.value.path);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setNativePicking(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label={isEn ? 'Select Local Directory' : '选择本地目录'}
      onClick={() => {
        if (!nativePicking) onClose();
      }}
    >
      <div
        className="flex max-h-[84vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg border border-ldvh-border bg-ldvh-panel shadow-xl"
        onClick={(event) => event.stopPropagation()}
      >
        {/* 标题栏 */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ldvh-border px-4 py-3">
          <div className="flex items-center gap-2">
            <FolderGit2 size={16} className="text-ldvh-accent" />
            <h3 className="text-sm font-semibold text-ldvh-text-primary">
              {isEn ? 'Select Local Git Repository Directory' : '选择本地 Git 仓库目录'}
            </h3>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={nativePicking}
              onClick={() => void handleOpenNativePicker()}
              className="inline-flex items-center gap-1.5 rounded-md border border-ldvh-border bg-ldvh-bg px-2.5 py-1 text-xs font-medium text-ldvh-text-primary hover:border-ldvh-accent/60 disabled:opacity-50"
            >
              {nativePicking ? <Loader2 size={13} className="animate-spin" /> : <Monitor size={13} />}
              {nativePicking
                ? (isEn ? 'Waiting for dialog…' : '等待系统选择…')
                : (isEn ? 'System Folder Dialog' : '打开系统选择器')}
            </button>
            <button
              type="button"
              onClick={onClose}
              disabled={nativePicking}
              aria-label={isEn ? 'Close' : '关闭'}
              className="rounded p-1 text-ldvh-text-secondary hover:bg-ldvh-bg hover:text-ldvh-text-primary disabled:opacity-40"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* 快捷根目录 */}
        {data && data.roots.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-ldvh-border/70 bg-ldvh-bg/40 px-4 py-2">
            {data.roots.map((root) => {
              const active = data.currentPath === root.path;
              return (
                <button
                  key={root.id}
                  type="button"
                  onClick={() => {
                    setFilterText('');
                    void loadDirectory(root.path, showHidden);
                  }}
                  className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs transition-colors ${
                    active
                      ? 'border-ldvh-accent bg-ldvh-accent/15 text-ldvh-accent'
                      : 'border-ldvh-border bg-ldvh-panel text-ldvh-text-secondary hover:text-ldvh-text-primary'
                  }`}
                >
                  {root.kind === 'home' ? <Home size={11} /> : root.kind === 'drive' ? <HardDrive size={11} /> : <Folder size={11} />}
                  <span>{isEn ? root.labelEn : root.label}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* 路径、上级、过滤与隐藏开关 */}
        <div className="flex flex-wrap items-center gap-2 border-b border-ldvh-border/70 px-4 py-2.5">
          <button
            type="button"
            disabled={!data?.parentPath || loading}
            onClick={() => {
              if (data?.parentPath) {
                setFilterText('');
                void loadDirectory(data.parentPath, showHidden);
              }
            }}
            className="inline-flex items-center gap-1 rounded border border-ldvh-border bg-ldvh-bg px-2 py-1 text-xs text-ldvh-text-primary hover:border-ldvh-accent/60 disabled:opacity-40"
          >
            <ArrowUp size={13} />
            {isEn ? 'Up' : '上级'}
          </button>

          <div
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded border border-ldvh-border/80 bg-ldvh-bg px-2.5 py-1 font-mono text-xs text-ldvh-text-primary"
            title={data?.currentPath}
          >
            <span className="truncate">{data?.currentPath || '…'}</span>
            {data?.isGitRepo && (
              <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.5 font-sans text-[10px] font-medium text-emerald-600 dark:text-emerald-300">
                Git
              </span>
            )}
          </div>

          <div className="relative w-40">
            <Search size={12} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-ldvh-text-secondary" />
            <input
              type="text"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder={isEn ? 'Filter folders…' : '过滤目录名…'}
              className="w-full rounded border border-ldvh-border bg-ldvh-bg py-1 pl-6 pr-2 text-xs text-ldvh-text-primary focus:border-ldvh-accent focus:outline-none"
            />
          </div>

          <label className="inline-flex cursor-pointer items-center gap-1 text-xs text-ldvh-text-secondary select-none">
            <input
              type="checkbox"
              checked={showHidden}
              onChange={(e) => setShowHidden(e.target.checked)}
              className="rounded border-ldvh-border accent-ldvh-accent"
            />
            {isEn ? 'Hidden' : '隐藏目录'}
          </label>
        </div>

        {/* 错误提示 */}
        {error && (
          <div className="border-b border-rose-500/30 bg-rose-500/10 px-4 py-2 text-xs text-rose-600 dark:text-rose-300">
            {error}
          </div>
        )}

        {/* 目录列表 */}
        <div className="min-h-[240px] flex-1 overflow-y-auto px-2 py-2">
          {loading ? (
            <div className="flex h-48 items-center justify-center gap-2 text-xs text-ldvh-text-secondary">
              <Loader2 size={15} className="animate-spin" />
              {isEn ? 'Loading directories…' : '正在读取目录…'}
            </div>
          ) : filteredEntries.length === 0 ? (
            <div className="flex h-48 items-center justify-center text-xs text-ldvh-text-secondary">
              {isEn ? 'No subdirectories found.' : '当前目录下没有匹配的文件夹。'}
            </div>
          ) : (
            <div className="flex flex-col gap-0.5">
              {filteredEntries.map((entry) => (
                <div
                  key={entry.path}
                  className="group flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5 hover:bg-ldvh-bg/80"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setFilterText('');
                      void loadDirectory(entry.path, showHidden);
                    }}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left text-xs text-ldvh-text-primary"
                  >
                    {entry.isGitRepo ? (
                      <FolderGit2 size={15} className="shrink-0 text-emerald-500" />
                    ) : (
                      <Folder size={15} className="shrink-0 text-ldvh-text-secondary" />
                    )}
                    <span className="truncate font-mono">{entry.name}</span>
                    {entry.isGitRepo && (
                      <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-300">
                        {isEn ? 'Git Repo' : 'Git 仓库'}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => onSelect(entry.path)}
                    className={`shrink-0 rounded border px-2 py-0.5 text-[11px] font-medium transition-opacity ${
                      entry.isGitRepo
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/20 dark:text-emerald-300'
                        : 'border-ldvh-border bg-ldvh-panel text-ldvh-text-secondary opacity-0 group-hover:opacity-100 hover:text-ldvh-text-primary'
                    }`}
                  >
                    {isEn ? 'Select' : '选择'}
                  </button>
                </div>
              ))}
              {data?.truncated && (
                <div className="px-2.5 py-2 text-center text-[11px] text-ldvh-text-secondary">
                  {isEn ? 'Showing first 500 directories. Use the filter box to narrow down.' : '仅显示前 500 个子目录，可使用上方过滤框缩小范围。'}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 底部操作栏 */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ldvh-border bg-ldvh-bg/40 px-4 py-3">
          <div className="min-w-0 flex-1 truncate text-xs text-ldvh-text-secondary">
            {data?.isGitRepo
              ? (isEn ? 'Current folder is a Git repository.' : '当前目录包含 .git，可直接选择。')
              : (isEn ? 'Double-click or click a folder to enter; you can still select the current path.' : '点击文件夹进入下一级，也可以直接选择当前目录。')}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-ldvh-border bg-ldvh-panel px-3 py-1.5 text-xs font-medium text-ldvh-text-secondary hover:text-ldvh-text-primary"
            >
              {isEn ? 'Cancel' : '取消'}
            </button>
            <button
              type="button"
              disabled={!data?.currentPath}
              onClick={() => {
                if (data?.currentPath) onSelect(data.currentPath);
              }}
              className="inline-flex items-center gap-1.5 rounded-md bg-ldvh-accent px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
            >
              <Check size={13} />
              {isEn ? 'Select Current Folder' : '选择当前目录'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
