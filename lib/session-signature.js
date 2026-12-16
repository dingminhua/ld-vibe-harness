
import { decompressZstdStream } from "./zstd-compat.js";
import { authoritativeSignature, authoritativeSessionIdentity } from "./signature-channel.js";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile, realpath, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { resolvePluginDataRoot } from "./data-root.js";
import { codexRouteFromShell } from "./codex-session.js";

const execFileAsync = promisify(execFile);
const ACTIVE_GIT_SESSION_TTL_MS = 60_000;

function normalizeRepoPathForHash(targetPath) {
  const resolved = resolve(targetPath).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * 计算仓库 `gitCommonDir` 的稳定短哈希（16 hex），用于隔离跨仓库的 Git 会话分片。
 */
export function repoHashForGitCommonDir(gitCommonDir) {
  if (typeof gitCommonDir !== "string" || gitCommonDir.trim().length === 0) return null;
  return createHash("sha256").update(normalizeRepoPathForHash(gitCommonDir.trim()), "utf8").digest("hex").slice(0, 16);
}

/**
 * 只读解析工作目录所属的规范化 `gitCommonDir`，失败返回 null。
 */
export async function resolveGitCommonDirSafe(cwd) {
  if (typeof cwd !== "string" || cwd.trim().length === 0) return null;
  try {
    const { stdout } = await execFileAsync("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"], {
      encoding: "utf8",
      timeout: 5000,
      maxBuffer: 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    const raw = stdout.replace(/\r?\n$/, "").trim();
    if (!raw) return null;
    try {
      return await realpath(raw);
    } catch {
      return resolve(raw);
    }
  } catch {
    return null;
  }
}

/**
 * 计算当前仓库对应的会话署名分片路径：`~/.ldvh/ldvh/git-sessions/<repoHash>.json`。
 */
export function gitSessionShardPath({ gitCommonDir, dataRoot = resolvePluginDataRoot() } = {}) {
  const repoHash = repoHashForGitCommonDir(gitCommonDir);
  if (!repoHash || typeof dataRoot !== "string" || dataRoot.trim().length === 0) return null;
  return join(dataRoot.trim(), "ldvh", "git-sessions", `${repoHash}.json`);
}

const ROUTING_EVENT_TYPES = new Set(["model/selection", "request/context"]);

/**
 * 宿主判断（DSH 特有做法的适用面）。
 *
 * 两条通道的宿主判据不同，不能混用：
 * - 宿主进程内（currentRouteValues）：适配层 apply() 时显式声明 setActiveHost("dsh")。
 *   独立 MCP 工具服务（Antigravity / Codex 面）没有该声明，故即便继承了 DSH_*
 *   环境变量也不得误判为 DSH——否则 Antigravity 的 header 兜底会被错误关闭。
 * - 独立子进程（currentRouteValuesFromShellEnvironment，Git Hook）：新起进程没有
 *   适配层声明，只能由 DSH 注入的 DSH_* 环境信号判定，故用 isDshShellHost()。
 *
 * 判为 DSH 时才走 DSH 专属通道；Antigravity 侧的 header / env / 文件兜底在 DSH 下
 * 一律不启用，否则会把 DSH 提交署成 `antigravity/*`。
 */
let activeHost = null;
export function setActiveHost(host) {
  activeHost = typeof host === "string" && host.trim().length > 0 ? host.trim() : null;
}
export function getActiveHost() {
  return activeHost;
}
const DSH_HOST_SIGNALS = ["DSH_HOME", "DSH_SESSION_ID", "DSH_SESSION_JSONL", "DSH_SHELL"];

/** 宿主进程判据：只认显式声明，不认继承来的 DSH_* 环境信号。 */
export function isDshHost() {
  const declared = process.env.LDVH_HOST;
  if (typeof declared === "string" && declared.trim().length > 0) return declared.trim() === "dsh";
  return activeHost === "dsh";
}

/** 独立子进程判据（Git Hook）：LDVH_HOST 显式声明优先，否则由 DSH_* 环境信号判定。 */
export function isDshShellHost() {
  const declared = process.env.LDVH_HOST;
  if (typeof declared === "string" && declared.trim().length > 0) return declared.trim() === "dsh";
  if (activeHost !== null) return activeHost === "dsh";
  return DSH_HOST_SIGNALS.some((key) => typeof process.env[key] === "string" && process.env[key].length > 0);
}

export function extractSessionIdentityFromLines(lines) {
  for (const line of lines) {
    if (line.trim().length === 0) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof event !== "object" || event === null) continue;
    if (event.type !== "session") continue;
    const sessionId = event.id;
    if (typeof sessionId !== "string" || sessionId.length === 0) {
      return { ok: false, reason: "the session record carries no usable id" };
    }
    return {
      ok: true,
      value: {
        sessionId,
        origin: typeof event.origin === "string" ? event.origin : null,
        parentSession: typeof event.parentSession === "string" ? event.parentSession : null,
        delegationDepth: Number.isInteger(event.delegationDepth) ? event.delegationDepth : null
      }
    };
  }
  return { ok: false, reason: "session log carries no leading session record" };
}

export async function currentSessionIdentity(sessionPersistence, agent) {
  if (sessionPersistence === undefined || sessionPersistence === null) return { ok: false, reason: "sessionPersistence service is unavailable" };
  if (agent === undefined || agent?.session?.header === undefined) return { ok: false, reason: "caller session identity is unavailable" };
  const location = sessionPersistence.locate?.(agent.session.header);
  if (location === undefined || location === null) return { ok: false, reason: "persistence backend has no log location for this session" };
  if (location.kind !== "jsonl") return { ok: false, reason: `persistence backend "${location.kind}" is not the jsonl authority` };
  let text;
  try {
    text = await readSessionLogText(location.path);
  } catch (error) {
    return { ok: false, reason: `session log unreadable: ${String(error?.message ?? error)}` };
  }
  return extractSessionIdentityFromLines(splitJsonlLines(text));
}

export function extractRouteValuesFromLines(lines) {
  const events = [];
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (line.trim().length === 0) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      continue;
    }
  }
  return extractRouteValuesFromEvents(events);
}

