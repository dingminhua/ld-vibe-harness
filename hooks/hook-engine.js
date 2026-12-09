import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { open, readdir, readFile, stat, unlink } from "node:fs/promises";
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
import { resolveObjectUidArg } from "../lib/object-reference.js";
import { recordRun } from "../lib/idle-runlog.js";
import { withFileLock, writeFileAtomic } from "../lib/atomic-write.js";
import { appendGateEvent } from "../lib/gate-events.js";
import { buildCaptureNotice, resolveCaptureSwitches } from "../lib/capture-notice.js";
import { isProhibitedPitfallCreateAsk, PITFALL_CREATE_ASK_DENIAL_REASON } from "../lib/ask-text-guard.js";
import { readIntentObject } from "../lib/intent-writer.js";
import { readNormObject } from "../lib/norm-writer.js";

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(dirname(dirname(fileURLToPath(import.meta.url))));
const RUNNER_PATH = join(REPO_ROOT, "lib", "git-gate-runner.js");
const IN_FLIGHT_REPAIRS = new Map();

function scheduleBackgroundHookRepair(dataPath, sourceRoot) {
  const key = resolve(dataPath());
  const existing = IN_FLIGHT_REPAIRS.get(key);
  if (existing !== undefined) return existing;
  const task = Promise.resolve()
    .then(() => ensureRegistrationCarrier(dataPath))
    .then(() => repairHooksOnStartup({ dshHomePath: dataPath, sourceRoot }))
    .catch(() => {})
    .finally(() => {
      if (IN_FLIGHT_REPAIRS.get(key) === task) {
        IN_FLIGHT_REPAIRS.delete(key);
      }
    });
  IN_FLIGHT_REPAIRS.set(key, task);
  return task;
}
const TURN_STATE_TTL_MS = 15 * 60 * 1000;
const TURN_STATE_MAX_ENTRIES = 20;

export const HUMAN_GATE_APPROVE_OPTION = "确认执行";
export const HUMAN_GATE_REJECT_OPTION = "拒绝取消";
export const HUMAN_GATE_OPTIONS = Object.freeze([
  HUMAN_GATE_APPROVE_OPTION,
  HUMAN_GATE_REJECT_OPTION,
]);
export const HUMAN_GATE_TTL_MS = 10 * 60 * 1000;
export const SUBAGENT_SESSION_TTL_MS = 60 * 60 * 1000;
export const PENDING_ASK_TTL_MS = 10 * 60 * 1000;
const TRANSCRIPT_TAIL_BYTES = 512 * 1024;
const HUMAN_GATE_OPTION_SET = new Set(HUMAN_GATE_OPTIONS);

