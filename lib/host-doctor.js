import { execFile, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { getHostAdapter } from "../adapters/_contract.js";
import { createDataPathResolver } from "./data-paths.js";
import { resolveGovernanceScope } from "./governance-scope.js";
import { inspectCandidate } from "./governed-projects.js";
import { currentRouteValuesFromShellEnvironment } from "./session-signature.js";
import { inspectSharedGitGateRuntime } from "./shared-git-gate-runtime.js";

const run = promisify(execFile);
const CODEX_PLUGIN_ID = "ldvh@ldvh-local";
const CODEX_COMMAND = process.platform === "win32" ? "codex.exe" : "codex";
const RUN_OPTIONS = { encoding: "utf8", timeout: 5000, windowsHide: true, maxBuffer: 1024 * 1024 };

function check(id, status, message, details) {
  return { id, status, message, ...(details === undefined ? {} : { details }) };
}

function listCodexHooks(cwd, env) {
  return new Promise((resolveResult) => {
    const child = spawn(CODEX_COMMAND, ["--no-daemon", "app-server", "--stdio"], {
      cwd, env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
    });
    const reader = createInterface({ input: child.stdout });
    let settled = false;
    const timer = setTimeout(() => finish(null), RUN_OPTIONS.timeout);
    function finish(value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reader.close();
      child.stdin.end();
      child.kill();
      resolveResult(value);
    }
    function send(frame) {
      child.stdin.write(JSON.stringify(frame) + "\n");
    }
    child.once("error", () => finish(null));
    child.once("exit", () => finish(null));
    child.stdin.once("error", () => finish(null));
    reader.on("line", (line) => {
      let reply;
      try { reply = JSON.parse(line); } catch { return; }
      if (reply.id === 1) {
        if (reply.error) return finish(null);
        send({ method: "initialized" });
        send({ id: 2, method: "hooks/list", params: { cwds: [cwd] } });
      }
      if (reply.id === 2) {
        const data = reply.result?.data;
        finish(Array.isArray(data) ? data.flatMap((entry) => entry.hooks ?? [])
          .filter((hook) => /[\\/]ldvh[\\/].*[\\/]hooks[\\/]codex\.json$/i.test(hook.sourcePath))
          .map(({ eventName, trustStatus, enabled }) => ({ eventName, trustStatus, enabled })) : null);
      }
    });
    send({ id: 1, method: "initialize", params: {
      clientInfo: { name: "ldvh-doctor", version: "1" }, capabilities: { experimentalApi: true },
    } });
  });
}

async function probeCodex(inspected, cwd, repoRoot) {
  const env = { ...process.env, CODEX_HOME: inspected.codexHome };
  const installed = await run(CODEX_COMMAND, ["--no-daemon", "plugin", "list", "--marketplace", "ldvh-local", "--json"], {
    ...RUN_OPTIONS, cwd, env,
  }).then(({ stdout }) => JSON.parse(stdout).installed?.find((plugin) => plugin.pluginId === CODEX_PLUGIN_ID) ?? false)
    .catch(() => null);
  const installation = installed
    ? check("adapter", installed.enabled === true ? "passed" : "failed", "已核对 Codex 原生插件启用状态", {
      pluginId: installed.pluginId, version: installed.version, enabled: installed.enabled,
    })
    : inspected.mcpConfigured
      ? check("adapter", "passed", "找到 Codex 的 LDVH 直连配置")
      : check("adapter", installed === false ? "failed" : "unavailable", "未能从 Codex 确认 LDVH 已启用");
  if (!installed || installed.enabled !== true) {
    return [installation, check("host_hooks", inspected.mcpConfigured ? "not_applicable" : "unavailable", "原生 Hook 状态需要已启用的插件")];
  }
  const [hooks, expected] = await Promise.all([
    listCodexHooks(cwd, env),
    readFile(join(repoRoot, "hooks", "codex.json"), "utf8")
      .then((text) => Object.keys(JSON.parse(text).hooks ?? {}).map((name) => name.toLowerCase()))
      .catch(() => []),
  ]);
  if (hooks === null) return [installation, check("host_hooks", "unavailable", "Codex 未返回 Hook 状态")];
  const reported = new Set(hooks.map((hook) => String(hook.eventName).toLowerCase()));
  const missing = expected.filter((name) => !reported.has(name));
  const ready = expected.length > 0 && missing.length === 0
    && hooks.every((hook) => ["trusted", "managed"].includes(hook.trustStatus) && hook.enabled !== false);
  return [installation, check("host_hooks", ready ? "passed" : "failed", ready
    ? "Codex 已确认 LDVH Hooks 可运行" : "Codex 插件 Hooks 缺失、待审核或已禁用", { hooks, missing })];
}

async function probeAdapter(adapter, options, cwd) {
  try {
    const inspected = await adapter.inspect(options);
    if (adapter.host === "codex") return await probeCodex(inspected, cwd, options.repoRoot);
    const deployable = adapter.host === "dsh" ? inspected.ready : inspected.realDirectory && inspected.upToDate;
    return [
      check("adapter", deployable ? "passed" : "failed", adapter.host === "dsh"
        ? "核对 DSH 插件包和看板产物" : "核对 Antigravity 部署目录与版本", inspected),
      check("host_hooks", adapter.capabilities.hooks ? "unavailable" : "not_applicable", adapter.capabilities.hooks
        ? "请从宿主会话的 Hook 事件确认实时加载状态" : "当前宿主适配器未提供自动召回 Hook"),
    ];
  } catch {
    return [check("adapter", "unavailable", "无法读取宿主部署状态")];
  }
}

async function probeProject(dataPath, cwd, repoRoot, runnerPath) {
  const root = await run("git", ["rev-parse", "--show-toplevel"], { ...RUN_OPTIONS, cwd })
    .then(({ stdout }) => stdout.trim()).catch(() => null);
  if (!root || !isAbsolute(root)) return [check("project", "failed", "当前位置没有可识别的 Git 工作树")];
  const sharedRuntime = await inspectSharedGitGateRuntime({ dataPath });
  const expectedHookTarget = sharedRuntime.valid
    ? { expectedRunnerPath: sharedRuntime.runnerPath, expectedWorkspaceRoot: sharedRuntime.workspaceRoot }
    : { expectedRunnerPath: runnerPath, expectedWorkspaceRoot: repoRoot };
  const [scope, project] = await Promise.all([
    resolveGovernanceScope(dataPath, root),
    inspectCandidate(root, expectedHookTarget),
  ]);
  const scopeStatus = { governed: "passed", not_governed: "failed", unavailable: "unavailable" }[scope.state] ?? "unavailable";
  const checks = [check("project", scopeStatus, "核对当前 Git 工作树与 LDVH 管辖登记", { root, ...scope })];
  if (!project.ok) return [...checks, check("git_hooks", "unavailable", project.error?.message ?? "无法检查 Git Hooks")];
  const { factSource, hook } = project.value;
  return [
    ...checks,
    check("facts", factSource.state === "ready" ? "passed" : "failed", "核对当前工作树的事实源", factSource),
    check("git_hooks", hook.state === "managed" ? "passed" : "failed", "核对 Git Gate 的归属、路径和两个 Hook", hook),
  ];
}

async function probeDashboard(dataPath) {
  try {
    const runtime = JSON.parse(await readFile(dataPath("ldvh", "runtime.json"), "utf8"));
    if (!Number.isInteger(runtime.port) || runtime.port < 1 || runtime.port > 65535) throw new Error("invalid port");
    const base = `http://127.0.0.1:${runtime.port}`;
    const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(1800), redirect: "error" });
    const health = response.ok ? await response.json() : null;
    if (health?.ok !== true || health.pid !== runtime.pid) throw new Error("runtime identity does not match");
    return check("dashboard", health.webEnabled === true ? "passed" : "not_applicable", "核对本机看板运行状态", {
      port: runtime.port, webEnabled: health.webEnabled === true,
    });
  } catch {
    return check("dashboard", "unavailable", "当前数据目录未发现可达的 LDVH 看板");
  }
}