export const ROUTE_SELECTION_RULE =
  "the authoritative route is the LAST model/selection or request/context event in the session log — on a mid-session model switch the later event wins";

export function extractRouteValuesFromEvents(events) {
  for (const event of events) {
    if (typeof event !== "object" || event === null) continue;
    const type = event.type;
    if (typeof type !== "string" || !ROUTING_EVENT_TYPES.has(type)) continue;
    const data = event.data;
    if (typeof data !== "object" || data === null) return { ok: false, reason: `routing event "${type}" carries no data object` };
    const provider = data.provider;
    const model = data.model;
    if (typeof provider !== "string" || provider.length === 0 || typeof model !== "string" || model.length === 0) {
      return { ok: false, reason: `routing event "${type}" lacks a provider/model pair` };
    }
    const value = { provider, model, eventType: type };
    if (Number.isInteger(event.seq)) value.seq = event.seq;
    return { ok: true, value };
  }
  return { ok: false, reason: "session has no model/selection or request/context routing events" };
}

export function splitJsonlLines(text) {
  return text.split("\n");
}

async function readSessionLogText(path) {
  const raw = await readFile(path);
  try {
    return (await decompressZstdStream(raw)).toString("utf8");
  } catch {
    return raw.toString("utf8");
  }
}

export async function currentRouteValues(sessionPersistence, agent) {
  const header = agent?.session?.header;
  if (header?.host === "codex") {
    return header.codexSession?.ok
      ? { ok: true, value: header.codexSession.value.route }
      : { ok: false, reason: header.codexSession?.reason ?? "Codex did not supply a verifiable session" };
  }
  // Antigravity 的 header 直读兜底：只在非 DSH 宿主下成立。
  // DSH 下 header.modelName 即使存在也不是权威路由，须回到 sessionPersistence 读会话记录。
  if (!isDshHost()) {
    const modelName = header?.modelName;
    if (typeof modelName === "string" && modelName.trim().length > 0) {
      return {
        ok: true,
        value: {
          provider: "antigravity",
          model: modelName.trim(),
          eventType: "antigravity/context",
        },
      };
    }
  }
  if (agent === undefined || agent?.session?.header === undefined) return { ok: false, reason: "caller session identity is unavailable" };
  return currentRouteValuesForSession(sessionPersistence, agent.session.header);
}

export async function currentRouteValuesForSession(sessionPersistence, session) {
  if (sessionPersistence === undefined || sessionPersistence === null) return { ok: false, reason: "sessionPersistence service is unavailable" };
  if (session === undefined || session === null) return { ok: false, reason: "session identity is unavailable" };
  const agent = { session: { header: session } };
  const viaHandle = await readRouteEventsViaHandle(sessionPersistence, agent.session.header);
  if (viaHandle !== undefined) return viaHandle;
  const location = sessionPersistence.locate?.(agent.session.header);
  if (location === undefined || location === null) return { ok: false, reason: "persistence backend has no log location for this session" };
  if (location.kind !== "jsonl") return { ok: false, reason: `persistence backend "${location.kind}" is not the jsonl authority` };
  let text;
  try {
    text = await readSessionLogText(location.path);
  } catch (error) {
    return { ok: false, reason: `session log unreadable: ${String(error?.message ?? error)}` };
  }
  return extractRouteValuesFromLines(splitJsonlLines(text));
}