const EXTRA_WRITE_TOOLS = new Set([
  "ldvh_register_governed_project",
  "ldvh_unregister_governed_project",
  "ldvh_goal_write",
  "ldvh_intent_write",
  "ldvh_norm_write",
  "ldvh_report_write",
  "ldvh_pitfall_write",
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

const REVIEW_ASK_QUESTION_RE = /^\s*LDVH\s*收口前把关\b/;
const REVIEW_ASK_OPTION_RE = /^(?:代理复核|主控自查)$/;
const CUSTOM_GATE_CONFIRM_Q_RE = /(?:是否|确认|同意|批准|放行|请示)/;
const CUSTOM_GATE_CONFIRM_OPT_RE = /^(?:\(Recommended\)\s*)?(?:(?:确认|同意|批准|立即)(?:受控)?(?:创建|新建|写入|落实|结项|废弃|终结|退役|登记|注册|取消|注销|执行)|(?:确认|同意|批准)(?:该|此|本)?(?:意图|Intent|规范|Norm|操作|提案)?$)/i;
const CUSTOM_GATE_TARGET_PAIRS = [
  [/(?:Intent|意图)/i, /(?:创建|新建|新增|建档|登记|写入|落实|结项|废弃|终结|转入终态|implemented|discarded)/i],
  [/(?:Norm|事实规范|项目规范)/i, /(?:创建|新建|新增|建档|写入|退役|废弃|终结|retired)/i],
  [/管辖/, /(?:登记|注册|接入|纳入|取消|注销|移除|解除)/],
];

/**
 * 识别模型在触发 Hook 门禁前提前自造（或擅自改写）的 Human Gate 动作确认弹窗，避免触发 2 次重复请示。
 * 严格放行收口前把关征询弹窗及普通业务澄清、方案二选一提问。
 */
export function isCustomHumanGateAsk(questionObj) {
  const qText = typeof questionObj?.question === "string" ? questionObj.question.trim() : "";
  const opts = Array.isArray(questionObj?.options)
    ? questionObj.options.map((o) => (typeof o === "string" ? o.trim() : "")).filter(Boolean)
    : [];
  if (!qText) return false;
  if (REVIEW_ASK_QUESTION_RE.test(qText) || opts.some((o) => REVIEW_ASK_OPTION_RE.test(o))) {
    return false;
  }
  const hasExplicitGateMarker = qText.includes("Human Gate")
    || (opts.length === 2 && opts[0] === HUMAN_GATE_APPROVE_OPTION && opts[1] === HUMAN_GATE_REJECT_OPTION);
  if (hasExplicitGateMarker) return true;
  const matchesPair = CUSTOM_GATE_TARGET_PAIRS.some(([objRe, actRe]) => objRe.test(qText) && actRe.test(qText));
  return matchesPair
    && CUSTOM_GATE_CONFIRM_Q_RE.test(qText)
    && opts.some((o) => CUSTOM_GATE_CONFIRM_OPT_RE.test(o));
}

function clipText(value, max = 120) {
  const s = typeof value === "string" ? value.trim() : "";
  if (!s) return "";
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

async function resolveHumanGateSpec(ldvhName, args, { scope, cwd, conversationId } = {}) {
  const quick = isHumanGateAction(ldvhName, args);
  if (!quick.gated) return { gated: false };

  const projectRoot = scope?.project?.path ?? cwd ?? "";
  const factSourceRoot = projectRoot ? join(projectRoot, "ldvh-base") : "";
  const projectId = scope?.project?.id;
  let action = "";
  let targetKey = "";
  let nextStatus = "";
  let title = "";
  let label = quick.label;
  let question = "";

  if (ldvhName === "ldvh_register_governed_project" || ldvhName === "ldvh_unregister_governed_project") {
    const isUnreg = ldvhName === "ldvh_unregister_governed_project";
    action = isUnreg ? "unregister" : "register";
    const targetPath = typeof args?.path === "string" && args.path.trim().length > 0 ? args.path.trim() : (cwd || "");
    const projId = typeof args?.id === "string" && args.id.trim().length > 0 ? args.id.trim() : (basename(targetPath) || "(未命名项目)");
    title = projId;
    targetKey = `${projId}|${targetPath}`;
    const actionLabel = isUnreg ? "取消项目管辖" : "登记受管辖项目";
    label = `${actionLabel}：${projId}${targetPath ? `（${targetPath}）` : ""}`;
    question = `LDVH Human Gate - 是否${actionLabel}：${projId}${targetPath ? `（${targetPath}）` : ""}？`;
  } else if (ldvhName === "ldvh_intent_write") {
    action = args?.action === "create" ? "create" : "update";
    if (action === "create") {
      const draftTitle = typeof args?.frontmatter_draft?.title === "string" ? args.frontmatter_draft.title.trim() : "";
      title = draftTitle || "(未填标题)";
      targetKey = title;
      label = `创建 Intent：${title}`;
      question = `LDVH Human Gate - 是否创建 Intent：${title}？`;
    } else {
      nextStatus = String(args?.frontmatter_after?.status ?? "");
      const rawIntentUid = resolveObjectUidArg(args);
      let resolvedUid = typeof rawIntentUid === "string" ? rawIntentUid.trim() : "";
      let resolvedTitle = typeof args?.frontmatter_after?.title === "string" ? args.frontmatter_after.title.trim() : "";
      if (factSourceRoot && resolvedUid) {
        try {
          const readRes = await readIntentObject({
            factSourceRoot,
            objectUid: resolvedUid,
            currentProjectId: projectId,
          });
          if (readRes?.ok && readRes.value) {
            resolvedUid = readRes.value.object_uid ?? resolvedUid;
            if (!resolvedTitle) {
              resolvedTitle = typeof readRes.value.frontmatter?.title === "string"
                ? readRes.value.frontmatter.title.trim()
                : "";
            }
          }
        } catch {
          // 读取失败时回退到 UID
        }
      }
      title = resolvedTitle || resolvedUid || "(未知 Intent)";
      targetKey = resolvedUid || title;
      const verb = nextStatus === "implemented" ? "落实" : "废弃";
      const reasonText = clipText(args?.frontmatter_after?.disposition || args?.change_summary, 100);
      label = `${verb} Intent：${title}${reasonText ? `（理由：${reasonText}）` : ""}`;
      question = `LDVH Human Gate - 是否${verb} Intent：${title}？${reasonText ? `（理由：${reasonText}）` : ""}`;
    }
  } else if (ldvhName === "ldvh_norm_write") {
    action = args?.action === "create" ? "create" : "update";
    if (action === "create") {
      const draftTitle = typeof args?.frontmatter_draft?.title === "string" ? args.frontmatter_draft.title.trim() : "";
      title = draftTitle || "(未填标题)";
      targetKey = title;
      const dirKey = clipText(args?.frontmatter_draft?.direction_key, 60);
      label = `创建 Norm：${title}${dirKey ? `（方向键：${dirKey}）` : ""}`;
      question = `LDVH Human Gate - 是否创建 Norm：${title}${dirKey ? `（方向键：${dirKey}）` : ""}？`;
    } else {
      nextStatus = "retired";
      const rawNormUid = resolveObjectUidArg(args);
      let resolvedUid = typeof rawNormUid === "string" ? rawNormUid.trim() : "";
      let resolvedTitle = typeof args?.frontmatter_after?.title === "string" ? args.frontmatter_after.title.trim() : "";
      if (factSourceRoot && resolvedUid) {
        try {
          const readRes = await readNormObject({
            factSourceRoot,
            objectUid: resolvedUid,
            currentProjectId: projectId,
          });
          if (readRes?.ok && readRes.value) {
            resolvedUid = readRes.value.object_uid ?? resolvedUid;
            if (!resolvedTitle) {
              resolvedTitle = typeof readRes.value.frontmatter?.title === "string"
                ? readRes.value.frontmatter.title.trim()
                : "";
            }
          }
        } catch {
          // 读取失败时回退到 UID
        }
      }
      title = resolvedTitle || resolvedUid || "(未知 Norm)";
      targetKey = resolvedUid || title;
      const reasonText = clipText(args?.frontmatter_after?.retirement_reason || args?.change_summary, 100);
      label = `退役 Norm：${title}${reasonText ? `（理由：${reasonText}）` : ""}`;
      question = `LDVH Human Gate - 是否退役 Norm：${title}？${reasonText ? `（理由：${reasonText}）` : ""}`;
    }
  }

  if (!question) {
    question = `LDVH Human Gate - 是否执行：${label}？`;
  }
  const fingerprint = sha256Text([
    conversationId || "default",
    projectRoot,
    ldvhName,
    action,
    targetKey,
    nextStatus,
    title,
  ].join("|"));

  return {
    gated: true,
    ldvhName,
    action,
    title,
    label,
    question,
    fingerprint,
    options: [...HUMAN_GATE_OPTIONS],
  };
}

function buildReviewSwitchHint(settings) {
  if (!settings.postWork) return "";
  const mode = settings.silentRun ? "静默执行（直接给派发模板）" : "征询模式（经 ldvh_review_ask / ask_question 请示）";
  return `【LDVH 把关请示开关】已开启：收口前复核｜模式：${mode}。`;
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
      turnId: parsed.turnId,
      readOnlyTurn: parsed.readOnlyTurn === true,
      pendingPaths: Array.isArray(parsed.pendingPaths) ? parsed.pendingPaths.filter((p) => typeof p === "string") : [],
      seenPaths: Array.isArray(parsed.seenPaths) ? parsed.seenPaths.filter((p) => typeof p === "string") : [],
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

async function readJsonLinesTail(filePath, maxBytes = TRANSCRIPT_TAIL_BYTES) {
  if (typeof filePath !== "string" || filePath.length === 0) return [];
  let text = "";
  let fh = null;
  try {
    fh = await open(filePath, "r");
    const info = await fh.stat();
    const size = Number(info.size ?? 0);
    if (size <= 0) return [];
    const start = Math.max(0, size - maxBytes);
    const len = size - start;
    const buf = Buffer.alloc(len);
    const { bytesRead } = await fh.read(buf, 0, len, start);
    text = buf.toString("utf8", 0, bytesRead);
    if (start > 0) {
      const firstNewline = text.indexOf("\n");
      text = firstNewline >= 0 ? text.slice(firstNewline + 1) : "";
    }
  } catch {
    return [];
  } finally {
    await fh?.close().catch(() => {});
  }
  const lines = [];
  for (const line of text.split(/\r?\n/)) {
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

function parseStrictAskAnswerLine(text, allowedSet) {
  if (typeof text !== "string") return null;
  const meaningfulLines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^(?:Created At|Completed At|Duration):/.test(line));
  if (meaningfulLines.length !== 1) return null;
  const match = /^A1:\s*(.+)$/.exec(meaningfulLines[0]);
  if (!match) return null;
  const value = match[1].trim();
  return allowedSet.has(value) ? value : null;
}

function extractSubagentIdFromTranscript(events, afterStepIndex = null) {
  const afterMatches = (ev) => afterStepIndex === null
    || typeof ev?.step_index !== "number"
    || ev.step_index > afterStepIndex;
  const matchEvent = (ev) => {
    const raw = JSON.stringify(ev);
    const match = /\\?"(?:conversationId|childConversationId)\\?"\s*:\s*\\?"([^"\\]+)\\?"/.exec(raw);
    return match && match[1] ? match[1] : null;
  };
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i];
    if (ev?.type !== "GENERIC" || ev?.status !== "DONE") continue;
    if (!afterMatches(ev)) continue;
    const hit = matchEvent(ev);
    if (hit) return hit;
  }
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i];
    if (ev?.type === "PLANNER_RESPONSE") continue;
    if (!afterMatches(ev)) continue;
    const hit = matchEvent(ev);
    if (hit) return hit;
  }
  return null;
}

