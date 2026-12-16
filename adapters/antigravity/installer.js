import { readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createDataPathResolver } from "../../lib/data-paths.js";
import { computePluginCodeFingerprint } from "../../server/local-daemon.js";
import { copyFileTo, linkDependencyDir, mirrorDir, pathKind, readJsonIfExists } from "../_fs.js";

export const host = "antigravity";
export const displayName = "Antigravity";
export const manifestPaths = Object.freeze(["plugin.json", "mcp_config.json", "hooks.json", "rules/AGENTS.md"]);
export const capabilities = Object.freeze({
  mcp: true,
  hooks: true,
  subagents: true,
  embeddedUi: true,
  webDashboard: true,
  gitGate: true,
});

const FILES = Object.freeze(["plugin.json", "mcp_config.json", "hooks.json", "package.json", "LICENSE"]);
const MIRRORED_DIRS = Object.freeze(["lib", "server", "hooks", "cli", "adapters", "rules", "skills", "agents", "assets"]);
const WEB_MIRRORED = Object.freeze(["api", "api-js", "shared", "shared-js", "src", "public", "scripts", "dist"]);
const WEB_FILES = Object.freeze([
  "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.json", "tsconfig.app.json",
  "tsconfig.node.json", "vite.config.ts", "tailwind.config.js", "postcss.config.js", "index.html",
]);
const OBSOLETE_LIB_FILES = Object.freeze([
  "host-automation-probe.js",
  "module-freshness.js",
  "subagent-result.js",
  "research-consult.js",
  "research-consult-tools.js",
  "review-ask.js",
  "review-ask-tool.js",
  "review-dispatch-template.js",
  "pending-asks.js",
  "codex-host-seams.js",
]);
const OBSOLETE_DIRS = Object.freeze(["plugin-specs"]);

