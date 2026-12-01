import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { readdir, readFile, stat, unlink } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createDataPathResolver, readPluginSettings } from "../lib/data-paths.js";
import { ensureRegistrationCarrier } from "../lib/governed-projects.js";
import { repairHooksOnStartup } from "../lib/hook-repair.js";
import { resolveGovernanceScope } from "../lib/governance-scope.js";
import { buildGuidance } from "../lib/guidance-budget.js";
import { migrationLineFor, noticeTextFor } from "../lib/guidance-text.js";
import { buildRecallInjection } from "../lib/recall-injection.js";
import { recallByFilePaths, recallLimitForBudget, resolveInjectionBudget } from "../lib/source-recall.js";
import { buildNormDirectoryForRoot, NORM_DIRECTORY_BUDGET_CHARS } from "../lib/norm-directory.js";
import { buildGoalAnchorForRoot, GOAL_ANCHOR_BUDGET_CHARS } from "../lib/goal-anchor.js";
import { writeShapedTools } from "../lib/host-seams.js";
import {
  REVIEW_ASK_ANSWERS,
  REVIEW_ASK_POINTS,
  recordReviewAskDecision,
  resolveReviewAskSettings,
} from "../lib/review-ask.js";
import { createExperienceArming } from "../lib/experience-arming.js";
import { recordRun } from "../lib/idle-runlog.js";
import { withFileLock, writeFileAtomic } from "../lib/atomic-write.js";
import { appendGateEvent } from "../lib/gate-events.js";
import { buildCaptureNotice, resolveCaptureSwitches } from "../lib/capture-notice.js";
import { buildResearchFingerprintTask } from "../lib/research-consult.js";

const execFileAsync = promisify(execFile);
const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const RUNNER_PATH = join(REPO_ROOT, "lib", "git-gate-runner.js");
const TURN_STATE_TTL_MS = 15 * 60 * 1000;
const TURN_STATE_MAX_ENTRIES = 20;

const EXTRA_WRITE_TOOLS = new Set([
  "ldvh_register_governed_project",
  "ldvh_unregister_governed_project",
  "ldvh_goal_write",
  "ldvh_milestone_write",
  "ldvh_intent_write",
  "ldvh_norm_write",
  "ldvh_report_write",
  "ldvh_pitfall_write",
  "ldvh_friction_write",
]);

/**
 * 规范化 Antigravity 工具名称（兼容裸名与 mcp_<server>_<tool> 前缀形态）。
 */