function extractAskAnswerFromTranscript(events, afterStepIndex = null) {
  const candidateLabels = [
    "代理复核",
    "主控自查",
    "直接推进",
    "安排代理",
    "跳过，直接推进",
  ];
  const labelSet = new Set(candidateLabels);
  const pickSelected = (raw) => {
    if (Array.isArray(raw)) return raw.length === 1 && typeof raw[0] === "string" ? raw[0].trim() : null;
    return typeof raw === "string" ? raw.trim() : null;
  };
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i];
    if (ev?.type === "PLANNER_RESPONSE") continue;
    if (afterStepIndex !== null && typeof ev?.step_index === "number" && ev.step_index <= afterStepIndex) {
      continue;
    }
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
    if (ev?.type === "GENERIC" && ev?.status === "DONE") {
      const strict = parseStrictAskAnswerLine(ev?.content, labelSet);
      if (strict) return strict;
    }
  }
  return null;
}

function humanGateStateFile(dataPath, conversationId) {
  return dataPath("ldvh", "human-gate-state", `${sha256Text(conversationId || "default").slice(0, 16)}.json`);
}

function pendingAskFile(dataPath, conversationId) {
  return dataPath("ldvh", "pending-asks", `${sha256Text(conversationId || "default").slice(0, 16)}.json`);
}

function subagentSessionsFile(dataPath) {
  return dataPath("ldvh", "subagent-sessions.json");
}

function isInsideProtectedHookState(targetPath, cwd, dataPath) {
  if (typeof targetPath !== "string" || targetPath.trim().length === 0) return false;
  const resolvedTarget = safeRealpathDeep(resolve(cwd || process.cwd(), targetPath));
  const normTarget = process.platform === "win32" ? resolvedTarget.toLowerCase() : resolvedTarget;
  const sepChar = process.platform === "win32" ? "\\" : "/";
  for (const protectedPath of [
    dataPath("ldvh", "human-gate-state"),
    subagentSessionsFile(dataPath),
  ]) {
    const resolvedProtected = safeRealpathDeep(protectedPath);
    const normProtected = process.platform === "win32" ? resolvedProtected.toLowerCase() : resolvedProtected;
    if (normTarget === normProtected || normTarget.startsWith(`${normProtected}${sepChar}`)) {
      return true;
    }
  }
  return false;
}

const EXPLICIT_CHAT_REJECTION_RE = /^(?:取消|拒绝|不同意|不要|不用|算了|停止|终止|不执行|不创建|不修改|不写入|不登记|不取消|拒绝取消|cancel|reject|deny|abort|stop|no|nope)(?:[！!。.,，\s]|$)/i;

function isExplicitChatRejection(text) {
  const trimmed = String(text ?? "").trim();
  if (trimmed.length === 0) return false;
  return EXPLICIT_CHAT_REJECTION_RE.test(trimmed);
}

function extractTranscriptUserReply(events, afterStepIndex = null) {
  for (let i = (events?.length ?? 0) - 1; i >= 0; i -= 1) {
    const ev = events[i];
    if (!ev || typeof ev !== "object") continue;
    if (afterStepIndex !== null && (typeof ev?.step_index !== "number" || ev.step_index <= afterStepIndex)) {
      continue;
    }
    if (ev.type !== "USER_INPUT" && ev.role !== "user") continue;
    const raw = ev.content ?? ev.text ?? ev.userInput ?? ev.message ?? "";
    const text = typeof raw === "string" ? raw.trim() : "";
    if (text.length === 0) continue;
    return isExplicitChatRejection(text) ? "rejected" : "replied";
  }
  return null;
}

function pruneExpiredHumanGateState(raw, now = Date.now()) {
  const pending = raw?.pending && typeof raw.pending === "object" && Number(raw.pending.expiresAt) > now
    ? raw.pending
    : null;
  const grant = raw?.grant && typeof raw.grant === "object" && Number(raw.grant.expiresAt) > now
    ? raw.grant
    : null;
  const lastInput = raw?.lastInput
    && typeof raw.lastInput === "object"
    && typeof raw.lastInput.hash === "string"
    && Number(raw.lastInput.expiresAt) > now
    ? raw.lastInput
    : null;
  return {
    pending,
    grant,
    ...(lastInput === null ? {} : { lastInput }),
  };
}

async function readHumanGateState(dataPath, conversationId) {
  const file = humanGateStateFile(dataPath, conversationId);
  try {
    const raw = JSON.parse(await readFile(file, "utf8"));
    return pruneExpiredHumanGateState(raw);
  } catch {
    return { pending: null, grant: null };
  }
}