async function readRouteEventsViaHandle(sessionPersistence, header) {
  const sessionId = header?.id;
  if (typeof sessionId !== "string" || sessionId.length === 0) return undefined;
  if (typeof sessionPersistence.open !== "function") return undefined;
  let handle;
  try {
    handle = await sessionPersistence.open(sessionId, "read");
  } catch {
    return undefined;
  }
  try {
    const result = await handle.read();
    const events = result?.events;
    if (!Array.isArray(events)) return undefined;
    return extractRouteValuesFromEvents([...events].reverse());
  } catch (error) {
    return { ok: false, reason: `session log unreadable via host handle: ${String(error?.message ?? error)}` };
  } finally {
    try {
      await handle.close?.();
    } catch {
    }
  }
}



const SHELL_SESSION_LOG_PATTERN = /^session\.v(\d+)\.jsonl(\.zstd)?$/;

async function shellSessionLogPath() {
  const direct = process.env.DSH_SESSION_JSONL;
  if (typeof direct === "string" && direct.length > 0) return { ok: true, value: direct };
  const home = process.env.DSH_HOME;
  const sessionId = process.env.DSH_SESSION_ID;
  if (typeof home !== "string" || home.length === 0) return { ok: false, reason: "shell environment carries no DSH_HOME" };
  if (typeof sessionId !== "string" || sessionId.length === 0) return { ok: false, reason: "shell environment carries no DSH_SESSION_ID" };
  if (/[/\\]|\.\./.test(sessionId)) return { ok: false, reason: "DSH_SESSION_ID is not a safe path segment" };
  let entries;
  try {
    entries = await readdir(join(home, "sessions"), { withFileTypes: true });
  } catch {
    return { ok: false, reason: `sessions directory unreadable under ${home}` };
  }
  const matches = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = join(home, "sessions", entry.name, sessionId);
    let names;
    try {
      names = await readdir(dir);
    } catch {
      continue;
    }
    const candidates = [];
    for (const name of names) {
      const match = SHELL_SESSION_LOG_PATTERN.exec(name);
      if (match === null) continue;
      candidates.push({ name, version: Number(match[1]), compressed: name.endsWith(".zstd") });
    }
    if (candidates.length === 0) continue;
    candidates.sort((a, b) => (b.version - a.version) || (Number(b.compressed) - Number(a.compressed)));
    matches.push(join(dir, candidates[0].name));
  }
  if (matches.length === 1) return { ok: true, value: matches[0] };
  if (matches.length === 0) return { ok: false, reason: `no session log for ${sessionId} under ${home}/sessions` };
  return { ok: false, reason: `ambiguous session logs for ${sessionId}: ${matches.length} matches` };
}

async function readActiveGitSessionFromPluginData({ cwd, gitCommonDir, consume = false } = {}) {
  const resolvedCommonDir = (typeof gitCommonDir === "string" && gitCommonDir.trim().length > 0)
    ? gitCommonDir.trim()
    : await resolveGitCommonDirSafe(cwd);
  const expectedRepoHash = repoHashForGitCommonDir(resolvedCommonDir);

  const commitModel = typeof process.env.LDVH_COMMIT_MODEL === "string" ? process.env.LDVH_COMMIT_MODEL.trim() : "";
  if (commitModel.length > 0) {
    const commitRepo = typeof process.env.LDVH_COMMIT_REPO === "string" ? process.env.LDVH_COMMIT_REPO.trim() : "";
    const commitRepoHash = repoHashForGitCommonDir(commitRepo);
    if (!commitRepoHash || !expectedRepoHash || commitRepoHash === expectedRepoHash) {
      return {
        provider: (typeof process.env.LDVH_COMMIT_PROVIDER === "string" && process.env.LDVH_COMMIT_PROVIDER.trim().length > 0)
          ? process.env.LDVH_COMMIT_PROVIDER.trim()
          : "antigravity",
        model: commitModel,
        eventType: "antigravity/env",
      };
    }
  }

  const explicitFile = process.env.LDVH_ACTIVE_GIT_SESSION;
  const candidatePath = (typeof explicitFile === "string" && explicitFile.trim().length > 0)
    ? explicitFile.trim()
    : gitSessionShardPath({ gitCommonDir: resolvedCommonDir });
  if (candidatePath === null) return null;
  try {
    const raw = await readFile(candidatePath, "utf8");
    const parsed = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    if (expectedRepoHash && typeof parsed.repoHash === "string" && parsed.repoHash !== expectedRepoHash) {
      return null;
    }
    const model = typeof parsed.modelName === "string" ? parsed.modelName.trim() : "";
    if (model.length === 0) return null;
    const at = typeof parsed.at === "number" ? parsed.at : Date.parse(parsed.at ?? "");
    if (!Number.isFinite(at) || Date.now() - at > ACTIVE_GIT_SESSION_TTL_MS) {
      if (consume) await unlink(candidatePath).catch(() => {});
      return null;
    }
    if (consume) {
      await unlink(candidatePath).catch(() => {});
    }
    return {
      provider: typeof parsed.provider === "string" && parsed.provider.trim().length > 0 ? parsed.provider.trim() : "antigravity",
      model,
      eventType: "antigravity/hook",
    };
  } catch {
    return null;
  }
}