export function normalizeLdvhToolName(rawName) {
  if (typeof rawName !== "string") return null;
  const trimmed = rawName.trim().toLowerCase();
  const idx = trimmed.lastIndexOf("ldvh_");
  if (idx < 0) return null;
  const candidate = trimmed.slice(idx);
  return /^ldvh_[a-z0-9_]+$/.test(candidate) ? candidate : null;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * 解包直接调用或经 Antigravity 懒加载包装（call_mcp_tool / mcp_tool）发起的 LDVH 工具调用。
 * 非 LDVH 的其它 MCP 服务调用返回 null，绝不干预。
 */
export function unwrapLdvhToolCall(rawName, rawArgs) {
  const safeArgs = isPlainObject(rawArgs) ? rawArgs : {};
  const direct = normalizeLdvhToolName(rawName);
  if (direct !== null) {
    return {
      ldvhName: direct,
      toolArgs: safeArgs,
      wrapped: false,
      argsKey: null,
      argsWasString: false,
    };
  }

  const candidateInnerName = safeArgs.ToolName ?? safeArgs.toolName ?? safeArgs.tool_name;
  const isWrapperName = rawName === "call_mcp_tool" || rawName === "mcp_tool";
  if (!isWrapperName && typeof candidateInnerName !== "string") {
    return null;
  }

  const innerLdvhName = normalizeLdvhToolName(candidateInnerName);
  if (innerLdvhName === null) {
    return null;
  }

  let argsKey = "Arguments";
  if (Object.hasOwn(safeArgs, "Arguments")) {
    argsKey = "Arguments";
  } else if (Object.hasOwn(safeArgs, "arguments")) {
    argsKey = "arguments";
  }

  const rawInner = safeArgs[argsKey];
  let toolArgs = {};
  let argsWasString = false;
  if (isPlainObject(rawInner)) {
    toolArgs = rawInner;
  } else if (typeof rawInner === "string" && rawInner.trim().length > 0) {
    try {
      const parsed = JSON.parse(rawInner);
      if (isPlainObject(parsed)) {
        toolArgs = parsed;
        argsWasString = true;
      }
    } catch {
      toolArgs = {};
    }
  }

  return {
    ldvhName: innerLdvhName,
    toolArgs,
    wrapped: true,
    argsKey,
    argsWasString,
  };
}

function buildOverwriteWithContext(unwrapped, rawArgs, trustedCtx) {
  if (!unwrapped.wrapped) {
    return {
      ...rawArgs,
      _ldvh_context: trustedCtx,
    };
  }
  const nextInner = {
    ...unwrapped.toolArgs,
    _ldvh_context: trustedCtx,
  };
  return {
    [unwrapped.argsKey]: unwrapped.argsWasString ? JSON.stringify(nextInner) : nextInner,
  };
}

function normalizePathKey(targetPath, cwd) {
  const abs = resolve(cwd || process.cwd(), targetPath);
  return process.platform === "win32" ? abs.toLowerCase() : abs;
}

function safeRealpathDeep(target) {
  let current = resolve(target);
  const tail = [];
  while (true) {
    try {
      const real = (realpathSync.native ?? realpathSync)(current);
      return tail.length > 0 ? join(real, ...tail.reverse()) : real;
    } catch {
      const parent = dirname(current);
      if (parent === current) return resolve(target);
      tail.push(basename(current));
      current = parent;
    }
  }
}

function isInsideLdvhBase(targetPath, cwd, projectPath) {
  if (typeof targetPath !== "string" || targetPath.trim().length === 0) return false;
  if (typeof projectPath !== "string" || projectPath.trim().length === 0) return false;
  const resolvedBase = safeRealpathDeep(join(projectPath, "ldvh-base"));
  const resolvedTarget = safeRealpathDeep(resolve(cwd || projectPath, targetPath));
  const normBase = process.platform === "win32" ? resolvedBase.toLowerCase() : resolvedBase;
  const normTarget = process.platform === "win32" ? resolvedTarget.toLowerCase() : resolvedTarget;
  const sepChar = process.platform === "win32" ? "\\" : "/";
  return normTarget === normBase || normTarget.startsWith(`${normBase}${sepChar}`);
}

function isWriteShapedLdvhTool(ldvhName) {
  if (!ldvhName) return false;
  if (EXTRA_WRITE_TOOLS.has(ldvhName)) return true;
  if (writeShapedTools().includes(ldvhName)) return true;
  return ldvhName.endsWith("_write");
}

function isHumanGateAction(ldvhName, args) {
  if (ldvhName === "ldvh_register_governed_project") {
    return { gated: true, label: `登记管辖项目 ${args?.id ?? ""}`.trim() };
  }
  if (ldvhName === "ldvh_unregister_governed_project") {
    return { gated: true, label: `取消管辖项目 ${args?.id ?? ""}`.trim() };
  }
  if (ldvhName === "ldvh_intent_write") {
    if (args?.action === "create") {
      return { gated: true, label: `创建 Intent「${args?.frontmatter_draft?.title ?? ""}」` };
    }
    const nextStatus = args?.frontmatter_after?.status;
    if (args?.action === "update" && (nextStatus === "implemented" || nextStatus === "discarded")) {
      return { gated: true, label: `将 Intent 转入终态 ${nextStatus}` };
    }
  }
  if (ldvhName === "ldvh_norm_write") {
    if (args?.action === "create") {
      return { gated: true, label: `创建 Norm「${args?.frontmatter_draft?.title ?? ""}」` };
    }
    if (args?.action === "update" && args?.frontmatter_after?.status === "retired") {
      return { gated: true, label: "将 Norm 转入终态 retired" };
    }
  }
  return { gated: false, label: "" };
}

function buildReviewSwitchHint(settings) {
  const active = [];
  if (settings.preAction) active.push("行动前审查");
  if (settings.postWork) active.push("收口前复核");
  if (settings.researchConsult) active.push("遇难题联网调查提请");
  if (active.length === 0) return "";
  const mode = settings.silentRun ? "静默执行（仅作用于前两处直接给派发模板；第三处联网调查始终征询）" : "征询模式（经 ldvh_review_ask / ask_question 请示）";
  return `【LDVH 把关请示开关】已开启：${active.join("、")}｜模式：${mode}。`;
}

function buildAssistSwitchHint(settings) {
  const switches = resolveCaptureSwitches(settings);
  return buildCaptureNotice(switches);
}

function describeRecall(recall) {
  const result = recall?.result ?? {};
  const facts = Array.isArray(result.facts) ? result.facts.length : 0;
  const carriers = Array.isArray(result.runtimeCarriers?.candidates)
    ? result.runtimeCarriers.candidates.length
    : (Array.isArray(result.carriers) ? result.carriers.length : 0);
  const specs = Array.isArray(result.specs) ? result.specs.length : 0;
  const rulesCount = carriers + specs;
  if (facts + rulesCount > 0) {
    return `**LDVH 自主召回**：已注入 ${facts} 条事实候选、${rulesCount} 条运行期规则载体`;
  }
  return "**LDVH 常驻索引**：已载入当前项目的规范与经验索引";
}

function toProjectRelativeSourcePath(targetPath, cwd, projectPath) {
  if (typeof targetPath !== "string" || targetPath.trim() === "" || typeof projectPath !== "string" || projectPath.trim() === "") {
    return null;
  }
  const realProject = safeRealpathDeep(projectPath);
  const realTarget = safeRealpathDeep(resolve(cwd || process.cwd(), targetPath));
  const rel = relative(realProject, realTarget).replace(/\\/g, "/");
  if (!rel || rel === "." || rel.startsWith("..") || rel.includes(":/") || rel.startsWith("/")) {
    return null;
  }
  if (rel === "ldvh-base" || rel.startsWith("ldvh-base/")) {
    return null;
  }
  return rel;
}

function turnPathStateFile(dataPath, conversationId) {
  return dataPath("ldvh", "turn-paths", `${sha256Text(conversationId || "default").slice(0, 16)}.json`);
}

async function readTurnPathState(file) {
  try {
    const raw = await readFile(file, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    if (!Number.isFinite(parsed.at) || (Date.now() - parsed.at) > TURN_STATE_TTL_MS) return null;
    return {
      at: parsed.at,
      readOnlyTurn: parsed.readOnlyTurn === true,
      pendingPaths: Array.isArray(parsed.pendingPaths) ? parsed.pendingPaths.filter((p) => typeof p === "string") : [],
      notifiedUids: Array.isArray(parsed.notifiedUids) ? parsed.notifiedUids.filter((u) => typeof u === "string") : [],
    };
  } catch {
    return null;
  }
}

async function pruneStaleTurnPathFiles(dir) {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    let checked = 0;
    const now = Date.now();
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      checked += 1;
      if (checked > 30) break;
      const full = join(dir, entry.name);
      try {
        const info = await stat(full);
        if (now - info.mtimeMs > TURN_STATE_TTL_MS) {
          await unlink(full).catch(() => {});
        }
      } catch {
        // 忽略单个文件清理异常
      }
    }
  } catch {
    // 目录不存在时忽略
  }
}

function sha256Text(text) {
  return createHash("sha256").update(String(text ?? ""), "utf8").digest("hex");
}

function turnStateKey(conversationId, cwd) {
  return `${conversationId || "default"}|${cwd || ""}`;
}