async function mutateHumanGateState(dataPath, conversationId, mutator) {
  const file = humanGateStateFile(dataPath, conversationId);
  return withFileLock(file, async () => {
    let current = { pending: null, grant: null };
    try {
      current = pruneExpiredHumanGateState(JSON.parse(await readFile(file, "utf8")));
    } catch {
      current = { pending: null, grant: null };
    }
    const rawNext = await mutator(current);
    const merged = rawNext && typeof rawNext === "object" && !Object.hasOwn(rawNext, "lastInput") && current.lastInput
      ? { ...rawNext, lastInput: current.lastInput }
      : rawNext;
    const next = pruneExpiredHumanGateState(merged);
    await writeFileAtomic(file, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 });
    return next;
  }, { timeoutMs: 3000, staleMs: 5000 });
}

/**
 * 仅在受控工具写入实际落盘（completed / partial）后消费对应 Human Gate 授权票据。
 * 写入被机械校验拒绝时保留授权，允许修正参数后直接重试而不再重复弹窗。
 */
export async function consumeHumanGateGrant(dataPath, conversationId, expectedFingerprint = null) {
  let consumed = false;
  await mutateHumanGateState(dataPath, conversationId, (st) => {
    if (!st.grant) return st;
    if (expectedFingerprint !== null && st.grant.fingerprint !== expectedFingerprint) {
      return st;
    }
    consumed = true;
    return {
      pending: st.pending,
      grant: null,
    };
  });
  return { consumed };
}

function classifyHumanGateToolOutcome(payload) {
  if (payload?.error) return "failed";
  if (payload?.toolResult?.isError === true) return "failed";

  const candidates = [payload?.toolResult, payload?.toolResponse, payload?.output];
  for (const item of candidates) {
    if (item === null || item === undefined) continue;
    if (typeof item === "object") {
      const outcome = item?.envelope?.outcome ?? item?.outcome;
      if (typeof outcome === "string") {
        if (outcome === "completed" || outcome === "partial") return "succeeded";
        if (outcome === "rejected" || outcome === "invalid_request" || outcome === "unavailable" || outcome === "execution_error") {
          return "failed";
        }
      }
      if (Array.isArray(item.content)) {
        const textBlock = item.content.find((c) => c?.type === "text" && typeof c?.text === "string");
        if (textBlock) {
          const firstLine = textBlock.text.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim() ?? "";
          if (/^LDVH\s+[\w-]+:\s*(completed|partial)\b/i.test(firstLine)) return "succeeded";
          if (/^LDVH\s+[\w-]+:\s*(rejected|invalid_request|unavailable|execution_error)\b/i.test(firstLine)) return "failed";
        }
      }
    } else if (typeof item === "string") {
      const firstLine = item.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim() ?? "";
      if (/^LDVH\s+[\w-]+:\s*(completed|partial)\b/i.test(firstLine)) return "succeeded";
      if (/^LDVH\s+[\w-]+:\s*(rejected|invalid_request|unavailable|execution_error)\b/i.test(firstLine)) return "failed";
    }
  }
  return "unknown";
}

function latestStepIndexFromTranscript(events) {
  let maxStep = null;
  for (const ev of events ?? []) {
    if (typeof ev?.step_index === "number" && (maxStep === null || ev.step_index > maxStep)) {
      maxStep = ev.step_index;
    }
  }
  return maxStep;
}

function extractHumanGateAnswer(payload, events, afterStepIndex = null) {
  const pickExact = (raw) => {
    if (Array.isArray(raw)) return raw.length === 1 && typeof raw[0] === "string" ? raw[0].trim() : null;
    return typeof raw === "string" ? raw.trim() : null;
  };
  const directCandidates = [payload?.toolResult, payload?.toolResponse, payload?.output];
  for (const item of directCandidates) {
    if (typeof item === "string") {
      const hit = parseStrictAskAnswerLine(item, HUMAN_GATE_OPTION_SET);
      if (hit) return hit;
    } else if (item && typeof item === "object") {
      for (const candidate of [item.selected, item.answer, item.A1]) {
        const val = pickExact(candidate);
        if (val && HUMAN_GATE_OPTION_SET.has(val)) return val;
      }
      if (typeof item.content === "string") {
        const hit = parseStrictAskAnswerLine(item.content, HUMAN_GATE_OPTION_SET);
        if (hit) return hit;
      }
    }
  }
  for (let i = (events?.length ?? 0) - 1; i >= 0; i -= 1) {
    const ev = events[i];
    if (ev?.type !== "GENERIC" || ev?.status !== "DONE") continue;
    if (afterStepIndex !== null && (typeof ev?.step_index !== "number" || ev.step_index <= afterStepIndex)) continue;
    const hit = parseStrictAskAnswerLine(ev?.content, HUMAN_GATE_OPTION_SET);
    if (hit) return hit;
  }
  return null;
}