export async function currentRouteValuesFromShellEnvironment({ cwd, gitCommonDir, consume = false } = {}) {
  // 宿主判断（独立子进程面）：LDVH_MODEL_NAME / 分片 git-sessions/<repoHash>.json 是 Antigravity 侧兜底，
  // codexRouteFromShell 是 Codex 侧路由读取。
  // DSH 提交必须走 DSH 会话记录（DSH_HOME + DSH_SESSION_ID / DSH_SESSION_JSONL），
  // 否则会署成 antigravity/* 或误读外层宿主路由，让 Git Gate 的签名比对失去意义。
  if (!isDshShellHost()) {
    // 非 DSH 宿主：先查 Codex 线程记录，再走 Antigravity 侧兜底，绝不落到 DSH 会话日志。
    const codexRoute = await codexRouteFromShell({ cwd });
    if (codexRoute !== null) return codexRoute;
    const directModel = process.env.LDVH_MODEL_NAME;
    if (typeof directModel === "string" && directModel.trim().length > 0) {
      return {
        ok: true,
        value: {
          provider: (typeof process.env.LDVH_PROVIDER === "string" && process.env.LDVH_PROVIDER.trim().length > 0)
            ? process.env.LDVH_PROVIDER.trim()
            : "antigravity",
          model: directModel.trim(),
          eventType: "antigravity/env",
        },
      };
    }
    const fromSessionFile = await readActiveGitSessionFromPluginData({ cwd, gitCommonDir, consume });
    if (fromSessionFile !== null) {
      return { ok: true, value: fromSessionFile };
    }
    return { ok: false, reason: "host is not dsh; no Antigravity or Codex route fallback available" };
  }
  const located = await shellSessionLogPath();
  if (!located.ok) return { ok: false, reason: located.reason };
  let text;
  try {
    text = await readSessionLogText(located.value);
  } catch (error) {
    return { ok: false, reason: `session log unreadable: ${String(error?.message ?? error)}` };
  }
  return extractRouteValuesFromLines(splitJsonlLines(text));
}

export async function shellAuthoritativeSignature() {
  const route = await currentRouteValuesFromShellEnvironment();
  return route.ok ? authoritativeSignature(route.value) : null;
}

export async function shellAuthoritativeSessionIdentity() {
  const located = await shellSessionLogPath();
  if (!located.ok) return null;
  let text;
  try {
    text = await readSessionLogText(located.value);
  } catch {
    return null;
  }
  const identity = extractSessionIdentityFromLines(splitJsonlLines(text));
  return identity.ok ? authoritativeSessionIdentity({ ...identity.value, source: "shell" }) : null;
}

export async function resolveSignatureDetailed(sessionPersistence, sessionId) {
  if (sessionPersistence === null || sessionPersistence === undefined) {
    return { ok: false, reason: "sessionPersistence-unavailable" };
  }
  if (typeof sessionId !== "string" || sessionId.length === 0) {
    return { ok: false, reason: "session-id-empty" };
  }
  try {
    const route = await currentRouteValuesForSession(sessionPersistence, { id: sessionId });
    if (!route.ok) return { ok: false, reason: `route-unavailable:${route.reason ?? "unknown"}` };
    const carrier = authoritativeSignature({ provider: route.value.provider, model: route.value.model });
    if (carrier === null) {
      return {
        ok: false,
        reason: `unbrandable:provider=${String(route.value.provider)}:model=${String(route.value.model)}`,
      };
    }
    return { ok: true, value: carrier };
  } catch (error) {
    return { ok: false, reason: `signature-threw:${String(error?.message ?? error)}` };
  }
}