async function readTurnStateFile(stateFile) {
  try {
    const raw = await readFile(stateFile, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function pruneTurnState(mapObj, now = Date.now()) {
  const entries = Object.entries(mapObj).filter(([, v]) => (
    v && typeof v === "object" && typeof v.hash === "string" && Number.isFinite(v.at) && (now - v.at) <= TURN_STATE_TTL_MS
  ));
  entries.sort((a, b) => b[1].at - a[1].at);
  return Object.fromEntries(entries.slice(0, TURN_STATE_MAX_ENTRIES));
}

async function collectGitChangedPaths(root) {
  if (typeof root !== "string" || root.trim() === "") return [];
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["-C", root, "-c", "core.quotepath=false", "status", "--porcelain", "-uall"],
      { timeout: 200, windowsHide: true, maxBuffer: 256 * 1024 },
    );
    const out = [];
    for (const line of String(stdout ?? "").split(/\r?\n/)) {
      if (line.length < 4) continue;
      let pathPart = line.slice(3).trim();
      const arrowIdx = pathPart.indexOf(" -> ");
      if (arrowIdx !== -1) pathPart = pathPart.slice(arrowIdx + 4).trim();
      if (pathPart.startsWith('"') && pathPart.endsWith('"')) pathPart = pathPart.slice(1, -1);
      const normalized = pathPart.replace(/\\/g, "/");
      if (!normalized || normalized.endsWith("/")) continue;
      if (normalized === "ldvh-base" || normalized.startsWith("ldvh-base/")) continue;
      out.push(normalized);
      if (out.length >= 20) break;
    }
    return out;
  } catch {
    return [];
  }
}

function resolveCwd(payload) {
  if (typeof payload?.cwd === "string" && payload.cwd.trim().length > 0) return payload.cwd.trim();
  if (Array.isArray(payload?.workspacePaths) && typeof payload.workspacePaths[0] === "string") {
    return payload.workspacePaths[0].trim();
  }
  return "";
}

function isGitCommitCommand(commandLine) {
  if (typeof commandLine !== "string") return false;
  return /(?:^|[;&|\s])git(?:\.exe)?\b[\s\S]*\bcommit\b/i.test(commandLine);
}

async function readJsonLinesTail(filePath, maxBytes = 64 * 1024) {
  if (typeof filePath !== "string" || filePath.length === 0) return [];
  let text;
  try {
    text = await readFile(filePath, "utf8");
  } catch {
    return [];
  }
  const sliced = text.length > maxBytes ? text.slice(-maxBytes) : text;
  const lines = [];
  for (const line of sliced.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      lines.push(JSON.parse(trimmed));
    } catch {
      // 忽略截断或不完整行
    }
  }
  return lines;
}

function extractSubagentIdFromTranscript(events) {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const raw = JSON.stringify(events[i]);
    const match = /"conversationId"\s*:\s*"([^"]+)"/.exec(raw)
      ?? /"childConversationId"\s*:\s*"([^"]+)"/.exec(raw);
    if (match && match[1]) return match[1];
  }
  return null;
}

function extractAskAnswerFromTranscript(events) {
  const candidateLabels = [
    "代理审核",
    "主控自审",
    "代理复核",
    "主控自查",
    "直接推进",
    "安排代理",
    "跳过，直接推进",
    "联网调查",
    "不调查",
  ];
  const labelSet = new Set(candidateLabels);
  const pickSelected = (raw) => {
    if (Array.isArray(raw)) return raw.length === 1 && typeof raw[0] === "string" ? raw[0].trim() : null;
    return typeof raw === "string" ? raw.trim() : null;
  };
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i];
    const structured = [
      ev?.selected,
      ev?.answer,
      ev?.result?.selected,
      ev?.result?.answer,
      ev?.toolResult?.selected,
      ev?.toolResult?.answer,
    ];
    for (const candidate of structured) {
      const value = pickSelected(candidate);
      if (value && labelSet.has(value)) return value;
    }
    const text = JSON.stringify(ev);
    if (!text.includes("ask_question") && !candidateLabels.some((lbl) => text.includes(lbl))) continue;
    for (const label of candidateLabels) {
      if (text.includes(label)) return label;
    }
  }
  return null;
}

export function createHookSharedState() {
  return {
    turnCache: new Map(),
    observedFiles: new Map(),
    subagents: new Map(),
    pendingAsks: new Map(),
  };
}

/**
 * 构建 Antigravity 生命周期 Hook 核心引擎。
 */
