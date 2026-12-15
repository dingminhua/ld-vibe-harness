import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  ExternalLink,
  FolderOpen,
  FolderPlus,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Wrench,
} from 'lucide-react';
import { useI18n } from '@/i18n/context';
import { PROJECT_COLOR_KEYS, projectColorVar, type ProjectColorKey } from '@/shared/projectColors';
import { useProjectScope } from '@/utils/projectContext';

interface PluginSettings {
  webEnabled: boolean;
  injectionBudgetTier: number;
  experienceAccumulationEnabled: boolean;
}

interface RuntimeInfo {
  webUrl?: string | null;
  lanUrls?: string[];
  listenHost?: string;
  dataDir?: string;
  port?: number;
  pid?: number;
  platform?: string;
}

interface GovernedProjectEntry {
  id: string;
  path: string;
  name?: string;
  color?: string;
  status?: {
    projectRoot?: string;
    gitCommonDir?: string;
    factSource?: { state?: string; detail?: string };
    hook?: { state?: string; detail?: string; version?: string; expectedVersion?: string };
    error?: { code?: string; message?: string };
  };
}

const API_ROOT = `${import.meta.env?.BASE_URL ?? '/'}api`;
const BUDGET_TIERS = [10, 20, 30, 40, 50] as const;

const DEFAULT_SETTINGS: PluginSettings = {
  webEnabled: true,
  injectionBudgetTier: 10,
  experienceAccumulationEnabled: true,
};

function deriveProjectIdFromPath(projectPath: string): string {
  const clean = projectPath.trim().replace(/[\\/]+$/, '');
  const base = clean.split(/[\\/]/).pop() || 'project';
  const normalized = base.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return normalized || 'project';
}