export async function runHostDoctor({ host, repoRoot, runnerPath, cwd = process.cwd(), target, dataPath = createDataPathResolver() } = {}) {
  const adapter = getHostAdapter(host);
  if (!adapter) return { ok: false, error: { code: "unknown_host", message: "未知的 LDVH 宿主" } };
  const projectPath = resolve(cwd);
  const options = { repoRoot };
  if (target) options[host === "codex" ? "codexHome" : "targetDir"] = target;
  const [deployment, dashboard, signature] = await Promise.all([
    probeAdapter(adapter, options, projectPath),
    probeDashboard(dataPath),
    currentRouteValuesFromShellEnvironment({ cwd: projectPath }).catch(() => null),
  ]);
  const deployedRoot = host === "antigravity" && deployment[0]?.details?.realDirectory
    ? deployment[0].details.targetDir : null;
  const project = await probeProject(dataPath, projectPath, deployedRoot ?? repoRoot,
    deployedRoot ? join(deployedRoot, "lib", "git-gate-runner.js") : runnerPath);
  const eventType = signature?.value?.eventType ?? "";
  const activeHost = eventType.startsWith("codex/") ? "codex"
    : eventType.startsWith("antigravity/") ? "antigravity" : process.env.DSH_SESSION_ID ? "dsh" : null;
  const checks = [
    ...deployment,
    ...project,
    activeHost === host && signature?.ok
      ? check("session_signature", "passed", "找到当前宿主的会话署名", signature.value)
      : check("session_signature", "unavailable", "请在目标宿主的活动会话中核对署名"),
    dashboard,
  ];
  return { ok: true, host, dataRoot: dataPath(), capabilities: adapter.capabilities, checks };
}