async function readTextIfExists(filePath) {
  try {
    return await readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

export function defaultTargetDir() {
  return join(homedir(), ".gemini", "config", "plugins", "ldvh");
}

export async function inspect({ repoRoot, targetDir = defaultTargetDir() } = {}) {
  const root = resolve(repoRoot);
  const target = resolve(targetDir);
  const kind = await pathKind(target);
  const deployed = kind === "dir" ? await readJsonIfExists(join(target, "plugin.json")) : null;
  const source = await readJsonIfExists(join(root, "plugin.json"));
  const obsolete = [];
  for (const name of OBSOLETE_LIB_FILES) {
    if (await pathKind(join(target, "lib", name)) !== "missing") obsolete.push(name);
  }
  const obsoleteDirs = [];
  for (const name of OBSOLETE_DIRS) {
    if (await pathKind(join(target, name)) !== "missing") obsoleteDirs.push(name);
  }
  const sourceFingerprint = computePluginCodeFingerprint(root);
  const deployedFingerprint = kind === "dir" ? computePluginCodeFingerprint(target) : null;
  const sourceWebIndex = await readTextIfExists(join(root, "web", "dist", "index.html"));
  const deployedWebIndex = kind === "dir" ? await readTextIfExists(join(target, "web", "dist", "index.html")) : null;
  const webDistSynced = sourceWebIndex === null ? true : deployedWebIndex === sourceWebIndex;
  return {
    host,
    targetDir: target,
    targetKind: kind,
    realDirectory: kind === "dir",
    problems: kind === "symlink" ? ["目标是符号链接或 Junction，Antigravity 加载器会跳过，必须是真实目录"] : [],
    deployedVersion: deployed?.version ?? null,
    sourceVersion: source?.version ?? null,
    sourceFingerprint,
    deployedFingerprint,
    webDistSynced,
    upToDate: deployed?.version !== undefined
      && deployed?.version === source?.version
      && obsolete.length === 0
      && obsoleteDirs.length === 0
      && deployedFingerprint === sourceFingerprint
      && webDistSynced,
    obsoleteFiles: obsolete,
    obsoleteDirs,
    nodeModules: await pathKind(join(target, "node_modules")),
    webNodeModules: await pathKind(join(target, "web", "node_modules")),
  };
}

function plan() {
  return {
    files: [...FILES],
    mirroredDirs: [...MIRRORED_DIRS],
    webMirrored: WEB_MIRRORED.map((name) => `web/${name}`),
    webFiles: WEB_FILES.map((name) => `web/${name}`),
    removeObsolete: OBSOLETE_LIB_FILES.map((name) => `lib/${name}`),
    removeObsoleteDirs: [...OBSOLETE_DIRS],
    link: ["node_modules", "web/node_modules"],
  };
}

async function reloadRunningDaemonWeb(dataDir) {
  const dataPath = createDataPathResolver(dataDir);
  const runtimeFile = dataPath("ldvh", "runtime.json");
  let runtime;
  try {
    runtime = JSON.parse(await readFile(runtimeFile, "utf8"));
  } catch {
    return { attempted: false, reloaded: false, restarted: false, reason: "no_runtime_file" };
  }
  if (!runtime || typeof runtime.port !== "number" || typeof runtime.token !== "string") {
    return { attempted: false, reloaded: false, restarted: false, reason: "invalid_runtime_file" };
  }
  const hostAddr = typeof runtime.host === "string" && runtime.host.length > 0 ? runtime.host : "127.0.0.1";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(`http://${hostAddr}:${runtime.port}/admin/reload-web`, {
      method: "POST",
      headers: { "x-ldvh-token": runtime.token },
      signal: controller.signal,
    });
    if (res.ok) {
      return {
        attempted: true,
        reloaded: true,
        restarted: false,
        reason: "web_reloaded",
        pid: runtime.pid ?? null,
        note: "已热重载看板 Web API 子进程；若改动了 server/lib/hooks，请在 Antigravity 插件管理页刷新 MCP 服务",
      };
    }
    if (res.status === 404) {
      return {
        attempted: true,
        reloaded: false,
        restarted: false,
        reason: "legacy_daemon_no_reload_endpoint",
        pid: runtime.pid ?? null,
        note: "运行中的旧版 daemon 不支持热重载端点，未关停看板；请在 Antigravity 插件管理页刷新 MCP 服务",
      };
    }
    return {
      attempted: true,
      reloaded: false,
      restarted: false,
      reason: `http_${res.status}`,
      pid: runtime.pid ?? null,
    };
  } catch {
    return { attempted: true, reloaded: false, restarted: false, reason: "daemon_unreachable", pid: runtime.pid ?? null };
  } finally {
    clearTimeout(timer);
  }
}

export async function install({ repoRoot, targetDir = defaultTargetDir(), apply = false, dataDir, restartDaemon = true } = {}) {
  const root = resolve(repoRoot);
  const target = resolve(targetDir);
  const steps = plan();
  const state = await inspect({ repoRoot: root, targetDir: target });
  if (state.targetKind === "symlink") {
    return { ok: false, host, applied: false, error: { code: "target_is_link", message: state.problems[0] }, plan: steps };
  }
  if (apply !== true) {
    return { ok: true, host, applied: false, targetDir: target, plan: steps, note: "仅为演练；加 --apply 才会写入" };
  }
  if (target === root) {
    return { ok: false, host, applied: false, error: { code: "target_is_source", message: "目标目录不能就是源仓库" }, plan: steps };
  }
  for (const name of FILES) await copyFileTo(join(root, name), join(target, name));
  for (const name of MIRRORED_DIRS) await mirrorDir(join(root, name), join(target, name));
  for (const name of WEB_MIRRORED) {
    if (await pathKind(join(root, "web", name)) === "dir") await mirrorDir(join(root, "web", name), join(target, "web", name));
  }
  for (const name of WEB_FILES) {
    if (await pathKind(join(root, "web", name)) === "file") await copyFileTo(join(root, "web", name), join(target, "web", name));
  }
  const removed = [];
  for (const name of OBSOLETE_LIB_FILES) {
    const file = join(target, "lib", name);
    if (await pathKind(file) !== "missing") {
      await rm(file, { force: true });
      removed.push(`lib/${name}`);
    }
  }
  for (const name of OBSOLETE_DIRS) {
    const dir = join(target, name);
    if (await pathKind(dir) !== "missing") {
      await rm(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 });
      removed.push(name);
    }
  }
  const links = {
    nodeModules: await linkDependencyDir(join(root, "node_modules"), join(target, "node_modules")),
    webNodeModules: await linkDependencyDir(join(root, "web", "node_modules"), join(target, "web", "node_modules")),
  };
  const daemon = restartDaemon ? await reloadRunningDaemonWeb(dataDir) : { attempted: false, reloaded: false, restarted: false, reason: "skipped" };
  const after = await inspect({ repoRoot: root, targetDir: target });
  return { ok: after.realDirectory && after.upToDate, host, applied: true, targetDir: target, removed, links, daemon, state: after };
}

export function describeSetup({ repoRoot } = {}) {
  const cli = join(resolve(repoRoot ?? "."), "cli", "ldvh.mjs");
  return [
    "Antigravity 接入：",
    `1. 执行 node "${cli}" host setup --host antigravity --apply，把插件同步到 ${defaultTargetDir()}（必须是真实目录）。`,
    "2. 在 Antigravity 的插件管理页确认 LDVH 已启用，必要时刷新 MCP 服务。",
    "3. 在对话中调用 ldvh_open_dashboard 打开看板，或浏览器访问 http://127.0.0.1:3299/ldvh/。",
  ].join("\n");
}

export default { host, displayName, manifestPaths, capabilities, inspect, install, describeSetup };