async function postJson<T = Record<string, unknown>>(path: string, body: Record<string, unknown>): Promise<T> {
  const response = await fetch(`${API_ROOT}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return response.json() as Promise<T>;
}

export default function Settings() {
  const { locale } = useI18n();
  const isEn = locale === 'en';
  const { reloadProjects } = useProjectScope();

  const [settings, setSettings] = useState<PluginSettings>(DEFAULT_SETTINGS);
  const [runtime, setRuntime] = useState<RuntimeInfo>({});
  const [projects, setProjects] = useState<GovernedProjectEntry[]>([]);
  const [defaultProjectId, setDefaultProjectId] = useState('');
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const [newPath, setNewPath] = useState('');
  const [newId, setNewId] = useState('');
  const [inspectSummary, setInspectSummary] = useState<string | null>(null);
  const [busyProject, setBusyProject] = useState<string | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<{
    projectId: string;
    action: 'uninstall-hook' | 'unregister';
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [pickingDir, setPickingDir] = useState(false);

  const notify = useCallback((kind: 'ok' | 'error', text: string) => {
    setFeedback({ kind, text });
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [settingsRes, projectsRes] = await Promise.all([
        fetch(`${API_ROOT}/plugin-settings`).then((r) => r.json()),
        // 走三端（Host 代理、local-daemon 与独立 Web API）均已同源实现的 /governed-projects/with-colors：
        // 既能在 Host 与 Antigravity 侧返回项目颜色偏好，也能在独立 Express Web API 返回完整列表不 404。
        fetch(`${API_ROOT}/governed-projects/with-colors`).then((r) => r.json()),
      ]);
      if (settingsRes?.ok && settingsRes.settings) {
        setSettings({ ...DEFAULT_SETTINGS, ...settingsRes.settings });
        setRuntime(settingsRes.runtime ?? {});
      }
      if (projectsRes?.ok) {
        const list = projectsRes.value ?? projectsRes;
        setProjects(Array.isArray(list.projects) ? list.projects : []);
        setDefaultProjectId(String(list.defaultProjectId ?? ''));
      }
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const updateSettings = async (key: string, patch: Partial<PluginSettings>) => {
    setSavingKey(key);
    setFeedback(null);
    const optimistic = { ...settings, ...patch };
    setSettings(optimistic);
    try {
      const res = await postJson<{ ok?: boolean; settings?: PluginSettings; error?: unknown }>(
        '/plugin-settings',
        patch as Record<string, unknown>,
      );
      if (!res?.ok || !res.settings) {
        setSettings(settings);
        notify('error', typeof res?.error === 'string' ? res.error : (isEn ? 'Failed to save setting' : '保存设置失败'));
        return;
      }
      setSettings({ ...DEFAULT_SETTINGS, ...res.settings });
      notify('ok', isEn ? 'Settings saved.' : '设置已保存。');
    } catch (error) {
      setSettings(settings);
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setSavingKey(null);
    }
  };

  const refreshProjects = async () => {
    // 与 loadAll 同源：三端均实现 /governed-projects/with-colors，兼顾项目列表与颜色偏好。
    const res = await fetch(`${API_ROOT}/governed-projects/with-colors`).then((r) => r.json());
    if (res?.ok) {
      const list = res.value ?? res;
      setProjects(Array.isArray(list.projects) ? list.projects : []);
      setDefaultProjectId(String(list.defaultProjectId ?? ''));
    }
    reloadProjects();
  };

  const handlePickDirectory = async () => {
    setPickingDir(true);
    setFeedback(null);
    try {
      const res = await postJson<{
        ok?: boolean;
        value?: { cancelled?: boolean; path?: string | null };
        error?: { message?: string };
      }>('/fs/pick-directory', {
        initialPath: newPath.trim(),
        title: isEn ? 'Select Local Git Repository Folder' : '选择本地 Git 仓库目录',
      });
      if (!res?.ok) {
        notify('error', res?.error?.message || (isEn ? 'Failed to open system folder dialog.' : '无法打开系统目录选择框，请手动输入绝对路径。'));
        return;
      }
      if (res.value?.cancelled || !res.value?.path) {
        return;
      }
      const pickedPath = res.value.path;
      setNewPath(pickedPath);
      if (!newId.trim()) {
        setNewId(deriveProjectIdFromPath(pickedPath));
      }
      void handleInspectCandidate(pickedPath);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setPickingDir(false);
    }
  };

  const handleInspectCandidate = async (overridePath?: string) => {
    const trimmed = (overridePath ?? newPath).trim();
    if (!trimmed) {
      notify('error', isEn ? 'Please enter or select a local Git repository path.' : '请先输入或选择本地 Git 仓库绝对路径。');
      return;
    }
    setBusyProject('__inspect__');
    setInspectSummary(null);
    try {
      const res = await postJson<{
        ok?: boolean;
        value?: {
          projectRoot?: string;
          factSource?: { state?: string; detail?: string };
          hook?: { state?: string; detail?: string };
        };
        error?: { message?: string };
      }>('/governed-projects/inspect', { path: trimmed });
      if (!res?.ok || !res.value) {
        notify('error', res?.error?.message || (isEn ? 'Candidate check failed' : '候选仓库检查失败'));
        return;
      }
      const v = res.value;
      setInspectSummary(
        isEn
          ? `Root: ${v.projectRoot} | FactSource: ${v.factSource?.state} | Git Hook: ${v.hook?.state}`
          : `仓库根：${v.projectRoot} ｜ 事实源：${v.factSource?.state ?? 'unknown'} ｜ Git Hook：${v.hook?.state ?? 'unknown'}`,
      );
      if (!newId.trim() && v.projectRoot) {
        setNewId(deriveProjectIdFromPath(v.projectRoot));
      }
      notify('ok', isEn ? 'Repository check passed.' : '候选仓库检查通过。');
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusyProject(null);
    }
  };

  const handleInstallCandidate = async () => {
    const trimmed = newPath.trim();
    if (!trimmed) {
      notify('error', isEn ? 'Please enter a local Git repository path.' : '请先输入本地 Git 仓库绝对路径。');
      return;
    }
    const resolvedId = newId.trim() || deriveProjectIdFromPath(trimmed);
    setBusyProject('__install__');
    try {
      const res = await postJson<{ ok?: boolean; error?: { message?: string } }>('/governed-projects/install', {
        id: resolvedId,
        path: trimmed,
        human_confirmed: true,
      });
      if (!res?.ok) {
        notify('error', res?.error?.message || (isEn ? 'Install failed' : '登记并安装失败'));
        return;
      }
      setNewPath('');
      setNewId('');
      setInspectSummary(null);
      await refreshProjects();
      notify('ok', isEn ? `Governed project "${resolvedId}" registered and Git Hook installed.` : `已登记管辖项目「${resolvedId}」并安装 Git Gate Hook。`);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusyProject(null);
    }
  };

  const handleProjectInspect = async (project: GovernedProjectEntry) => {
    setBusyProject(project.id);
    try {
      const res = await postJson<{
        ok?: boolean;
        value?: {
          factSource?: { state?: string; detail?: string };
          hook?: { state?: string; detail?: string };
        };
        error?: { message?: string };
      }>('/governed-projects/inspect', { path: project.path });
      if (!res?.ok || !res.value) {
        notify('error', res?.error?.message || (isEn ? 'Inspection failed' : '项目检查失败'));
        return;
      }
      await refreshProjects();
      notify(
        'ok',
        isEn
          ? `${project.id}: factSource=${res.value.factSource?.state}, hook=${res.value.hook?.state}`
          : `「${project.id}」检查完成：事实源=${res.value.factSource?.state}，Git Hook=${res.value.hook?.state}`,
      );
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusyProject(null);
    }
  };

  const handleProjectInstallHook = async (project: GovernedProjectEntry) => {
    setBusyProject(project.id);
    try {
      const res = await postJson<{ ok?: boolean; error?: { message?: string } }>('/governed-projects/install', {
        id: project.id,
        path: project.path,
        human_confirmed: true,
      });
      if (!res?.ok) {
        notify('error', res?.error?.message || (isEn ? 'Hook repair failed' : '安装/修复 Hook 失败'));
        return;
      }
      await refreshProjects();
      notify('ok', isEn ? `Updated Git Hook for ${project.id}.` : `已为「${project.id}」安装/修复 Git Gate Hook。`);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusyProject(null);
    }
  };

  const handleUninstallHook = async (project: GovernedProjectEntry) => {
    setPendingConfirm(null);
    setBusyProject(project.id);
    try {
      const res = await postJson<{ ok?: boolean; error?: { message?: string } }>('/governed-projects/uninstall-hook', {
        path: project.path,
        human_confirmed: true,
      });
      if (!res?.ok) {
        notify('error', res?.error?.message || (isEn ? 'Uninstall hook failed' : '卸载 Hook 失败'));
        return;
      }
      await refreshProjects();
      notify('ok', isEn ? `Uninstalled Git Hook for ${project.id}.` : `已卸载「${project.id}」的 Git Gate Hook。`);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusyProject(null);
    }
  };

  const handleUnregister = async (project: GovernedProjectEntry) => {
    setPendingConfirm(null);
    setBusyProject(project.id);
    try {
      const remaining = projects.filter((p) => p.id !== project.id);
      const nextDefaultProjectId = project.id === defaultProjectId && remaining.length > 0
        ? remaining[0].id
        : undefined;
      const res = await postJson<{ ok?: boolean; error?: { message?: string } }>('/governed-projects/unregister', {
        id: project.id,
        path: project.path,
        ...(nextDefaultProjectId ? { nextDefaultProjectId } : {}),
        human_confirmed: true,
      });
      if (!res?.ok) {
        notify('error', res?.error?.message || (isEn ? 'Unregister failed' : '取消管辖失败'));
        return;
      }
      await refreshProjects();
      notify('ok', isEn ? `Unregistered "${project.id}".` : `已取消管辖「${project.id}」。`);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusyProject(null);
    }
  };

  const handleColorChange = async (project: GovernedProjectEntry, color: ProjectColorKey | null) => {
    setBusyProject(project.id);
    try {
      const res = await postJson<{ ok?: boolean; error?: { message?: string } }>('/governed-projects/color', {
        projectId: project.id,
        color,
      });
      if (!res?.ok) {
        notify('error', res?.error?.message || (isEn ? 'Failed to update color' : '颜色更新失败'));
        return;
      }
      await refreshProjects();
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusyProject(null);
    }
  };

  const copyText = async (key: string, text?: string | null) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((current) => (current === key ? null : current)), 1800);
    } catch {
      void 0;
    }
  };

  const effectiveWebUrl = runtime.webUrl || `${window.location.origin}${import.meta.env?.BASE_URL ?? '/ldvh/'}`;
  const lanUrls = Array.isArray(runtime.lanUrls) ? runtime.lanUrls : [];

  const switchItems: Array<{
    key: keyof PluginSettings;
    group: 'experience';
    title: string;
    desc: string;
  }> = [
    {
      key: 'experienceAccumulationEnabled',
      group: 'experience',
      title: isEn ? 'Experience accumulation (Pitfalls)' : '积累经验（Pitfall 沉淀）',
      desc: isEn
        ? 'Allow delegated experience recorder or main agent to persist reusable pitfalls.'
        : '允许主控或授权的经验记录子代理将排障踩坑沉淀为 Pitfall 经验卡片。',
    },
  ];

  const renderToggleRow = (item: (typeof switchItems)[number]) => {
    const checked = Boolean(settings[item.key]);
    const busy = savingKey === item.key;
    return (
      <div
        key={item.key}
        className="flex items-start justify-between gap-4 rounded-md border border-ldvh-border/70 bg-ldvh-bg/60 px-3.5 py-3"
      >
        <div className="min-w-0 flex-1">
          <div className="ldvh-card-title text-sm">{item.title}</div>
          <p className="ldvh-caption mt-0.5">{item.desc}</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={checked}
          disabled={busy || loading}
          onClick={() => void updateSettings(item.key, { [item.key]: !checked })}
          className={`relative mt-0.5 inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
            checked
              ? 'border-ldvh-accent bg-ldvh-accent'
              : 'border-ldvh-border bg-ldvh-panel'
          } ${busy ? 'opacity-60' : ''}`}
        >
          <span
            className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
              checked ? 'translate-x-6' : 'translate-x-1'
            }`}
          />
        </button>
      </div>
    );
  };

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-5 sm:px-6 sm:py-6">
      {feedback && (
        <div
          role="status"
          className={`flex items-center gap-2 rounded-lg border px-4 py-2.5 text-sm ${
            feedback.kind === 'ok'
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300'
              : 'border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-300'
          }`}
        >
          {feedback.kind === 'ok' ? <CheckCircle2 size={16} /> : <ShieldAlert size={16} />}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* 1. 本地服务状态 */}
      <section className="rounded-lg border border-ldvh-border bg-ldvh-panel p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="ldvh-section-title">{isEn ? 'Local Service Status' : '本地服务状态'}</h2>
            <p className="ldvh-caption mt-0.5">
              {isEn ? 'Served by LDVH local service.' : '由 LDVH 本地服务承载。'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void loadAll()}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-ldvh-border bg-ldvh-bg px-3 py-1.5 text-xs font-medium text-ldvh-text-secondary hover:text-ldvh-text-primary"
            >
              <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
              {isEn ? 'Refresh' : '刷新'}
            </button>
            <button
              type="button"
              onClick={() => void copyText('main', effectiveWebUrl)}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-ldvh-border bg-ldvh-bg px-3 py-1.5 text-xs font-medium text-ldvh-text-secondary hover:text-ldvh-text-primary"
            >
              <Copy size={13} />
              {copiedKey === 'main' ? (isEn ? 'Copied' : '已复制') : (isEn ? 'Copy URL' : '复制地址')}
            </button>
            <a
              href={effectiveWebUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md bg-ldvh-accent px-3 py-1.5 text-xs font-medium text-white hover:opacity-90"
            >
              <ExternalLink size={13} />
              {isEn ? 'Open in Browser' : '在浏览器打开'}
            </a>
          </div>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <div className="min-w-0 rounded-md border border-ldvh-border/60 bg-ldvh-bg/60 px-3 py-2">
            <div className="ldvh-caption">{isEn ? 'Web URL' : 'Web 地址'}</div>
            <div className="ldvh-meta-primary mt-0.5 truncate">{effectiveWebUrl}</div>
          </div>
          <div className="min-w-0 rounded-md border border-ldvh-border/60 bg-ldvh-bg/60 px-3 py-2">
            <div className="ldvh-caption">{isEn ? 'Plugin Data Directory' : '插件数据目录'}</div>
            <div className="ldvh-meta-primary mt-0.5 truncate" title={runtime.dataDir}>
              {runtime.dataDir || '—'}
            </div>
          </div>
          <div className="min-w-0 rounded-md border border-ldvh-border/60 bg-ldvh-bg/60 px-3 py-2">
            <div className="ldvh-caption">{isEn ? 'Daemon PID / Port' : '守护进程 PID / 端口'}</div>
            <div className="ldvh-meta-primary mt-0.5">
              {runtime.pid ?? '—'} / {runtime.port ?? '—'} {runtime.listenHost ? `(${runtime.listenHost})` : ''}
            </div>
          </div>
        </div>
        {lanUrls.length > 0 && (
          <div className="mt-3 rounded-md border border-ldvh-border/60 bg-ldvh-bg/60 px-3 py-2.5">
            <div className="ldvh-caption mb-1.5">{isEn ? 'LAN Access URLs' : '局域网访问地址（LAN）'}</div>
            <div className="flex flex-col gap-1.5">
              {lanUrls.map((lanUrl) => (
                <div key={lanUrl} className="flex flex-wrap items-center justify-between gap-2">
                  <a
                    href={lanUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ldvh-meta-primary min-w-0 max-w-full truncate text-ldvh-accent hover:underline"
                  >
                    {lanUrl}
                  </a>
                  <button
                    type="button"
                    onClick={() => void copyText(lanUrl, lanUrl)}
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-ldvh-border bg-ldvh-panel px-2 py-0.5 text-[11px] text-ldvh-text-secondary hover:text-ldvh-text-primary"
                  >
                    <Copy size={11} />
                    {copiedKey === lanUrl ? (isEn ? 'Copied' : '已复制') : (isEn ? 'Copy' : '复制')}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* 2. 自主召回预算 */}
      <section className="rounded-lg border border-ldvh-border bg-ldvh-panel p-5">
        <h2 className="ldvh-section-title">{isEn ? 'Recall Budget' : '自主召回预算'}</h2>
        <p className="ldvh-caption mt-0.5">
          {isEn
            ? 'Control the maximum context size (KB) injected by the PreInvocation hook each turn.'
            : '控制每轮对话自主召回注入的上下文上限（KB）。'}
        </p>

        <div className="mt-4">
          <div className="ldvh-caption-strong mb-2">{isEn ? 'Injection Budget Tier' : '自主召回注入预算档位'}</div>
          <div className="flex flex-wrap gap-2">
            {BUDGET_TIERS.map((tier) => {
              const active = settings.injectionBudgetTier === tier;
              return (
                <button
                  key={tier}
                  type="button"
                  disabled={savingKey === 'injectionBudgetTier' || loading}
                  onClick={() => void updateSettings('injectionBudgetTier', { injectionBudgetTier: tier })}
                  className={`whitespace-nowrap rounded-md border px-3.5 py-1.5 font-mono text-xs font-medium transition-colors ${
                    active
                      ? 'border-ldvh-accent bg-ldvh-accent/15 text-ldvh-accent'
                      : 'border-ldvh-border bg-ldvh-bg text-ldvh-text-secondary hover:text-ldvh-text-primary'
                  }`}
                >
                  {tier} KB
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* 3. 经验积累 */}
      <section className="rounded-lg border border-ldvh-border bg-ldvh-panel p-5">
        <h2 className="ldvh-section-title">{isEn ? 'Experience Accumulation' : '经验积累'}</h2>
        <p className="ldvh-caption mt-0.5">
          {isEn
            ? 'Control whether agents persist verified pitfalls and recurring workarounds into ldvh-base/pitfalls/.'
            : '控制是否允许主控或授权的经验记录子代理将已验证的排障踩坑与反复卡点沉淀为 Pitfall 经验。'}
        </p>

        <div className="mt-4 flex flex-col gap-2.5">
          {switchItems.filter((item) => item.group === 'experience').map(renderToggleRow)}
        </div>
      </section>

      {/* 4. 管辖项目管理 */}
      <section className="rounded-lg border border-ldvh-border bg-ldvh-panel p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="ldvh-section-title">{isEn ? 'Governed Projects & Git Gate' : '管辖项目与 Git Gate 管理'}</h2>
            <p className="ldvh-caption mt-0.5">
              {isEn
                ? 'Register local Git roots, inspect ldvh-base/ & Git hooks, and assign project accent colors.'
                : '登记本地 Git 仓库根目录、检查 ldvh-base/ 与 Git Gate Hook 状态，并可设置项目色标。'}
            </p>
          </div>
          <span className="ldvh-meta shrink-0 whitespace-nowrap">
            {isEn ? `${projects.length} registered` : `共 ${projects.length} 个项目`}
          </span>
        </div>

        {/* 新增登记表单 */}
        <div className="mt-4 rounded-md border border-ldvh-border/80 bg-ldvh-bg/60 p-4">
          <div className="ldvh-caption-strong mb-2.5 flex items-center gap-1.5">
            <FolderPlus size={14} />
            {isEn ? 'Register New Git Repository' : '新增管辖项目登记'}
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            <div className="md:col-span-2">
              <label className="ldvh-caption block mb-1">
                {isEn ? 'Local Git Repository Root (Absolute Path)' : '本地 Git 仓库根目录（绝对路径）'}
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={newPath}
                  onChange={(e) => setNewPath(e.target.value)}
                  placeholder={
                    runtime.platform === 'win32'
                      ? (isEn ? 'e.g. D:\\Projects\\my-repo' : '例如：D:\\Projects\\my-repo')
                      : (isEn ? 'e.g. /Users/you/Projects/my-repo' : '例如：/Users/you/Projects/my-repo')
                  }
                  className="min-w-[min(100%,14rem)] flex-1 rounded-md border border-ldvh-border bg-ldvh-panel px-3 py-1.5 font-mono text-xs text-ldvh-text-primary focus:border-ldvh-accent focus:outline-none"
                />
                <button
                  type="button"
                  disabled={busyProject !== null || pickingDir}
                  onClick={() => void handlePickDirectory()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-ldvh-border bg-ldvh-panel px-3 py-1.5 text-xs font-medium text-ldvh-text-primary hover:border-ldvh-accent/60 disabled:opacity-50"
                >
                  {pickingDir ? <Loader2 size={13} className="animate-spin" /> : <FolderOpen size={13} />}
                  {pickingDir ? (isEn ? 'Waiting…' : '等待选择…') : (isEn ? 'Browse…' : '选择目录')}
                </button>
              </div>
            </div>
            <div>
              <label className="ldvh-caption block mb-1">
                {isEn ? 'Project ID (Optional)' : '项目 ID（选填，留空自动推导）'}
              </label>
              <input
                type="text"
                value={newId}
                onChange={(e) => setNewId(e.target.value)}
                placeholder="my-repo"
                className="w-full rounded-md border border-ldvh-border bg-ldvh-panel px-3 py-1.5 font-mono text-xs text-ldvh-text-primary focus:border-ldvh-accent focus:outline-none"
              />
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busyProject !== null}
              onClick={() => void handleInspectCandidate()}
              className="rounded-md border border-ldvh-border bg-ldvh-panel px-3 py-1.5 text-xs font-medium text-ldvh-text-primary hover:border-ldvh-accent/50 disabled:opacity-50"
            >
              {isEn ? 'Inspect Candidate' : '检查候选仓库'}
            </button>
            <button
              type="button"
              disabled={busyProject !== null}
              onClick={() => void handleInstallCandidate()}
              className="rounded-md bg-ldvh-accent px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
            >
              {isEn ? 'Register & Install Hook' : '登记并安装 Git Hook'}
            </button>
            {inspectSummary && <span className="ldvh-meta min-w-0 break-words text-emerald-600 dark:text-emerald-300">{inspectSummary}</span>}
          </div>
        </div>

        {/* 已登记列表 */}
        <div className="mt-4 flex flex-col gap-3">
          {projects.length === 0 ? (
            <div className="rounded-md border border-dashed border-ldvh-border px-4 py-6 text-center ldvh-caption">
              {isEn ? 'No governed projects registered yet.' : '当前暂无已登记的管辖项目。'}
            </div>
          ) : (
            projects.map((project) => {
              const isBusy = busyProject === project.id;
              const factState = project.status?.factSource?.state ?? (project.status?.error ? 'invalid' : 'unknown');
              const hookState = project.status?.hook?.state ?? (project.status?.error ? 'invalid' : 'unknown');
              const isDefault = defaultProjectId === project.id;
              return (
                <div
                  key={project.id}
                  className="flex flex-col gap-2.5 rounded-md border border-ldvh-border bg-ldvh-bg/50 p-4"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: project.color ? projectColorVar(project.color as ProjectColorKey) : 'rgb(var(--ldvh-accent))' }}
                      />
                      <span className="ldvh-card-title break-all text-sm font-semibold">{project.id}</span>
                      {isDefault && (
                        <span className="shrink-0 whitespace-nowrap rounded border border-ldvh-accent/40 bg-ldvh-accent/10 px-1.5 py-0.5 text-[11px] font-medium text-ldvh-accent">
                          {isEn ? 'Default' : '默认'}
                        </span>
                      )}
                      <span className="ldvh-meta shrink-0 whitespace-nowrap rounded border border-ldvh-border px-1.5 py-0.5">
                        fact: {factState}
                      </span>
                      <span className="ldvh-meta shrink-0 whitespace-nowrap rounded border border-ldvh-border px-1.5 py-0.5">
                        hook: {hookState}
                      </span>
                    </div>
                    <div className="ldvh-meta mt-1 truncate" title={project.path}>
                      {project.path}
                    </div>
                    {project.status?.error?.message && (
                      <div className="mt-1 break-words text-xs text-rose-500">{project.status.error.message}</div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleProjectInspect(project)}
                      className="whitespace-nowrap rounded border border-ldvh-border bg-ldvh-panel px-2.5 py-1 text-xs text-ldvh-text-primary hover:border-ldvh-accent/50 disabled:opacity-50"
                    >
                      {isEn ? 'Inspect' : '检查'}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleProjectInstallHook(project)}
                      className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-ldvh-border bg-ldvh-panel px-2.5 py-1 text-xs text-ldvh-text-primary hover:border-ldvh-accent/50 disabled:opacity-50"
                    >
                      <Wrench size={12} className="shrink-0" />
                      {isEn ? 'Install / Repair Hook' : '安装 / 修复 Hook'}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setPendingConfirm(
                        pendingConfirm?.projectId === project.id && pendingConfirm.action === 'uninstall-hook'
                          ? null
                          : { projectId: project.id, action: 'uninstall-hook' },
                      )}
                      className="whitespace-nowrap rounded border border-ldvh-border bg-ldvh-panel px-2.5 py-1 text-xs text-ldvh-text-secondary hover:text-ldvh-text-primary disabled:opacity-50"
                    >
                      {isEn ? 'Uninstall Hook' : '卸载 Hook'}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setPendingConfirm(
                        pendingConfirm?.projectId === project.id && pendingConfirm.action === 'unregister'
                          ? null
                          : { projectId: project.id, action: 'unregister' },
                      )}
                      className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-xs text-rose-600 hover:bg-rose-500/20 disabled:opacity-50 dark:text-rose-300"
                    >
                      <Trash2 size={12} className="shrink-0" />
                      {isEn ? 'Unregister' : '取消管辖'}
                    </button>
                  </div>

                  {/* 内联二次确认条：兼容 Antigravity MCP App 沙盒 iframe（禁止 window.confirm） */}
                  {pendingConfirm?.projectId === project.id && (
                    <div
                      role="alertdialog"
                      className="flex flex-wrap items-center justify-between gap-2.5 rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-200"
                    >
                      <span className="min-w-0 flex-1 leading-relaxed">
                        {pendingConfirm.action === 'unregister'
                          ? (isEn
                              ? `Confirm unregistering "${project.id}"? This removes the registration and managed Git Hook; files in ldvh-base/ will not be deleted.`
                              : `确认取消管辖「${project.id}」吗？将移除管辖登记并卸载托管 Git Hook，仓库内的 ldvh-base/ 文件不会被删除。`)
                          : (isEn
                              ? `Confirm uninstalling the LDVH Git Gate Hook from "${project.id}"?`
                              : `确认卸载「${project.id}」的 LDVH Git Gate Hook 吗？`)}
                      </span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => setPendingConfirm(null)}
                          className="whitespace-nowrap rounded border border-ldvh-border bg-ldvh-panel px-2.5 py-1 text-xs font-medium text-ldvh-text-secondary hover:text-ldvh-text-primary disabled:opacity-50"
                        >
                          {isEn ? 'Cancel' : '取消'}
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void (
                            pendingConfirm.action === 'unregister'
                              ? handleUnregister(project)
                              : handleUninstallHook(project)
                          )}
                          className="whitespace-nowrap rounded bg-rose-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-50"
                        >
                          {pendingConfirm.action === 'unregister'
                            ? (isEn ? 'Confirm Unregister' : '确认取消管辖')
                            : (isEn ? 'Confirm Uninstall' : '确认卸载 Hook')}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* 项目色标 */}
                  <div className="flex flex-wrap items-center gap-1.5 border-t border-ldvh-border/50 pt-2.5">
                    <span className="ldvh-caption mr-1 shrink-0 whitespace-nowrap">{isEn ? 'Color:' : '颜色：'}</span>
                    {PROJECT_COLOR_KEYS.map((colorKey) => {
                      const active = project.color === colorKey;
                      return (
                        <button
                          key={colorKey}
                          type="button"
                          disabled={isBusy}
                          title={colorKey}
                          aria-label={`${project.id} ${colorKey}`}
                          onClick={() => void handleColorChange(project, active ? null : colorKey)}
                          className={`h-4 w-4 shrink-0 rounded-full transition-transform ${
                            active ? 'scale-110 ring-2 ring-ldvh-text-primary ring-offset-1 ring-offset-ldvh-bg' : 'opacity-70 hover:opacity-100'
                          }`}
                          style={{ backgroundColor: projectColorVar(colorKey) }}
                        />
                      );
                    })}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