export function createHookSharedState() {
  return {
    turnCache: new Map(),
    observedFiles: new Map(),
    subagents: new Map(),
    pendingAsks: new Map(),
    pendingSubagentSpawns: new Map(),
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
  const hasExplicitRunner = typeof options.runnerPath === "string" && options.runnerPath.length > 0;
  const runnerPath = hasExplicitRunner ? options.runnerPath : RUNNER_PATH;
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
    entry.stopGuardTriggered = false;
  }

  async function registerSubagentSession(childId, meta) {
    if (typeof childId !== "string" || childId.trim().length === 0) return;
    const id = childId.trim();
    state.subagents.set(id, meta);
    const file = subagentSessionsFile(dataPath);
    try {
      await withFileLock(file, async () => {
        let cur = {};
        try {
          cur = JSON.parse(await readFile(file, "utf8"));
          if (!cur || typeof cur !== "object" || Array.isArray(cur)) cur = {};
        } catch {
          cur = {};
        }
        const now = Date.now();
        const pruned = {};
        for (const [k, v] of Object.entries(cur)) {
          if (v && typeof v === "object" && Number(v.expiresAt) > now) pruned[k] = v;
        }
        pruned[id] = { ...meta, expiresAt: now + SUBAGENT_SESSION_TTL_MS };
        await writeFileAtomic(file, `${JSON.stringify(pruned, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 });
      }, { timeoutMs: 2000, staleMs: 5000 });
    } catch {
      // 持久化失败时仍保留内存登记
    }
  }

  async function isKnownSubagent(conversationId) {
    if (typeof conversationId !== "string" || conversationId.trim().length === 0) return false;
    if (state.subagents.has(conversationId)) return true;
    try {
      const parsed = JSON.parse(await readFile(subagentSessionsFile(dataPath), "utf8"));
      const rec = parsed?.[conversationId];
      if (rec && typeof rec === "object" && Number(rec.expiresAt) > Date.now()) {
        state.subagents.set(conversationId, rec);
        return true;
      }
    } catch {
      // 无持久化记录时按非子代理处理
    }
    return false;
  }

  async function readPendingAsk(conversationId) {
    const mem = state.pendingAsks.get(conversationId);
    if (mem && Number(mem.expiresAt ?? (mem.at + PENDING_ASK_TTL_MS)) > Date.now()) {
      return mem;
    }
    state.pendingAsks.delete(conversationId);
    try {
      const disk = JSON.parse(await readFile(pendingAskFile(dataPath, conversationId), "utf8"));
      if (disk && typeof disk === "object" && Number(disk.expiresAt) > Date.now()) {
        state.pendingAsks.set(conversationId, disk);
        return disk;
      }
    } catch {
      // 无挂起请示
    }
    return null;
  }

  async function writePendingAsk(conversationId, record) {
    const now = Date.now();
    const next = { ...record, at: now, expiresAt: now + PENDING_ASK_TTL_MS };
    state.pendingAsks.set(conversationId, next);
    const file = pendingAskFile(dataPath, conversationId);
    try {
      await withFileLock(file, async () => {
        await writeFileAtomic(file, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 });
      }, { timeoutMs: 2000, staleMs: 5000 });
    } catch {
      // 写盘失败保留内存状态
    }
  }

  async function clearPendingAsk(conversationId) {
    state.pendingAsks.delete(conversationId);
    await unlink(pendingAskFile(dataPath, conversationId)).catch(() => {});
  }

  async function settlePendingReviewAsk(conversationId, cwd, transcriptPath) {
    if (typeof transcriptPath !== "string" || transcriptPath.length === 0) return false;
    const pending = await readPendingAsk(conversationId);
    if (!pending) return false;
    const events = await readJsonLinesTail(transcriptPath);
    const answerLabel = extractAskAnswerFromTranscript(events, pending.afterStepIndex ?? null);
    if (!answerLabel) return false;
    let answer = null;
    if (answerLabel === "代理复核" || answerLabel === "安排代理") {
      answer = REVIEW_ASK_ANSWERS.REVIEW;
    } else if (answerLabel === "主控自查") {
      answer = REVIEW_ASK_ANSWERS.SELF;
    } else if (answerLabel === "直接推进" || answerLabel === "跳过，直接推进") {
      answer = REVIEW_ASK_ANSWERS.SKIP;
    }
    if (answer !== null) {
      const scopeKey = `session:${conversationId}${cwd ? `|cwd:${cwd}` : ""}`;
      const { reviewAskFingerprint } = await import("../lib/review-ask.js");
      const fingerprint = pending.fingerprint || reviewAskFingerprint({
        point: pending.point,
        task: pending.task,
        scope: scopeKey,
        conclusion_summary: pending.conclusion_summary,
      });
      await recordReviewAskDecision(dataPath, {
        fingerprint,
        point: pending.point,
        answer,
        task: pending.task,
      });
    }
    await clearPendingAsk(conversationId);
    return true;
  }

  async function handleSessionStart(payload = {}) {
    const cwd = resolveCwd(payload);
    const conversationId = payload.conversationId || "default";

    if (hasExplicitRunner) {
      try {
        await ensureRegistrationCarrier(dataPath);
        await repairHooksOnStartup({ dshHomePath: dataPath, runnerPath, workspaceRoot });
      } catch {
        // 启动巡检失败不阻断会话初始化
      }
    } else {
      state.repairPromise = scheduleBackgroundHookRepair(dataPath, REPO_ROOT);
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
    if (typeof payload.transcriptPath === "string" && payload.transcriptPath.length > 0) {
      await settlePendingReviewAsk(conversationId, cwd, payload.transcriptPath).catch(() => {});
    }
    const trimmedInput = lastUserInput.trim();
    if (trimmedInput.length > 0) {
      const rawInputHash = sha256Text(trimmedInput);
      try {
        const currentGate = await readHumanGateState(dataPath, conversationId);
        const needUpdateLastInput = currentGate.lastInput?.hash !== rawInputHash;
        const needMarkReply = Boolean(
          currentGate.pending
          && currentGate.pending.originInputHash !== rawInputHash
          && currentGate.pending.humanRepliedInChat !== true,
        );
        if (needUpdateLastInput || needMarkReply) {
          const now = Date.now();
          await mutateHumanGateState(dataPath, conversationId, (st) => {
            const nextLastInput = { hash: rawInputHash, at: now, expiresAt: now + HUMAN_GATE_TTL_MS };
            if (st.pending && st.pending.originInputHash !== rawInputHash) {
              if (isExplicitChatRejection(trimmedInput)) {
                return { pending: null, grant: null, lastInput: nextLastInput };
              }
              return {
                pending: {
                  ...st.pending,
                  humanRepliedInChat: true,
                  repliedAt: now,
                  replyInputHash: rawInputHash,
                },
                grant: st.grant,
                lastInput: nextLastInput,
              };
            }
            return {
              pending: st.pending,
              grant: st.grant,
              lastInput: nextLastInput,
            };
          });
        }
      } catch {
        // 状态更新失败不阻断 PreInvocation
      }
    }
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
    const inputHash = lastUserInput.length > 0
      ? sha256Text(payload.turnId ? payload.turnId + "\0" + lastUserInput : lastUserInput)
      : "";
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
    const changedPaths = await collectGitChangedPaths(scope.project.path);
    for (const p of changedPaths) {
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
          ...(payload.turnId ? { turnId: payload.turnId, seenPaths: changedPaths } : {}),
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
        turnId: payload.turnId,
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

  // Codex delivers the paths and accepts the follow-up context in PostToolUse.
  // Keep the same exclusions and per-turn candidate deduplication as recall above.
  async function handlePathRecall({ cwd, conversationId, turnId, paths, includeGitChanges }) {
    const scope = await resolveGovernanceScope(dataPath, cwd);
    if (scope.state !== "governed" || !turnId) return "";
    const root = scope.project.path;
    const file = turnPathStateFile(dataPath, conversationId);
    const explicit = paths.map((p) => toProjectRelativeSourcePath(p, cwd, root)).filter(Boolean);
    const changed = includeGitChanges ? await collectGitChangedPaths(root) : [];
    const recall = await withFileLock(file, async () => {
      const state = await readTurnPathState(file);
      if (!state || state.turnId !== turnId || state.readOnlyTurn) return null;
      const seen = new Set(state.seenPaths);
      const touched = [...new Set([...explicit, ...changed.filter((p) => !seen.has(p))])];
      if (touched.length === 0) return null;
      const result = await recallByFilePaths({ root, paths: touched, excludeUids: state.notifiedUids });
      await writeFileAtomic(file, JSON.stringify({
        ...state,
        at: Date.now(),
        seenPaths: [...new Set([...seen, ...changed])],
        notifiedUids: [...new Set([...state.notifiedUids, ...(result?.matchedUids ?? [])])],
      }), { mode: 0o600, dirMode: 0o700 });
      return result;
    }, { timeoutMs: 2000, staleMs: 5000 });
    if (!recall?.text) return "";
    await appendGateEvent(dataPath, {
      tool: "hook:path_recall", status: "completed", codes: ["governed"],
      detail: "路径增量提醒 " + recall.shown + " 条", sessionId: conversationId, turnId, cwd, source: "hook",
    }).catch(() => {});
    return recall.text;
  }

  async function handlePreToolUse(payload = {}) {
    const result = await handlePreToolUseCore(payload);
    const isHumanGatePrompt = result?._humanGateEvent === true;
    const publicResult = isHumanGatePrompt
      ? { decision: result.decision, reason: result.reason }
      : result;
    if (publicResult?.decision === "deny" && !isHumanGatePrompt) {
      const entry = getTurnEntry(payload?.conversationId || "default");
      entry.errorSignals += 1;
    }
    if (publicResult?.decision === "deny" || publicResult?.decision === "force_ask") {
      const unwrapped = unwrapLdvhToolCall(payload?.toolCall?.name, payload?.toolCall?.args);
      await appendGateEvent(dataPath, {
        tool: unwrapped?.ldvhName ?? payload?.toolCall?.name ?? "unknown",
        status: (isHumanGatePrompt || publicResult.decision === "force_ask") ? "needs_human_gate" : "rejected",
        codes: [isHumanGatePrompt ? "human_gate_ask_required" : publicResult.decision],
        detail: publicResult.reason ?? "",
        sessionId: payload?.conversationId ?? "",
        cwd: resolveCwd(payload),
        source: "hook",
      });
    }
    return publicResult;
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
    if (rawName !== "ask_question" && transcriptPath) {
      await settlePendingReviewAsk(conversationId, cwd, transcriptPath).catch(() => {});
    }
    const scope = await resolveGovernanceScope(dataPath, cwd);
    const isSubagent = await isKnownSubagent(conversationId);

    async function writeActiveGitSession() {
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
    }

    const unwrapped = unwrapLdvhToolCall(rawName, args);
    if (unwrapped !== null) {
      const { ldvhName, toolArgs } = unwrapped;
      if (ldvhName === "ldvh_session_signature" || ldvhName === "ldvh_precheck_git_commit") {
        await writeActiveGitSession();
      }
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
        if (ldvhName === "ldvh_pitfall_write") {
          if (toolArgs.action !== "create") {
            return {
              decision: "deny",
              reason: "子代理仅允许创建 Pitfall（action=create），禁止修改或终态转换（25 §13）",
            };
          }
          await experienceArming.load({ reload: true });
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

      const gate = await resolveHumanGateSpec(ldvhName, toolArgs, { scope, cwd, conversationId });
      if (gate.gated) {
        const currentGateState = await readHumanGateState(dataPath, conversationId);
        if (currentGateState.grant && currentGateState.grant.fingerprint === gate.fingerprint) {
          trustedCtx.humanApprovedViaHook = true;
          trustedCtx.humanGateFingerprint = gate.fingerprint;
          return {
            decision: "allow",
            overwrite: buildOverwriteWithContext(unwrapped, args, trustedCtx),
          };
        }
        if (
          currentGateState.pending
          && currentGateState.pending.fingerprint === gate.fingerprint
          && currentGateState.pending.askVerified === true
          && transcriptPath
        ) {
          const events = await readJsonLinesTail(transcriptPath);
          const transcriptAnswer = extractHumanGateAnswer(
            {},
            events,
            currentGateState.pending.afterStepIndex ?? null,
          );
          if (transcriptAnswer === HUMAN_GATE_APPROVE_OPTION) {
            const now = Date.now();
            await mutateHumanGateState(dataPath, conversationId, () => ({
              pending: null,
              grant: {
                fingerprint: gate.fingerprint,
                ldvhName: gate.ldvhName,
                action: gate.action,
                title: gate.title,
                grantedAt: now,
                expiresAt: now + HUMAN_GATE_TTL_MS,
              },
            }));
            trustedCtx.humanApprovedViaHook = true;
            trustedCtx.humanGateFingerprint = gate.fingerprint;
            return {
              decision: "allow",
              overwrite: buildOverwriteWithContext(unwrapped, args, trustedCtx),
            };
          }
          if (transcriptAnswer === HUMAN_GATE_REJECT_OPTION) {
            await mutateHumanGateState(dataPath, conversationId, () => ({
              pending: null,
              grant: null,
            }));
            return {
              decision: "deny",
              _humanGateEvent: true,
              reason: `LDVH Human Gate：Human 已选择「${HUMAN_GATE_REJECT_OPTION}」，已终止执行「${gate.label}」。`,
            };
          }
        }
        if (
          !isSubagent
          && toolArgs.human_confirmed === true
          && currentGateState.pending
          && currentGateState.pending.fingerprint === gate.fingerprint
        ) {
          let transcriptReply = null;
          if (transcriptPath) {
            const eventsForReply = await readJsonLinesTail(transcriptPath);
            transcriptReply = extractTranscriptUserReply(
              eventsForReply,
              currentGateState.pending.afterStepIndex ?? null,
            );
            if (transcriptReply === "rejected") {
              await mutateHumanGateState(dataPath, conversationId, () => ({
                pending: null,
                grant: null,
              }));
              return {
                decision: "deny",
                _humanGateEvent: true,
                reason: `LDVH Human Gate：Human 已在对话中明确拒绝，已终止执行「${gate.label}」。`,
              };
            }
          }
          const pendingEntry = currentGateState.pending;
          const textFallbackApproved = pendingEntry.humanRepliedInChat === true
            || transcriptReply === "replied"
            || (pendingEntry.channelMode === "text_fallback" && !pendingEntry.originInputHash);
          if (textFallbackApproved) {
            const now = Date.now();
            await mutateHumanGateState(dataPath, conversationId, () => ({
              pending: null,
              grant: {
                fingerprint: gate.fingerprint,
                ldvhName: gate.ldvhName,
                action: gate.action,
                title: gate.title,
                channel: "chat_text_fallback",
                grantedAt: now,
                expiresAt: now + HUMAN_GATE_TTL_MS,
              },
            }));
            trustedCtx.humanApprovedViaHook = true;
            trustedCtx.humanGateFingerprint = gate.fingerprint;
            return {
              decision: "allow",
              overwrite: buildOverwriteWithContext(unwrapped, args, trustedCtx),
            };
          }
        }
        const samePending = Boolean(
          currentGateState.pending && currentGateState.pending.fingerprint === gate.fingerprint,
        );
        const reuseVerifiedPending = samePending && currentGateState.pending.askVerified === true;
        const events = !reuseVerifiedPending && transcriptPath
          ? await readJsonLinesTail(transcriptPath)
          : [];
        const afterStepIndex = samePending
          ? (currentGateState.pending.afterStepIndex ?? null)
          : (transcriptPath ? latestStepIndexFromTranscript(events) : null);
        const originInputHash = samePending
          ? (currentGateState.pending.originInputHash ?? null)
          : (currentGateState.lastInput?.hash ?? null);
        const channelMode = samePending
          ? (currentGateState.pending.channelMode ?? (transcriptPath ? "dialog" : "text_fallback"))
          : (transcriptPath ? "dialog" : "text_fallback");
        const askFailed = samePending && currentGateState.pending.askFailed === true;
        const humanRepliedInChat = samePending && currentGateState.pending.humanRepliedInChat === true;
        const now = Date.now();
        await mutateHumanGateState(dataPath, conversationId, () => ({
          pending: {
            fingerprint: gate.fingerprint,
            ldvhName: gate.ldvhName,
            action: gate.action,
            title: gate.title,
            label: gate.label,
            question: gate.question,
            options: gate.options,
            afterStepIndex,
            originInputHash,
            channelMode,
            askFailed,
            humanRepliedInChat,
            ...(samePending && currentGateState.pending.repliedAt
              ? { repliedAt: currentGateState.pending.repliedAt }
              : {}),
            ...(samePending && currentGateState.pending.replyInputHash
              ? { replyInputHash: currentGateState.pending.replyInputHash }
              : {}),
            askVerified: reuseVerifiedPending === true,
            ...(reuseVerifiedPending && currentGateState.pending.askVerifiedAt
              ? { askVerifiedAt: currentGateState.pending.askVerifiedAt }
              : {}),
            at: now,
            expiresAt: now + HUMAN_GATE_TTL_MS,
          },
          grant: null,
        }));
        const inTextFallbackMode = !transcriptPath || askFailed === true;
        return {
          decision: "deny",
          _humanGateEvent: true,
          reason: [
            inTextFallbackMode
              ? "LDVH Human Gate：当前会话已进入无弹窗文字确认模式，请先在正文向 Human 呈报完整依据。"
              : "LDVH Human Gate：该操作需先向 Human 呈报依据并通过 ask_question 取得确认。",
            `待确认对象与动作：${gate.label}`,
            `请先在正文向 Human 呈报完整依据，再原样使用以下参数调用 ask_question（必须保留对象标题且仅提供 2 个选项）：`,
            `- questions: ${JSON.stringify([{ question: gate.question, options: gate.options }])}`,
            `取得「${HUMAN_GATE_APPROVE_OPTION}」后直接重试本次工具调用，Hook 将自动放行；若写入因校验失败被拒，修正参数后直接重试即可，无需重复请示（写入成功后授权自动失效）。`,
            `若当前处于侧边聊天等无 ask_question 弹窗通道（或弹窗调用报错），请先在正文完整呈报上述依据并结束本回合，待 Human 在对话中明确文字回复同意后，携带 human_confirmed: true 重试本次工具调用。`,
          ].join("\n"),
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
        if (isProhibitedPitfallCreateAsk(q)) {
          return { decision: "deny", reason: PITFALL_CREATE_ASK_DENIAL_REASON };
        }
      }
      const gateState = await readHumanGateState(dataPath, conversationId);
      if (gateState.pending && questions.length === 1) {
        const q = questions[0];
        const opts = Array.isArray(q.options) ? q.options : [];
        const looksLikeHumanGate = q.question.includes("Human Gate")
          || opts.includes(HUMAN_GATE_APPROVE_OPTION)
          || opts.includes(HUMAN_GATE_REJECT_OPTION)
          || isCustomHumanGateAsk(q);
        if (looksLikeHumanGate) {
          if (gateState.pending.title && !q.question.includes(gateState.pending.title)) {
            return {
              decision: "deny",
              reason: `LDVH Human Gate 提问守卫：question 必须包含待确认对象标题「${gateState.pending.title}」（建议原样使用：${gateState.pending.question}）`,
            };
          }
          if (opts.length !== 2 || opts[0] !== HUMAN_GATE_APPROVE_OPTION || opts[1] !== HUMAN_GATE_REJECT_OPTION) {
            return {
              decision: "deny",
              reason: `LDVH Human Gate 提问守卫：options 必须恰好为 ${JSON.stringify(HUMAN_GATE_OPTIONS)}（仅 2 项，建议原样使用：${gateState.pending.question}）`,
            };
          }
          await mutateHumanGateState(dataPath, conversationId, (st) => ({
            pending: st.pending ? {
              ...st.pending,
              askVerified: true,
              askVerifiedAt: Date.now(),
            } : null,
            grant: st.grant,
          }));
        }
      } else if (!gateState.pending) {
        for (const q of questions) {
          if (isCustomHumanGateAsk(q)) {
            return {
              decision: "deny",
              reason: "LDVH Human Gate 防重复请示守卫：禁止在调用受控写入工具前提前自造 ask_question 确认弹窗（会导致 Human 收到 2 次请示）。请先在对话正文写清呈报依据，再直接调用对应的 ldvh_intent_write / ldvh_norm_write / ldvh_register_governed_project / ldvh_unregister_governed_project 工具，由 Hook 下发唯一标准 2 选项门禁题面。",
            };
          }
        }
      }
      return { decision: "allow" };
    }

    if (rawName === "invoke_subagent" && transcriptPath) {
      const events = await readJsonLinesTail(transcriptPath);
      state.pendingSubagentSpawns.set(conversationId, latestStepIndexFromTranscript(events));
    }

    if (rawName === "write_file" || rawName === "edit_file") {
      const targetPath = args.Path ?? args.path;
      if (isInsideProtectedHookState(targetPath, cwd, dataPath)) {
        return {
          decision: "deny",
          reason: "LDVH Human Gate 守卫：禁止直接修改 human-gate-state 或 subagent-sessions 状态文件",
        };
      }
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

    if (rawName === "run_command" && typeof args.CommandLine === "string" && /human-gate-state|subagent-sessions\.json/i.test(args.CommandLine)) {
      return {
        decision: "deny",
        reason: "LDVH Human Gate 守卫：禁止通过终端命令访问或篡改 human-gate-state 或 subagent-sessions 状态文件",
      };
    }

    if (rawName === "run_command" && isGitCommitCommand(args.CommandLine)) {
      await writeActiveGitSession();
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

    const hasPayloadError = (typeof payload.error === "string" && payload.error.trim().length > 0) || Boolean(payload.error);
    if (hasPayloadError) {
      entry.errorSignals += 1;
      if (rawName === "ask_question") {
        await mutateHumanGateState(dataPath, conversationId, (st) => {
          if (!st.pending) return st;
          return {
            pending: {
              ...st.pending,
              channelMode: "text_fallback",
              askFailed: true,
            },
            grant: st.grant,
          };
        }).catch(() => {});
      }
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
      const afterStepIndex = state.pendingSubagentSpawns.get(conversationId) ?? null;
      state.pendingSubagentSpawns.delete(conversationId);
      let childId = typeof args.conversationId === "string" && args.conversationId.length > 0
        ? args.conversationId
        : null;
      if (!childId && transcriptPath) {
        childId = extractSubagentIdFromTranscript(await readJsonLinesTail(transcriptPath), afterStepIndex);
        if (!childId) {
          await new Promise((r) => setTimeout(r, 80));
          childId = extractSubagentIdFromTranscript(await readJsonLinesTail(transcriptPath), afterStepIndex);
        }
      }
      if (childId) {
        const scope = await resolveGovernanceScope(dataPath, cwd);
        await registerSubagentSession(childId, {
          parentId: conversationId,
          startedAt: new Date().toISOString(),
          scopeState: scope.state,
          conclusion: null,
        });
        if (scope.state === "governed" && scope.project?.path) {
          await experienceArming.load({ reload: true });
          experienceArming.bindForChild({
            parentSessionId: conversationId,
            childSessionId: childId,
            projectPath: scope.project.path,
          });
          await experienceArming.flush();
        }
      }
      return {};
    }

    const unwrapped = unwrapLdvhToolCall(rawName, args);
    if (unwrapped && isHumanGateAction(unwrapped.ldvhName, unwrapped.toolArgs).gated) {
      if (classifyHumanGateToolOutcome(payload) === "succeeded") {
        let fp = typeof unwrapped.toolArgs?._ldvh_context?.humanGateFingerprint === "string"
          ? unwrapped.toolArgs._ldvh_context.humanGateFingerprint
          : null;
        if (!fp) {
          try {
            const scope = await resolveGovernanceScope(dataPath, cwd);
            const gate = await resolveHumanGateSpec(unwrapped.ldvhName, unwrapped.toolArgs, { scope, cwd, conversationId });
            fp = gate?.fingerprint ?? null;
          } catch {
            // 忽略解析异常
          }
        }
        if (fp) {
          await consumeHumanGateGrant(dataPath, conversationId, fp);
        }
      }
    }
    if (unwrapped?.ldvhName === "ldvh_pitfall_arm_delegate" || unwrapped?.ldvhName === "ldvh_pitfall_write") {
      entry.calledExperienceAction = true;
    }
    if (unwrapped && unwrapped.ldvhName === "ldvh_review_ask") {
      const { toolArgs } = unwrapped;
      if (toolArgs.point !== REVIEW_ASK_POINTS.POST_WORK) {
        return {};
      }
      entry.calledPostWorkAsk = true;
      if (typeof toolArgs.record_decision === "string" && toolArgs.record_decision.length > 0) {
        await clearPendingAsk(conversationId);
        return {};
      }
      const events = transcriptPath ? await readJsonLinesTail(transcriptPath) : [];
      const afterStepIndex = transcriptPath ? latestStepIndexFromTranscript(events) : null;
      await writePendingAsk(conversationId, {
        point: REVIEW_ASK_POINTS.POST_WORK,
        task: toolArgs.task ?? "",
        conclusion_summary: toolArgs.conclusion_summary,
        fingerprint: payload?.toolResult?.fingerprint ?? null,
        afterStepIndex,
      });
      return {};
    }

    if (rawName === "ask_question") {
      const gateState = await readHumanGateState(dataPath, conversationId);
      if (gateState.pending) {
        let events = transcriptPath ? await readJsonLinesTail(transcriptPath) : [];
        let gateAnswer = extractHumanGateAnswer(payload, events, gateState.pending.afterStepIndex ?? null);
        if (!gateAnswer && transcriptPath) {
          await new Promise((r) => setTimeout(r, 80));
          events = await readJsonLinesTail(transcriptPath);
          gateAnswer = extractHumanGateAnswer(payload, events, gateState.pending.afterStepIndex ?? null);
        }
        if (gateAnswer === HUMAN_GATE_APPROVE_OPTION) {
          const now = Date.now();
          await mutateHumanGateState(dataPath, conversationId, (st) => ({
            pending: null,
            grant: st.pending ? {
              fingerprint: st.pending.fingerprint,
              ldvhName: st.pending.ldvhName,
              action: st.pending.action,
              title: st.pending.title,
              grantedAt: now,
              expiresAt: now + HUMAN_GATE_TTL_MS,
            } : null,
          }));
        } else if (gateAnswer === HUMAN_GATE_REJECT_OPTION) {
          await mutateHumanGateState(dataPath, conversationId, () => ({ pending: null, grant: null }));
        }
      }
      if (transcriptPath) {
        const settled = await settlePendingReviewAsk(conversationId, cwd, transcriptPath);
        if (!settled) {
          await new Promise((r) => setTimeout(r, 80));
          await settlePendingReviewAsk(conversationId, cwd, transcriptPath);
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
    if (await isKnownSubagent(conversationId)) return { decision: "allow" };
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
        "本回合经历了报错/拦截并随后修改了文件，请完成当场经验自查：主控不自行查重或落笔，若有可回指的失败机制材料，**免事前询问 Human（严禁弹窗或文字反问是否沉淀），直接授权并后台派发**：请调用 `ldvh_pitfall_arm_delegate` 授权并后台派发 `ldvh-experience-recorder`（派完即撒手）；若无则简述跳过原因。",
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
    handlePathRecall,
    handlePreToolUse,
    handlePostToolUse,
    handleStop,
  };
}