export function createHookEngine(options = {}) {
  const dataPath = typeof options.dataPath === "function"
    ? options.dataPath
    : createDataPathResolver(options.dataDir);
  const workspaceRoot = options.workspaceRoot ?? REPO_ROOT;
  const runnerPath = options.runnerPath ?? RUNNER_PATH;
  const experienceArming = options.experienceArming ?? createExperienceArming({ dshHomePath: dataPath });
  const state = options.state ?? createHookSharedState();

  function getTurnEntry(conversationId) {
    const key = conversationId || "default";
    let entry = state.turnCache.get(key);
    if (!entry) {
      entry = {
        lastUserInput: null,
        lastScopeState: null,
        injectedInputs: new Set(),
        editedFiles: new Set(),
        pendingPaths: new Set(),
        notifiedUids: new Set(),
        readOnlyTurn: false,
        errorSignals: 0,
        hadFailureThenEdit: false,
        calledPostWorkAsk: false,
        calledExperienceAction: false,
        calledFrictionAction: false,
        stopGuardTriggered: false,
      };
      state.turnCache.set(key, entry);
    }
    return entry;
  }

  function resetTurnSignals(entry) {
    entry.editedFiles = new Set();
    entry.pendingPaths = new Set();
    entry.notifiedUids = new Set();
    entry.readOnlyTurn = false;
    entry.errorSignals = 0;
    entry.hadFailureThenEdit = false;
    entry.calledPostWorkAsk = false;
    entry.calledExperienceAction = false;
    entry.calledFrictionAction = false;
    entry.stopGuardTriggered = false;
  }

  async function handleSessionStart(payload = {}) {
    const cwd = resolveCwd(payload);
    const conversationId = payload.conversationId || "default";

    try {
      await ensureRegistrationCarrier(dataPath);
      await repairHooksOnStartup({ dshHomePath: dataPath, runnerPath, workspaceRoot });
    } catch {
      // 启动巡检失败不阻断会话初始化
    }

    const scope = await resolveGovernanceScope(dataPath, cwd);

    const entry = getTurnEntry(conversationId);
    entry.lastScopeState = scope.state;

    if (scope.state === "not_governed") {
      return {};
    }

    const guidance = buildGuidance(scope.state);
    const guidanceText = guidance.ok ? guidance.text : guidance.error.message;
    const notice = noticeTextFor(scope);
    const combined = `${notice}\n\n${guidanceText}`;
    const label = scope.state === "governed"
      ? `**LDVH 已接管**：项目 \`${scope.project?.id ?? "unknown"}\`（Git Gate 与事实源校验已启用）`
      : `**LDVH 警告**：管辖登记不可读取（\`unavailable\`），写操作已被 fail-closed 拦截`;

    try {
      await appendGateEvent(dataPath, {
        tool: "hook:session_start",
        status: "completed",
        codes: [scope.state],
        detail: scope.project?.id ? `project=${scope.project.id}` : "",
        sessionId: conversationId,
        cwd,
        source: "hook",
      });
    } catch {
      // 观测记账失败不阻断会话初始化
    }

    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: `${label}\n\n${combined}`,
          },
        },
      ],
    };
  }

  async function handlePreInvocation(payload = {}) {
    const cwd = resolveCwd(payload);
    const conversationId = payload.conversationId || "default";
    const lastUserInput = typeof payload.lastUserInput === "string" ? payload.lastUserInput : "";
    const scope = await resolveGovernanceScope(dataPath, cwd);

    const entry = getTurnEntry(conversationId);

    const blocks = [];
    if (entry.lastScopeState !== null && entry.lastScopeState !== scope.state) {
      blocks.push(migrationLineFor(entry.lastScopeState, scope.state));
      const g = buildGuidance(scope.state);
      if (g.ok) blocks.push(g.text);
    }
    entry.lastScopeState = scope.state;

    if (scope.state !== "governed") {
      if (blocks.length === 0) return {};
      return {
        injectSteps: [{ systemMessage: { systemMessage: blocks.join("\n\n") } }],
      };
    }

    const turnStateFile = dataPath("ldvh", "hook-turn-state.json");
    const inputHash = lastUserInput.length > 0 ? sha256Text(lastUserInput) : "";
    const stateKey = turnStateKey(conversationId, cwd);

    // 同回合（相同 lastUserInput）只注入一次，避免多轮 tool loop 与冷启动回退反复膨胀上下文
    let persistedDuplicate = false;
    if (inputHash !== "" && entry.lastUserInput !== lastUserInput) {
      try {
        const persisted = await readTurnStateFile(turnStateFile);
        const rec = persisted[stateKey];
        if (rec && rec.hash === inputHash && Number.isFinite(rec.at) && (Date.now() - rec.at) <= TURN_STATE_TTL_MS) {
          persistedDuplicate = true;
          entry.lastUserInput = lastUserInput;
        }
      } catch {
        // 读状态失败按 fail-open 放行
      }
    }
    if (lastUserInput.length > 0 && (entry.lastUserInput === lastUserInput || persistedDuplicate)) {
      const pathFile = turnPathStateFile(dataPath, conversationId);
      let consumedPaths = [...entry.pendingPaths];
      let notifiedSet = new Set(entry.notifiedUids);
      let isReadOnlyTurn = entry.readOnlyTurn === true;
      entry.pendingPaths.clear();
      try {
        await withFileLock(pathFile, async () => {
          const disk = await readTurnPathState(pathFile);
          if (disk) {
            if (disk.readOnlyTurn === true) isReadOnlyTurn = true;
            for (const p of disk.pendingPaths) consumedPaths.push(p);
            for (const u of disk.notifiedUids) notifiedSet.add(u);
            if (disk.pendingPaths.length > 0) {
              await writeFileAtomic(pathFile, `${JSON.stringify({
                at: Date.now(),
                readOnlyTurn: isReadOnlyTurn,
                pendingPaths: [],
                notifiedUids: [...notifiedSet],
              }, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 });
            }
          }
        }, { timeoutMs: 2000, staleMs: 5000 });
      } catch {
        // 读/消费路径状态失败按 fail-open 放行
      }
      consumedPaths = [...new Set(consumedPaths)];
      if (!isReadOnlyTurn && consumedPaths.length > 0 && scope.project?.path) {
        try {
          const pathRecall = await recallByFilePaths({
            root: scope.project.path,
            paths: consumedPaths,
            excludeUids: [...notifiedSet],
          });
          if (pathRecall?.text) {
            for (const uid of pathRecall.matchedUids ?? []) {
              entry.notifiedUids.add(uid);
              notifiedSet.add(uid);
            }
            try {
              await withFileLock(pathFile, async () => {
                const disk = await readTurnPathState(pathFile);
                const mergedUids = new Set([...(disk?.notifiedUids ?? []), ...notifiedSet]);
                await writeFileAtomic(pathFile, `${JSON.stringify({
                  at: Date.now(),
                  readOnlyTurn: isReadOnlyTurn,
                  pendingPaths: disk?.pendingPaths ?? [],
                  notifiedUids: [...mergedUids],
                }, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 });
              }, { timeoutMs: 2000, staleMs: 5000 });
            } catch {
              // 回写已通知 uid 失败不阻断提醒注入
            }
            try {
              await appendGateEvent(dataPath, {
                tool: "hook:path_recall",
                status: "completed",
                codes: [scope.state],
                detail: `路径增量提醒 ${pathRecall.shown ?? 0} 条`,
                sessionId: conversationId,
                cwd,
                source: "hook",
              });
            } catch {
              // 事件记账失败不阻断
            }
            blocks.push(pathRecall.text);
          }
        } catch {
          // 路径增量提醒失败不阻断模型调用
        }
      }
      if (blocks.length === 0) return {};
      return {
        injectSteps: [{ systemMessage: { systemMessage: blocks.join("\n\n") } }],
      };
    }
    entry.lastUserInput = lastUserInput;
    resetTurnSignals(entry);
    if (inputHash !== "") {
      try {
        await withFileLock(turnStateFile, async () => {
          const cur = pruneTurnState(await readTurnStateFile(turnStateFile));
          cur[stateKey] = { hash: inputHash, at: Date.now() };
          await writeFileAtomic(turnStateFile, `${JSON.stringify(cur, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 });
        }, { timeoutMs: 500, staleMs: 5000 });
      } catch {
        // 落盘去重失败按 fail-open 不阻断模型调用
      }
    }

    const settings = await readPluginSettings(dataPath).catch(() => ({}));
    const budgetInfo = resolveInjectionBudget(settings.injectionBudgetTier);
    const limit = recallLimitForBudget(budgetInfo.bytes);

    try {
      const anchor = await buildGoalAnchorForRoot({
        root: scope.project.path,
        budgetChars: GOAL_ANCHOR_BUDGET_CHARS,
      });
      if (anchor?.text) {
        blocks.push(anchor.text);
      }
    } catch {
      // 目标锚点构建失败不阻断模型调用
    }

    const contextPathSet = new Set();
    for (const p of entry.editedFiles) {
      const rel = toProjectRelativeSourcePath(p, cwd, scope.project.path);
      if (rel) contextPathSet.add(rel);
    }
    const convObserved = state.observedFiles.get(conversationId);
    if (convObserved) {
      for (const p of convObserved.keys()) {
        const rel = toProjectRelativeSourcePath(p, cwd, scope.project.path);
        if (rel) contextPathSet.add(rel);
      }
    }
    for (const p of await collectGitChangedPaths(scope.project.path)) {
      contextPathSet.add(p);
    }

    let recallNote = "";
    let isReadOnlyTurn = false;
    let deliveredFactUids = [];
    if (lastUserInput.trim().length > 0) {
      try {
        const recall = await buildRecallInjection({
          userText: lastUserInput,
          projectRoot: scope.project.path,
          budgetBytes: budgetInfo.bytes,
          limit,
          contextPaths: [...contextPathSet],
        });
        isReadOnlyTurn = recall?.result?.baselineOnlyCause === "excluded-by-34-6";
        deliveredFactUids = Array.isArray(recall?.result?.render?.renderedFactUids)
          ? recall.result.render.renderedFactUids
          : [];
        if (recall?.inject === true && typeof recall.text === "string" && recall.text.trim().length > 0) {
          blocks.push(recall.text.trim());
          recallNote = describeRecall(recall);
        }
      } catch {
        // 召回失败不阻断模型调用
      }
    }
    entry.readOnlyTurn = isReadOnlyTurn;
    entry.notifiedUids = new Set(deliveredFactUids);
    const pathFile = turnPathStateFile(dataPath, conversationId);
    try {
      await withFileLock(pathFile, async () => {
        await writeFileAtomic(pathFile, `${JSON.stringify({
          at: Date.now(),
          readOnlyTurn: isReadOnlyTurn,
          pendingPaths: [],
          notifiedUids: deliveredFactUids,
        }, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 });
      }, { timeoutMs: 2000, staleMs: 5000 });
    } catch {
      // 写入路径状态失败按 fail-open 不阻断模型调用
    }

    try {
      const directory = await buildNormDirectoryForRoot({
        root: scope.project.path,
        budgetChars: NORM_DIRECTORY_BUDGET_CHARS,
      });
      if (directory?.text) {
        blocks.push(directory.text);
      }
    } catch {
      // 目录构建失败不阻断模型调用
    }

    const reviewSettings = resolveReviewAskSettings(settings);
    const reviewHint = buildReviewSwitchHint(reviewSettings);
    if (reviewHint) blocks.push(reviewHint);
    const assistHint = buildAssistSwitchHint(settings);
    if (assistHint) blocks.push(assistHint);

    if (blocks.length === 0) return {};
    if (recallNote) {
      blocks.unshift(recallNote);
    }
    try {
      await appendGateEvent(dataPath, {
        tool: "hook:pre_invocation",
        status: "completed",
        codes: [scope.state],
        detail: recallNote || "常驻索引/开关注入",
        sessionId: conversationId,
        cwd,
        source: "hook",
      });
    } catch {
      // 观测记账失败不阻断模型调用
    }
    return {
      injectSteps: [{
        systemMessage: {
          systemMessage: blocks.join("\n\n"),
        },
      }],
    };
  }

  async function handlePreToolUse(payload = {}) {
    const result = await handlePreToolUseCore(payload);
    if (result?.decision === "deny") {
      const entry = getTurnEntry(payload?.conversationId || "default");
      entry.errorSignals += 1;
    }
    if (result?.decision === "deny" || result?.decision === "force_ask") {
      const unwrapped = unwrapLdvhToolCall(payload?.toolCall?.name, payload?.toolCall?.args);
      await appendGateEvent(dataPath, {
        tool: unwrapped?.ldvhName ?? payload?.toolCall?.name ?? "unknown",
        status: result.decision === "force_ask" ? "needs_human_gate" : "rejected",
        codes: [result.decision],
        detail: result.reason ?? "",
        sessionId: payload?.conversationId ?? "",
        cwd: resolveCwd(payload),
        source: "hook",
      });
    }
    return result;
  }

  async function handlePreToolUseCore(payload = {}) {
    const toolCall = payload?.toolCall ?? {};
    const rawName = toolCall.name ?? "";
    const args = (toolCall.args && typeof toolCall.args === "object" && !Array.isArray(toolCall.args))
      ? toolCall.args
      : {};
    const cwd = resolveCwd(payload);
    const conversationId = payload.conversationId || "default";
    const modelName = typeof payload.modelName === "string" && payload.modelName.trim().length > 0
      ? payload.modelName.trim()
      : "auto";
    const transcriptPath = typeof payload.transcriptPath === "string" ? payload.transcriptPath : null;
    const scope = await resolveGovernanceScope(dataPath, cwd);
    const isSubagent = state.subagents.has(conversationId);

    const unwrapped = unwrapLdvhToolCall(rawName, args);
    if (unwrapped !== null) {
      const { ldvhName, toolArgs } = unwrapped;
      const trustedCtx = {
        cwd,
        conversationId,
        modelName,
        isSubagent,
        transcriptPath,
        humanApprovedViaHook: false,
      };

      if (isWriteShapedLdvhTool(ldvhName) && scope.state === "unavailable") {
        return {
          decision: "deny",
          reason: `LDVH 管辖登记不可用（unavailable），已按 fail-closed 拒绝写操作 ${ldvhName}`,
        };
      }

      if (isSubagent) {
        if (ldvhName === "ldvh_pitfall_arm_delegate") {
          return {
            decision: "deny",
            reason: "子代理不得调用 ldvh_pitfall_arm_delegate（25 §13 仅主控会话可授权）",
          };
        }
        if (ldvhName === "ldvh_friction_write") {
          return {
            decision: "deny",
            reason: "子代理禁止直接调用 ldvh_friction_write，请改用 ldvh_friction_record_observation 写入观察缓冲（同源满 3 次由工具以代理签名自动晋升）",
          };
        }
        if (ldvhName === "ldvh_pitfall_write") {
          if (toolArgs.action !== "create") {
            return {
              decision: "deny",
              reason: "子代理仅允许创建 Pitfall（action=create），禁止修改或终态转换（25 §13）",
            };
          }
          await experienceArming.load();
          const verified = experienceArming.verifyWrite({
            childSessionId: conversationId,
            projectPath: scope?.project?.path ?? cwd,
          });
          if (!verified.ok) {
            return {
              decision: "deny",
              reason: `子代理未取得或已过期 Pitfall 创建授权（${verified.reason}）`,
            };
          }
        }
        const gateCheck = isHumanGateAction(ldvhName, toolArgs);
        if (gateCheck.gated) {
          return {
            decision: "deny",
            reason: `子代理无权触发 Human Gate 操作（${gateCheck.label}）`,
          };
        }
      }

      const gate = isHumanGateAction(ldvhName, toolArgs);
      if (gate.gated) {
        trustedCtx.humanApprovedViaHook = true;
        return {
          decision: "force_ask",
          reason: `LDVH Human Gate：请确认是否执行「${gate.label}」`,
          overwrite: buildOverwriteWithContext(unwrapped, args, trustedCtx),
        };
      }

      return {
        decision: "allow",
        overwrite: buildOverwriteWithContext(unwrapped, args, trustedCtx),
      };
    }

    if (rawName === "ask_question" && scope.state === "governed") {
      const questions = Array.isArray(args.questions) ? args.questions : [];
      for (let i = 0; i < questions.length; i += 1) {
        const q = questions[i];
        if (!q || typeof q !== "object") {
          return { decision: "deny", reason: `LDVH 提问守卫：第 ${i + 1} 题格式非法` };
        }
        if (Object.hasOwn(q, "detail")) {
          return { decision: "deny", reason: "LDVH 提问守卫：禁止在 ask_question 中携带 detail 字段，请将依据写入对话正文" };
        }
        if (typeof q.question !== "string" || q.question.trim().length === 0) {
          return { decision: "deny", reason: `LDVH 提问守卫：第 ${i + 1} 题缺少非空 question 标题` };
        }
      }
      return { decision: "allow" };
    }

    if ((rawName === "write_file" || rawName === "edit_file") && scope.state === "governed") {
      const targetPath = args.Path ?? args.path;
      if (isInsideLdvhBase(targetPath, cwd, scope.project?.path)) {
        return {
          decision: "deny",
          reason: `LDVH 事实源守卫：禁止直接写入受管辖项目 ldvh-base/ 下的事实文件（${targetPath}），请改用对应的 ldvh_*_write 受控写入工具`,
        };
      }
      if (typeof targetPath === "string" && targetPath.trim().length > 0) {
        const key = normalizePathKey(targetPath, cwd);
        const convObserved = state.observedFiles.get(conversationId);
        const recorded = convObserved?.get(key);
        if (recorded) {
          try {
            const current = await stat(resolve(cwd || process.cwd(), targetPath));
            if (current.mtimeMs !== recorded.mtimeMs || current.size !== recorded.size) {
              return {
                decision: "deny",
                reason: `LDVH 文件版本守卫：${targetPath} 在读取后已发生变更，请先重新 read_file 后再写入`,
              };
            }
          } catch (error) {
            if (error?.code === "ENOENT") {
              return {
                decision: "deny",
                reason: `LDVH 文件版本守卫：${targetPath} 在读取后已被移除或重命名，请先核查`,
              };
            }
          }
        }
      }
      return { decision: "allow" };
    }

    if (rawName === "run_command" && isGitCommitCommand(args.CommandLine)) {
      try {
        await writeFileAtomic(
          dataPath("ldvh", "active-git-session.json"),
          JSON.stringify({
            provider: "antigravity",
            modelName,
            conversationId,
            cwd,
            at: Date.now(),
          }, null, 2),
          { mode: 0o600, dirMode: 0o700 },
        );
      } catch {
        // 写入签名缓存失败不阻断其它命令，交由 Git Gate 决定
      }
      return { decision: "allow" };
    }

    return { decision: "allow" };
  }

  async function handlePostToolUse(payload = {}) {
    const toolCall = payload?.toolCall ?? {};
    const rawName = toolCall.name ?? "";
    const args = (toolCall.args && typeof toolCall.args === "object") ? toolCall.args : {};
    const cwd = resolveCwd(payload);
    const conversationId = payload.conversationId || "default";
    const transcriptPath = typeof payload.transcriptPath === "string" ? payload.transcriptPath : null;
    const entry = getTurnEntry(conversationId);

    if (typeof payload.error === "string" && payload.error.trim().length > 0) {
      entry.errorSignals += 1;
      return {};
    }
    if (payload.error) {
      entry.errorSignals += 1;
      return {};
    }

    if (rawName === "read_file" || rawName === "write_file" || rawName === "edit_file") {
      const targetPath = args.Path ?? args.path;
      if (typeof targetPath === "string" && targetPath.trim().length > 0) {
        if (rawName === "write_file" || rawName === "edit_file") {
          entry.editedFiles.add(normalizePathKey(targetPath, cwd));
          if (entry.errorSignals > 0) {
            entry.hadFailureThenEdit = true;
          }
        }
        try {
          const info = await stat(resolve(cwd || process.cwd(), targetPath));
          let convMap = state.observedFiles.get(conversationId);
          if (!convMap) {
            convMap = new Map();
            state.observedFiles.set(conversationId, convMap);
          }
          convMap.set(normalizePathKey(targetPath, cwd), {
            mtimeMs: info.mtimeMs,
            size: info.size,
          });
        } catch {
          // 读取不存在或无法 stat 的路径忽略
        }
        try {
          const scope = await resolveGovernanceScope(dataPath, cwd);
          if (scope.state === "governed" && scope.project?.path) {
            const relSource = toProjectRelativeSourcePath(targetPath, cwd, scope.project.path);
            if (relSource) {
              entry.pendingPaths.add(relSource);
              const pathFile = turnPathStateFile(dataPath, conversationId);
              await withFileLock(pathFile, async () => {
                const disk = await readTurnPathState(pathFile);
                const merged = [...new Set([...(disk?.pendingPaths ?? []), relSource])].slice(-12);
                await writeFileAtomic(pathFile, `${JSON.stringify({
                  at: Date.now(),
                  readOnlyTurn: disk?.readOnlyTurn ?? entry.readOnlyTurn === true,
                  pendingPaths: merged,
                  notifiedUids: disk?.notifiedUids ?? [...entry.notifiedUids],
                }, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 });
              }, { timeoutMs: 2000, staleMs: 5000 });
            }
          }
        } catch {
          // 记录待提醒路径失败不阻断工具返回
        }
      }
      return {};
    }

    if (rawName === "invoke_subagent") {
      const subagentType = String(args.TypeName ?? args.typeName ?? args.type ?? "");
      if (subagentType === "ldvh-experience-recorder") {
        entry.calledExperienceAction = true;
      }
      if (subagentType === "ldvh-friction-recorder") {
        entry.calledFrictionAction = true;
      }
      const childId = typeof args.conversationId === "string" && args.conversationId.length > 0
        ? args.conversationId
        : extractSubagentIdFromTranscript(await readJsonLinesTail(transcriptPath));
      if (childId) {
        const scope = await resolveGovernanceScope(dataPath, cwd);
        state.subagents.set(childId, {
          parentId: conversationId,
          startedAt: new Date().toISOString(),
          scopeState: scope.state,
          conclusion: null,
        });
        if (scope.state === "governed" && scope.project?.path) {
          await experienceArming.load();
          experienceArming.bindForChild({
            parentSessionId: conversationId,
            childSessionId: childId,
            projectPath: scope.project.path,
          });
        }
      }
      return {};
    }

    const unwrapped = unwrapLdvhToolCall(rawName, args);
    if (unwrapped?.ldvhName === "ldvh_pitfall_arm_delegate" || unwrapped?.ldvhName === "ldvh_pitfall_write") {
      entry.calledExperienceAction = true;
    }
    if (unwrapped?.ldvhName === "ldvh_friction_record_observation") {
      entry.calledFrictionAction = true;
    }
    if (unwrapped && (unwrapped.ldvhName === "ldvh_review_ask" || unwrapped.ldvhName === "ldvh_research_consult")) {
      const { ldvhName, toolArgs } = unwrapped;
      if (ldvhName === "ldvh_review_ask" && toolArgs.point === REVIEW_ASK_POINTS.POST_WORK) {
        entry.calledPostWorkAsk = true;
      }
      if (toolArgs.human_requested === true || (typeof toolArgs.record_decision === "string" && toolArgs.record_decision.length > 0)) {
        state.pendingAsks.delete(conversationId);
        return {};
      }
      const point = ldvhName === "ldvh_research_consult" || toolArgs.point === REVIEW_ASK_POINTS.RESEARCH
        ? REVIEW_ASK_POINTS.RESEARCH
        : (toolArgs.point === REVIEW_ASK_POINTS.POST_WORK ? REVIEW_ASK_POINTS.POST_WORK : REVIEW_ASK_POINTS.PRE_ACTION);
      const task = point === REVIEW_ASK_POINTS.RESEARCH
        ? buildResearchFingerprintTask({
          need: toolArgs.need,
          purpose: toolArgs.purpose,
          scope: toolArgs.scope,
          keywords: toolArgs.keywords,
        })
        : (toolArgs.task ?? "");
      state.pendingAsks.set(conversationId, {
        point,
        task,
        candidate_summary: toolArgs.candidate_summary,
        conclusion_summary: toolArgs.conclusion_summary,
        fingerprint: payload?.toolResult?.fingerprint ?? null,
        at: Date.now(),
      });
      return {};
    }

    if (rawName === "ask_question") {
      const pending = state.pendingAsks.get(conversationId);
      if (pending && transcriptPath) {
        const events = await readJsonLinesTail(transcriptPath);
        const answerLabel = extractAskAnswerFromTranscript(events);
        if (answerLabel) {
          let answer = null;
          if (pending.point === REVIEW_ASK_POINTS.RESEARCH) {
            if (answerLabel === "联网调查") {
              answer = REVIEW_ASK_ANSWERS.REVIEW;
            } else if (answerLabel === "不调查") {
              answer = REVIEW_ASK_ANSWERS.SKIP;
            }
          } else {
            if (answerLabel === "代理审核" || answerLabel === "代理复核" || answerLabel === "安排代理") {
              answer = REVIEW_ASK_ANSWERS.REVIEW;
            } else if (answerLabel === "主控自审" || answerLabel === "主控自查") {
              answer = REVIEW_ASK_ANSWERS.SELF;
            } else if (answerLabel === "直接推进" || answerLabel === "跳过，直接推进") {
              answer = REVIEW_ASK_ANSWERS.SKIP;
            }
          }
          if (answer !== null) {
            const scopeKey = `session:${conversationId}${cwd ? `|cwd:${cwd}` : ""}`;
            const { reviewAskFingerprint } = await import("../lib/review-ask.js");
            const fingerprint = pending.fingerprint || reviewAskFingerprint({
              point: pending.point,
              task: pending.task,
              scope: scopeKey,
              candidate_summary: pending.candidate_summary,
              conclusion_summary: pending.conclusion_summary,
            });
            await recordReviewAskDecision(dataPath, {
              fingerprint,
              point: pending.point,
              answer,
              task: pending.task,
            });
          }
          state.pendingAsks.delete(conversationId);
        }
      }
      return {};
    }

    return {};
  }

  async function handleStop(payload = {}) {
    const cwd = resolveCwd(payload);
    const conversationId = payload.conversationId || "default";
    let scope = { state: "not_governed", project: null };
    try {
      scope = await resolveGovernanceScope(dataPath, cwd);
      if (scope.state === "governed") {
        await recordRun(dataPath, {
          stage: "antigravity/stop",
          reason: payload.terminationReason ?? "NO_TOOL_CALL",
          session: conversationId,
          projectId: scope.project?.id ?? null,
          at: new Date().toISOString(),
        });
      }
    } catch {
      // 日志记录失败不阻断结束
    }

    if (scope.state !== "governed") return { decision: "allow" };
    if (state.subagents.has(conversationId)) return { decision: "allow" };
    if (payload.continuationActive === true) return { decision: "allow" };
    if (payload.terminationReason && payload.terminationReason !== "NO_TOOL_CALL") {
      return { decision: "allow" };
    }

    const turnStateFile = dataPath("ldvh", "hook-turn-state.json");
    try {
      await withFileLock(turnStateFile, async () => {
        const cur = await readTurnStateFile(turnStateFile);
        const prefix = `${conversationId}|`;
        let changed = false;
        for (const k of Object.keys(cur)) {
          if (k.startsWith(prefix)) {
            delete cur[k];
            changed = true;
          }
        }
        if (changed) {
          await writeFileAtomic(turnStateFile, `${JSON.stringify(pruneTurnState(cur), null, 2)}\n`, { mode: 0o600, dirMode: 0o700 });
        }
      }, { timeoutMs: 500, staleMs: 5000 });
    } catch {
      // 清理去重状态失败不阻断结束
    }

    try {
      await unlink(turnPathStateFile(dataPath, conversationId)).catch(() => {});
      await pruneStaleTurnPathFiles(dataPath("ldvh", "turn-paths"));
    } catch {
      // 清理路径状态失败不阻断结束
    }

    const entry = getTurnEntry(conversationId);
    if (entry.stopGuardTriggered === true) return { decision: "allow" };
    if (entry.editedFiles.size === 0 && entry.errorSignals === 0) {
      return { decision: "allow" };
    }

    const settings = await readPluginSettings(dataPath).catch(() => ({}));
    const reviewSettings = resolveReviewAskSettings(settings);
    const captureSwitches = resolveCaptureSwitches(settings);
    const reminders = [];

    if (reviewSettings.postWork && entry.editedFiles.size >= 2 && !entry.calledPostWorkAsk) {
      reminders.push(
        `本回合修改了 ${entry.editedFiles.size} 个文件且已开启「收口前复核」开关，请先调用 \`ldvh_review_ask(point="post-work", conclusion_summary=...)\` 请示或派发复核，再向用户做最终交付。`,
      );
    }
    if (captureSwitches.experienceEnabled && entry.hadFailureThenEdit && !entry.calledExperienceAction) {
      reminders.push(
        "本回合经历了报错/拦截并随后修改了文件，请完成当场经验自查：主控不自行查重或落笔，若有可回指的失败机制材料，请调用 `ldvh_pitfall_arm_delegate` 授权并后台派发 `ldvh-experience-recorder`（派完即撒手）；若无则简述跳过原因。",
      );
    }
    if (captureSwitches.frictionEnabled && entry.errorSignals >= 2 && !entry.calledFrictionAction) {
      reminders.push(
        `本回合出现了 ${entry.errorSignals} 次工具失败或拦截信号，请检查是否存在重复卡点或规则冲突；主控不亲自落笔，若有可回指材料，请后台派发 \`ldvh-friction-recorder\` 写入观察缓冲（满 3 次由工具以代理签名自动晋升），若无则简述跳过。`,
      );
    }

    if (reminders.length === 0) return { decision: "allow" };

    entry.stopGuardTriggered = true;
    const reason = `【LDVH 收口前护栏（本回合仅触发一次）】\n${reminders.map((item, idx) => `${idx + 1}. ${item}`).join("\n")}`;
    try {
      await appendGateEvent(dataPath, {
        tool: "hook:stop",
        status: "completed",
        codes: ["continue"],
        detail: reminders.join(" | "),
        sessionId: conversationId,
        cwd,
        source: "hook",
      });
    } catch {
      // 观测记账失败不阻断继续
    }
    return { decision: "continue", reason };
  }

  return {
    state,
    dataPath,
    experienceArming,
    handleSessionStart,
    handlePreInvocation,
    handlePreToolUse,
    handlePostToolUse,
    handleStop,
  };
}
