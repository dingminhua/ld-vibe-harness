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
import { guidanceTextFor, migrationLineFor, noticeTextFor } from "../lib/guidance-text.js";
import { recallByFilePaths } from "../lib/source-recall.js";
import { buildNormDirectoryForRoot, normDirectoryDigest, NORM_DIRECTORY_BUDGET_CHARS } from "../lib/norm-directory.js";
import { buildGoalAnchorForRoot, GOAL_ANCHOR_BUDGET_CHARS } from "../lib/goal-anchor.js";
import { writeShapedTools } from "../lib/host-seams.js";
import { createExperienceArming } from "../lib/experience-arming.js";
import { resolveObjectUidArg } from "../lib/object-reference.js";
import { withFileLock, writeFileAtomic } from "../lib/atomic-write.js";
import { appendGateEvent } from "../lib/gate-events.js";
import { isProhibitedPitfallCreateAsk, PITFALL_CREATE_ASK_DENIAL_REASON } from "../lib/ask-text-guard.js";
import { readIntentObject, listIntentObjects, isTerminalIntentStatus } from "../lib/intent-writer.js";
import { listInboxDrafts, getInboxDraft } from "../lib/intent-inbox.js";
import { readNormObject, isPathsOnlyNormUpdate } from "../lib/norm-writer.js";
import { assessCommitRisk } from "../lib/review-risk.js";
import { repoHashForGitCommonDir, resolveGitCommonDirSafe } from "../lib/session-signature.js";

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
const SESSION_INJECT_TTL_MS = 24 * 60 * 60 * 1000;
const TURN_STATE_MAX_ENTRIES = 20;

export const HUMAN_GATE_APPROVE_OPTION = "确认执行";
export const HUMAN_GATE_REJECT_OPTION = "拒绝取消";
export const HUMAN_GATE_OPTIONS = Object.freeze([
  HUMAN_GATE_APPROVE_OPTION,
  HUMAN_GATE_REJECT_OPTION,
]);
export const HUMAN_GATE_TTL_MS = 10 * 60 * 1000;
const HUMAN_GATE_MAX_SLOTS = 5;
export const SUBAGENT_SESSION_TTL_MS = 60 * 60 * 1000;
const TRANSCRIPT_TAIL_BYTES = 512 * 1024;
const HUMAN_GATE_OPTION_SET = new Set(HUMAN_GATE_OPTIONS);

const EXTRA_WRITE_TOOLS = new Set([
  "ldvh_project_admin",
  "ldvh_goal_write",
  "ldvh_intent_write",
  "ldvh_norm_write",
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

const WRITE_FILE_TOOLS = new Set([
  "write_file",
  "edit_file",
  "write_to_file",
  "replace_file_content",
  "multi_replace_file_content",
  "apply_patch",
]);

function extractWriteToolPaths(rawName, args) {
  if (!args || typeof args !== "object") return [];
  const out = [];
  const direct = args.Path ?? args.path ?? args.TargetFile ?? args.target_file ?? args.file_path;
  if (typeof direct === "string" && direct.trim()) out.push(direct.trim());
  if (rawName === "apply_patch" && typeof args.patch === "string") {
    for (const m of args.patch.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)) {
      if (m[1] && m[1].trim()) out.push(m[1].trim());
    }
  }
  return [...new Set(out)];
}

function extractWriteToolPath(rawName, args) {
  return extractWriteToolPaths(rawName, args)[0] ?? "";
}

function extractWriteToolSnippets(rawName, args) {
  if (!args || typeof args !== "object") return [];
  const snippets = [];
  for (const key of ["Content", "content", "CodeContent", "Replacement", "ReplacementContent"]) {
    if (typeof args[key] === "string" && args[key].trim()) {
      snippets.push(args[key].slice(0, 2000));
    }
  }
  if (Array.isArray(args.ReplacementChunks)) {
    for (const chunk of args.ReplacementChunks.slice(0, 6)) {
      if (typeof chunk?.ReplacementContent === "string" && chunk.ReplacementContent.trim()) {
        snippets.push(chunk.ReplacementContent.slice(0, 2000));
      }
    }
  }
  if (rawName === "apply_patch" && typeof args.patch === "string") {
    const added = args.patch.split(/\r?\n/).filter((l) => l.startsWith("+") && !l.startsWith("+++")).map((l) => l.slice(1)).join("\n").trim();
    if (added) snippets.push(added.slice(0, 2000));
  }
  return snippets.slice(0, 6);
}

function isHumanGateAction(ldvhName, args) {
  if (ldvhName === "ldvh_project_admin") {
    const verb = args?.action === "unregister" ? "取消管辖项目" : "登记管辖项目";
    return { gated: true, label: `${verb} ${args?.id ?? ""}`.trim() };
  }
  if (ldvhName === "ldvh_goal_write") {
    const verb = args?.action === "create" ? "创建" : "修订";
    return { gated: true, label: `${verb} Goal` };
  }
  if (ldvhName === "ldvh_intent_write") {
    if (args?.action === "create") {
      return { gated: true, label: `创建 Intent「${args?.frontmatter_draft?.title ?? ""}」` };
    }
    if (args?.action === "promote") {
      return { gated: true, label: `认领草稿创建 Intent「${args?.frontmatter_draft?.title ?? args?.draft_id ?? ""}」` };
    }
    const nextStatus = args?.frontmatter_after?.status;
    if (args?.action === "update" && isTerminalIntentStatus(nextStatus)) {
      return { gated: true, label: `将 Intent 转入终态 ${nextStatus}` };
    }
  }
  if (ldvhName === "ldvh_norm_write") {
    if (args?.action === "create") {
      return { gated: true, label: `创建 Norm「${args?.frontmatter_draft?.title ?? ""}」` };
    }
    if (args?.action === "update") {
      if (args?.frontmatter_after?.status === "retired") {
        return { gated: true, label: "将 Norm 转入终态 retired" };
      }
      return { gated: true, label: "修订 Norm" };
    }
  }
  return { gated: false, label: "" };
}

const CUSTOM_GATE_CONFIRM_Q_RE = /(?:是否|确认|同意|批准|放行|请示)/;
const CUSTOM_GATE_CONFIRM_OPT_RE = /^(?:\(Recommended\)\s*)?(?:(?:确认|同意|批准|立即)(?:受控)?(?:创建|新建|写入|落实|结项|废弃|终结|退役|登记|注册|取消|注销|执行)|(?:确认|同意|批准)(?:该|此|本)?(?:意图|Intent|规范|Norm|操作|提案)?$)/i;
const CUSTOM_GATE_TARGET_PAIRS = [
  [/(?:Intent|意图)/i, /(?:创建|新建|新增|建档|登记|写入|落实|结项|废弃|终结|转入终态|done|dropped|implemented|discarded)/i],
  [/(?:Norm|事实规范|项目规范)/i, /(?:创建|新建|新增|建档|写入|修订|更新|退役|废弃|终结|retired)/i],
  [/(?:Goal|项目目标)/i, /(?:创建|新建|修订|修改|更新|改写|变更)/i],
  [/管辖/, /(?:登记|注册|接入|纳入|取消|注销|移除|解除)/],
];

/**
 * 识别模型在触发 Hook 门禁前提前自造（或擅自改写）的 Human Gate 动作确认弹窗，避免触发 2 次重复请示。
 * 放行普通业务澄清、方案二选一提问。
 */
export function isCustomHumanGateAsk(questionObj) {
  const qText = typeof questionObj?.question === "string" ? questionObj.question.trim() : "";
  const opts = Array.isArray(questionObj?.options)
    ? questionObj.options.map((o) => (typeof o === "string" ? o.trim() : "")).filter(Boolean)
    : [];
  if (!qText) return false;
  const hasExplicitGateMarker = qText.includes("Human Gate")
    || (opts.length === 2 && opts[0] === HUMAN_GATE_APPROVE_OPTION && opts[1] === HUMAN_GATE_REJECT_OPTION);
  if (hasExplicitGateMarker) return true;
  const matchesPair = CUSTOM_GATE_TARGET_PAIRS.some(([objRe, actRe]) => objRe.test(qText) && actRe.test(qText));
  return matchesPair
    && CUSTOM_GATE_CONFIRM_Q_RE.test(qText)
    && opts.some((o) => CUSTOM_GATE_CONFIRM_OPT_RE.test(o));
}

function normalizeGatePath(targetPath) {
  if (typeof targetPath !== "string" || targetPath.trim().length === 0) return "";
  const resolved = safeRealpathDeep(targetPath.trim());
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function clipText(value, max = 120) {
  const s = typeof value === "string" ? value.trim() : "";
  if (!s) return "";
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

async function resolveHumanGateSpec(ldvhName, args, { scope, cwd, conversationId, dataPath } = {}) {
  const quick = isHumanGateAction(ldvhName, args);
  if (!quick.gated) return { gated: false };

  const projectRoot = scope?.project?.path ?? cwd ?? "";
  const factSourceRoot = projectRoot ? join(projectRoot, "ldvh-base") : "";
  const projectId = scope?.project?.id;
  let action = "";
  let targetKey = "";
  let nextStatus = "";
  let title = "";
  let resolvedUidForFingerprint = "";
  let label = quick.label;
  let question = "";

  if (ldvhName === "ldvh_project_admin") {
    const isUnreg = args?.action === "unregister";
    action = isUnreg ? "unregister" : "register";
    const targetPath = typeof args?.path === "string" && args.path.trim().length > 0 ? args.path.trim() : (cwd || "");
    const projId = typeof args?.id === "string" && args.id.trim().length > 0 ? args.id.trim() : (basename(targetPath) || "(未命名项目)");
    title = projId;
    targetKey = `${projId}|${normalizeGatePath(targetPath)}`;
    const actionLabel = isUnreg ? "取消项目管辖" : "登记受管辖项目";
    label = `${actionLabel}：${projId}${targetPath ? `（${targetPath}）` : ""}`;
    question = `LDVH Human Gate - 是否${actionLabel}：${projId}${targetPath ? `（${targetPath}）` : ""}？`;
  } else if (ldvhName === "ldvh_goal_write") {
    action = args?.action === "create" ? "create" : "update";
    const rawTitle = action === "create" ? args?.frontmatter_draft?.title : args?.frontmatter_after?.title;
    title = (typeof rawTitle === "string" && rawTitle.trim().length > 0) ? rawTitle.trim() : "项目目标";
    targetKey = title;
    const actionLabel = action === "create" ? "创建 Goal" : "修订 Goal";
    label = `${actionLabel}：${title}`;
    question = `LDVH Human Gate - 是否${actionLabel}：${title}？`;
  } else if (ldvhName === "ldvh_intent_write") {
    action = args?.action === "promote" ? "create" : (args?.action === "create" ? "create" : "update");
    if (args?.action === "create" || args?.action === "promote") {
      let draftTitle = typeof args?.frontmatter_draft?.title === "string" ? args.frontmatter_draft.title.trim() : "";
      if (!draftTitle && args?.action === "promote" && typeof args?.draft_id === "string" && projectId) {
        try {
          const draft = await getInboxDraft({ dataPath, projectId, draftId: args.draft_id });
          if (draft?.title) draftTitle = draft.title.trim();
        } catch {
          // 读取草稿标题失败不影响回落
        }
      }
      title = draftTitle || "(未填标题)";
      targetKey = title;
      label = `${args?.action === "promote" ? "认领草稿创建" : "创建"} Intent：${title}`;
      question = `LDVH Human Gate - 是否${args?.action === "promote" ? "认领草稿创建" : "创建"} Intent：${title}？`;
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
      resolvedUidForFingerprint = resolvedUid;
      const isDone = nextStatus === "done" || nextStatus === "implemented";
      const verb = isDone ? "落实" : "废弃";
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
      const isRetire = args?.frontmatter_after?.status === "retired";
      nextStatus = isRetire ? "retired" : "active";
      const rawNormUid = resolveObjectUidArg(args);
      let resolvedUid = typeof rawNormUid === "string" ? rawNormUid.trim() : "";
      let resolvedTitle = typeof args?.frontmatter_after?.title === "string" ? args.frontmatter_after.title.trim() : "";
      let pathsOnly = false;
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
            if (!isRetire && isPathsOnlyNormUpdate({
              currentFrontmatter: readRes.value.frontmatter,
              currentBody: readRes.value.body,
              nextFrontmatter: args?.frontmatter_after,
              nextBody: args?.body_markdown_after,
              frontmatterRemovals: args?.frontmatter_removals,
            })) {
              pathsOnly = true;
            }
          }
        } catch {
          // 读取失败时回退到门禁拦阻（fail-closed）
        }
      }
      if (pathsOnly) {
        return { gated: false, ldvhName, action, title: resolvedTitle, label: "", question: "", options: [], fingerprint: null };
      }
      title = resolvedTitle || resolvedUid || "(未知 Norm)";
      targetKey = resolvedUid || title;
      resolvedUidForFingerprint = resolvedUid;
      const reasonText = clipText(args?.frontmatter_after?.retirement_reason || args?.change_summary, 100);
      const verb = isRetire ? "退役" : "修订";
      label = `${verb} Norm：${title}${reasonText ? `（理由：${reasonText}）` : ""}`;
      question = `LDVH Human Gate - 是否${verb} Norm：${title}？${reasonText ? `（理由：${reasonText}）` : ""}`;
    }
  }

  if (!question) {
    question = `LDVH Human Gate - 是否执行：${label}？`;
  }
  const normProjectRoot = normalizeGatePath(projectRoot);
  const titlePart = (
    action === "update"
    && (ldvhName === "ldvh_intent_write" || ldvhName === "ldvh_norm_write")
    && resolvedUidForFingerprint
  )
    ? ""
    : title;
  const fingerprint = sha256Text([
    conversationId || "default",
    normProjectRoot,
    ldvhName,
    action,
    targetKey,
    nextStatus,
    titlePart,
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

function isExperienceAccumulationEnabled(settings) {
  if (!settings || typeof settings !== "object") return false;
  const masterOn = settings.proxyAssistEnabled !== false && settings.idleAssistEnabled !== false;
  return masterOn && settings.experienceAccumulationEnabled !== false;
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

function sessionInjectStateFile(dataPath, conversationId) {
  return dataPath("ldvh", "session-inject", `${sha256Text(conversationId || "default").slice(0, 16)}.json`);
}

async function readSessionInjectState(dataPath, conversationId) {
  const file = sessionInjectStateFile(dataPath, conversationId);
  try {
    const raw = await readFile(file, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { goalInjected: false, intentSummaryInjected: false, normDirDigest: null, notifiedUids: [] };
    }
    if (!Number.isFinite(parsed.at) || (Date.now() - parsed.at) > SESSION_INJECT_TTL_MS) {
      return { goalInjected: false, intentSummaryInjected: false, normDirDigest: null, notifiedUids: [] };
    }
    return {
      goalInjected: parsed.goalInjected === true,
      intentSummaryInjected: parsed.intentSummaryInjected === true,
      normDirDigest: typeof parsed.normDirDigest === "string" ? parsed.normDirDigest : null,
      notifiedUids: Array.isArray(parsed.notifiedUids) ? parsed.notifiedUids.filter((u) => typeof u === "string" && u.length > 0) : [],
    };
  } catch {
    return { goalInjected: false, intentSummaryInjected: false, normDirDigest: null, notifiedUids: [] };
  }
}

async function updateSessionInjectState(dataPath, conversationId, updater) {
  const file = sessionInjectStateFile(dataPath, conversationId);
  try {
    return await withFileLock(file, async () => {
      const current = await readSessionInjectState(dataPath, conversationId);
      const next = await updater(current);
      const payload = {
        at: Date.now(),
        goalInjected: next.goalInjected === true,
        intentSummaryInjected: next.intentSummaryInjected === true,
        normDirDigest: typeof next.normDirDigest === "string" ? next.normDirDigest : null,
        notifiedUids: [...new Set((next.notifiedUids ?? []).filter((u) => typeof u === "string" && u.length > 0))],
      };
      await writeFileAtomic(file, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 });
      return payload;
    }, { timeoutMs: 1500, staleMs: 5000 });
  } catch {
    return null;
  }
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
      pendingSnippets: Array.isArray(parsed.pendingSnippets) ? parsed.pendingSnippets.filter((s) => typeof s === "string") : [],
      seenPaths: Array.isArray(parsed.seenPaths) ? parsed.seenPaths.filter((p) => typeof p === "string") : [],
      notifiedUids: Array.isArray(parsed.notifiedUids) ? parsed.notifiedUids.filter((u) => typeof u === "string") : [],
      pendingRiskReminder: typeof parsed.pendingRiskReminder === "string" ? parsed.pendingRiskReminder : "",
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
      { timeout: 2000, windowsHide: true, maxBuffer: 256 * 1024 },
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

const ASK_HEADER_META_RE = /^(?:Created At|Completed At|Duration|Started At|Finished At|Elapsed):\s*.+$/i;

function parseStrictAskAnswerLine(text, allowedList, questionIndex = 1, { singleLineOnly = true } = {}) {
  if (typeof text !== "string") return null;
  const options = Array.isArray(allowedList) ? allowedList : [...allowedList];
  const allowedSet = new Set(options);
  const nonEmptyLines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  // 仅跳过顶部连续的宿主元数据行；遇到任意非元数据行即停止，防止命令自由输出夹带伪造 A1 行
  let bodyStart = 0;
  while (bodyStart < nonEmptyLines.length && ASK_HEADER_META_RE.test(nonEmptyLines[bodyStart])) {
    bodyStart += 1;
  }
  const bodyLines = nonEmptyLines.slice(bodyStart);
  if (bodyLines.length === 0) return null;
  if (singleLineOnly && bodyLines.length !== 1) return null;
  const targetIndex = String(questionIndex);
  const seenKeys = new Set();
  let matchedRaw = null;
  for (const line of bodyLines) {
    const match = /^A(\d+):\s*(.+)$/.exec(line);
    if (!match) return null;
    if (seenKeys.has(match[1])) return null;
    seenKeys.add(match[1]);
    if (match[1] === targetIndex) {
      matchedRaw = match[2].trim();
    }
  }
  if (matchedRaw === null) return null;
  if (allowedSet.has(matchedRaw)) return matchedRaw;
  const numberedMatch = /^(\d+)\.\s*(.+)$/.exec(matchedRaw);
  if (numberedMatch) {
    const pos = Number(numberedMatch[1]);
    const label = numberedMatch[2].trim();
    if (Number.isInteger(pos) && pos >= 1 && pos <= options.length && options[pos - 1] === label) {
      return label;
    }
  }
  return null;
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

function humanGateStateFile(dataPath, conversationId) {
  return dataPath("ldvh", "human-gate-state", `${sha256Text(conversationId || "default").slice(0, 16)}.json`);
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

function normalizeGateSlotList(list, legacySingle, timeField, now) {
  const byFp = new Map();
  const candidates = [];
  if (Array.isArray(list)) candidates.push(...list);
  if (legacySingle && typeof legacySingle === "object") candidates.push(legacySingle);
  for (const item of candidates) {
    if (!item || typeof item !== "object" || typeof item.fingerprint !== "string" || !item.fingerprint) continue;
    if (Number(item.expiresAt) <= now) continue;
    const prev = byFp.get(item.fingerprint);
    if (!prev || Number(item[timeField] ?? 0) >= Number(prev[timeField] ?? 0)) {
      byFp.set(item.fingerprint, item);
    }
  }
  const sorted = [...byFp.values()].sort((a, b) => Number(a[timeField] ?? 0) - Number(b[timeField] ?? 0));
  return sorted.slice(-HUMAN_GATE_MAX_SLOTS);
}

const HUMAN_GATE_CONSUMED_STEPS_MAX = 20;

function normalizeConsumedStepIndices(rawList) {
  if (!Array.isArray(rawList)) return [];
  return [...new Set(rawList.filter((n) => typeof n === "number" && Number.isInteger(n)))].slice(-HUMAN_GATE_CONSUMED_STEPS_MAX);
}

function pruneExpiredHumanGateState(raw, now = Date.now()) {
  const pendings = normalizeGateSlotList(raw?.pendings, raw?.pending, "at", now);
  const grants = normalizeGateSlotList(raw?.grants, raw?.grant, "grantedAt", now);
  const consumedStepIndices = normalizeConsumedStepIndices(raw?.consumedStepIndices);
  const lastInput = raw?.lastInput
    && typeof raw.lastInput === "object"
    && typeof raw.lastInput.hash === "string"
    && Number(raw.lastInput.expiresAt) > now
    ? raw.lastInput
    : null;
  return {
    pending: pendings[pendings.length - 1] ?? null,
    grant: grants[grants.length - 1] ?? null,
    pendings,
    grants,
    consumedStepIndices,
    ...(lastInput === null ? {} : { lastInput }),
  };
}

async function readHumanGateState(dataPath, conversationId) {
  const file = humanGateStateFile(dataPath, conversationId);
  try {
    const raw = JSON.parse(await readFile(file, "utf8"));
    return pruneExpiredHumanGateState(raw);
  } catch {
    return { pending: null, grant: null, pendings: [], grants: [], consumedStepIndices: [] };
  }
}

async function mutateHumanGateState(dataPath, conversationId, mutator) {
  const file = humanGateStateFile(dataPath, conversationId);
  return withFileLock(file, async () => {
    let current = { pending: null, grant: null, pendings: [], grants: [], consumedStepIndices: [] };
    try {
      current = pruneExpiredHumanGateState(JSON.parse(await readFile(file, "utf8")));
    } catch {
      current = { pending: null, grant: null, pendings: [], grants: [], consumedStepIndices: [] };
    }
    const rawNext = await mutator(current);
    const merged = rawNext && typeof rawNext === "object" ? { ...rawNext } : {};
    if (!Object.hasOwn(merged, "lastInput") && current.lastInput) {
      merged.lastInput = current.lastInput;
    }
    if (!Object.hasOwn(merged, "consumedStepIndices") && current.consumedStepIndices.length > 0) {
      merged.consumedStepIndices = current.consumedStepIndices;
    }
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
    if (st.grants.length === 0) return st;
    if (expectedFingerprint === null) {
      consumed = true;
      return {
        pendings: st.pendings,
        grants: [],
      };
    }
    const remaining = st.grants.filter((g) => g.fingerprint !== expectedFingerprint);
    if (remaining.length === st.grants.length) return st;
    consumed = true;
    return {
      pendings: st.pendings,
      grants: remaining,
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

function extractHumanGateAnswerWithMeta(payload, events, afterStepIndex = null, consumedStepIndices = [], questionIndex = 1) {
  const consumedSet = new Set(normalizeConsumedStepIndices(consumedStepIndices));
  const pickExact = (raw) => {
    if (Array.isArray(raw)) return raw.length === 1 && typeof raw[0] === "string" ? raw[0].trim() : null;
    return typeof raw === "string" ? raw.trim() : null;
  };
  const directCandidates = [payload?.toolResult, payload?.toolResponse, payload?.output];
  for (const item of directCandidates) {
    if (typeof item === "string") {
      const hit = parseStrictAskAnswerLine(item, HUMAN_GATE_OPTIONS, questionIndex);
      if (hit) return { answer: hit, stepIndex: null };
    } else if (item && typeof item === "object") {
      for (const candidate of [item.selected, item.answer, item.A1]) {
        const val = pickExact(candidate);
        if (val && HUMAN_GATE_OPTION_SET.has(val)) return { answer: val, stepIndex: null };
      }
      if (typeof item.content === "string") {
        const hit = parseStrictAskAnswerLine(item.content, HUMAN_GATE_OPTIONS, questionIndex);
        if (hit) return { answer: hit, stepIndex: null };
      }
    }
  }
  for (let i = (events?.length ?? 0) - 1; i >= 0; i -= 1) {
    const ev = events[i];
    if (ev?.type !== "GENERIC" || ev?.status !== "DONE") continue;
    const stepIndex = typeof ev?.step_index === "number" && Number.isInteger(ev.step_index) ? ev.step_index : null;
    if (stepIndex !== null && consumedSet.has(stepIndex)) continue;
    if (afterStepIndex !== null && (stepIndex === null || stepIndex <= afterStepIndex)) continue;
    const hit = parseStrictAskAnswerLine(ev?.content, HUMAN_GATE_OPTIONS, questionIndex);
    if (hit) return { answer: hit, stepIndex };
  }
  return null;
}

function matchSingleGatePending(pendings, args) {
  if (!Array.isArray(pendings) || pendings.length === 0) return null;
  const questions = Array.isArray(args?.questions) ? args.questions : [];
  if (questions.length !== 1) return null;
  const qObj = questions[0];
  const qText = typeof qObj?.question === "string" ? qObj.question.trim() : "";
  if (!qText) return null;
  const opts = Array.isArray(qObj?.options) ? qObj.options : [];
  const hasGateMarker = qText.includes("Human Gate")
    || opts.includes(HUMAN_GATE_APPROVE_OPTION)
    || opts.includes(HUMAN_GATE_REJECT_OPTION)
    || isCustomHumanGateAsk(qObj);
  const reversed = [...pendings].reverse();
  const verifiedExact = reversed.find((p) => p.askVerified === true && p.question === qText);
  if (verifiedExact) return verifiedExact;
  if (hasGateMarker) {
    const verifiedTitle = reversed.find((p) => p.askVerified === true && p.title && qText.includes(p.title));
    if (verifiedTitle) return verifiedTitle;
  }
  const exactUnverified = reversed.find((p) => p.question === qText);
  if (exactUnverified) return exactUnverified;
  if (hasGateMarker) {
    const titleUnverified = reversed.find((p) => p.title && qText.includes(p.title));
    if (titleUnverified) return titleUnverified;
  }
  return null;
}

export function createHookSharedState() {
  return {
    turnCache: new Map(),
    observedFiles: new Map(),
    subagents: new Map(),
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
        pendingSnippets: [],
        notifiedUids: new Set(),
        sessionNotifiedUids: new Set(),
        goalInjected: false,
        intentSummaryInjected: false,
        normDirDigest: null,
        readOnlyTurn: false,
        errorSignals: 0,
        hadFailureThenEdit: false,
        calledExperienceAction: false,
        calledReviewerAction: false,
        pendingRiskReminder: "",
        stopGuardTriggered: false,
      };
      state.turnCache.set(key, entry);
    }
    return entry;
  }

  function resetTurnSignals(entry) {
    entry.editedFiles = new Set();
    entry.pendingPaths = new Set();
    entry.pendingSnippets = [];
    entry.notifiedUids = new Set();
    entry.readOnlyTurn = false;
    entry.errorSignals = 0;
    entry.hadFailureThenEdit = false;
    entry.calledExperienceAction = false;
    entry.calledReviewerAction = false;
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

    const guidanceText = guidanceTextFor(scope.state);
    const notice = noticeTextFor(scope);
    let anchorText = "";
    if (scope.state === "governed" && scope.project?.path) {
      try {
        const anchor = await buildGoalAnchorForRoot({
          root: scope.project.path,
          budgetChars: GOAL_ANCHOR_BUDGET_CHARS,
        });
        if (anchor?.text) {
          anchorText = anchor.text;
          entry.goalInjected = true;
          await updateSessionInjectState(dataPath, conversationId, (cur) => ({
            ...cur,
            goalInjected: true,
          }));
        }
      } catch {
        // 目标锚点构建失败不阻断会话初始化
      }
    }
    const combined = [notice, guidanceText, anchorText].filter(Boolean).join("\n\n");
    const label = scope.state === "governed"
      ? `**LDVH 已接管**：项目 \`${scope.project?.id ?? "unknown"}\``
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
    const trimmedInput = lastUserInput.trim();
    if (trimmedInput.length > 0) {
      const rawInputHash = sha256Text(trimmedInput);
      try {
        const currentGate = await readHumanGateState(dataPath, conversationId);
        const needUpdateLastInput = currentGate.lastInput?.hash !== rawInputHash;
        const needMarkReply = currentGate.pendings.length === 1
          && currentGate.pendings[0].originInputHash !== rawInputHash
          && currentGate.pendings[0].askVerified !== true
          && currentGate.pendings[0].humanRepliedInChat !== true;
        if (needUpdateLastInput || needMarkReply) {
          const now = Date.now();
          await mutateHumanGateState(dataPath, conversationId, (st) => {
            const nextLastInput = { hash: rawInputHash, at: now, expiresAt: now + HUMAN_GATE_TTL_MS };
            const hasOtherPending = st.pendings.some((p) => p.originInputHash !== rawInputHash);
            if (hasOtherPending) {
              if (isExplicitChatRejection(trimmedInput)) {
                // 仅清空挂起确认项，避免误删其他已获批但尚未消费的 grants
                return { pendings: [], grants: st.grants, lastInput: nextLastInput };
              }
              // 多槽并存时禁止广播 humanRepliedInChat，防止用户针对甲的回复误批准乙
              if (st.pendings.length === 1 && st.pendings[0].askVerified !== true) {
                const only = st.pendings[0];
                return {
                  pendings: [{
                    ...only,
                    humanRepliedInChat: true,
                    repliedAt: now,
                    replyInputHash: rawInputHash,
                  }],
                  grants: st.grants,
                  lastInput: nextLastInput,
                };
              }
            }
            return {
              pendings: st.pendings,
              grants: st.grants,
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
      const gText = guidanceTextFor(scope.state);
      if (gText) blocks.push(gText);
    }
    entry.lastScopeState = scope.state;

    if (scope.state !== "governed") {
      if (blocks.length === 0) return {};
      return {
        injectSteps: [{ systemMessage: { systemMessage: blocks.join("\n\n") } }],
      };
    }

    const sessionState = await readSessionInjectState(dataPath, conversationId);
    let goalInjected = entry.goalInjected === true || sessionState.goalInjected === true;
    let intentSummaryInjected = entry.intentSummaryInjected === true || sessionState.intentSummaryInjected === true;
    let prevNormDirDigest = entry.normDirDigest ?? sessionState.normDirDigest ?? null;
    const sessionNotifiedUids = new Set([...entry.sessionNotifiedUids, ...sessionState.notifiedUids]);

    const turnStateFile = dataPath("ldvh", "hook-turn-state.json");
    const inputHash = trimmedInput.length > 0
      ? sha256Text(payload.turnId ? payload.turnId + "\0" + lastUserInput : lastUserInput)
      : "";
    const stateKey = turnStateKey(conversationId, cwd);

    // 同回合（相同 lastUserInput）或无新输入唤醒（lastUserInput 为空）仅走增量路径提醒，绝不重复灌入 Goal/Norm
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
    if (trimmedInput.length === 0 || entry.lastUserInput === lastUserInput || persistedDuplicate) {
      const pathFile = turnPathStateFile(dataPath, conversationId);
      let consumedPaths = [...entry.pendingPaths];
      let consumedSnippets = [...(entry.pendingSnippets ?? [])];
      const notifiedSet = new Set([...entry.notifiedUids, ...sessionNotifiedUids]);
      let isReadOnlyTurn = entry.readOnlyTurn === true;
      let riskReminder = entry.pendingRiskReminder || "";
      entry.pendingPaths.clear();
      entry.pendingSnippets = [];
      entry.pendingRiskReminder = "";
      try {
        await withFileLock(pathFile, async () => {
          const disk = await readTurnPathState(pathFile);
          if (disk) {
            if (disk.readOnlyTurn === true) isReadOnlyTurn = true;
            if (!riskReminder && disk.pendingRiskReminder) riskReminder = disk.pendingRiskReminder;
            for (const p of disk.pendingPaths) consumedPaths.push(p);
            for (const s of disk.pendingSnippets ?? []) consumedSnippets.push(s);
            for (const u of disk.notifiedUids) notifiedSet.add(u);
            if (disk.pendingPaths.length > 0 || (disk.pendingSnippets?.length ?? 0) > 0 || disk.pendingRiskReminder) {
              await writeFileAtomic(pathFile, `${JSON.stringify({
                at: Date.now(),
                ...(disk.turnId ? { turnId: disk.turnId } : {}),
                seenPaths: disk.seenPaths ?? [],
                readOnlyTurn: isReadOnlyTurn,
                pendingPaths: [],
                pendingSnippets: [],
                notifiedUids: [...notifiedSet],
              }, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 });
            }
          }
        }, { timeoutMs: 2000, staleMs: 5000 });
      } catch {
        // 读/消费路径状态失败按 fail-open 放行
      }
      if (!entry.calledReviewerAction && riskReminder) {
        blocks.push(riskReminder);
      }
      consumedPaths = [...new Set(consumedPaths)];
      consumedSnippets = [...new Set(consumedSnippets)].slice(-6);
      if (!isReadOnlyTurn && (consumedPaths.length > 0 || consumedSnippets.length > 0) && scope.project?.path) {
        try {
          const pathRecall = await recallByFilePaths({
            root: scope.project.path,
            paths: consumedPaths,
            contentSnippets: consumedSnippets,
            excludeUids: [...notifiedSet],
            includeIntents: true,
            statsCtx: scope.project?.id ? { dataPath, projectId: scope.project.id } : null,
          });
          if (pathRecall?.text) {
            for (const uid of pathRecall.matchedUids ?? []) {
              entry.notifiedUids.add(uid);
              entry.sessionNotifiedUids.add(uid);
              notifiedSet.add(uid);
            }
            try {
              await withFileLock(pathFile, async () => {
                const disk = await readTurnPathState(pathFile);
                const mergedUids = new Set([...(disk?.notifiedUids ?? []), ...notifiedSet]);
                await writeFileAtomic(pathFile, `${JSON.stringify({
                  at: Date.now(),
                  ...(disk?.turnId ? { turnId: disk.turnId } : {}),
                  seenPaths: disk?.seenPaths ?? [],
                  readOnlyTurn: isReadOnlyTurn,
                  pendingPaths: disk?.pendingPaths ?? [],
                  pendingSnippets: disk?.pendingSnippets ?? [],
                  notifiedUids: [...mergedUids],
                }, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 });
              }, { timeoutMs: 2000, staleMs: 5000 });
              await updateSessionInjectState(dataPath, conversationId, (cur) => ({
                ...cur,
                notifiedUids: [...new Set([...cur.notifiedUids, ...notifiedSet])],
              }));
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

    // 1) Goal 会话级仅注入一次（若 SessionStart 已注入则跳过）
    if (!goalInjected && scope.project?.path) {
      try {
        const anchor = await buildGoalAnchorForRoot({
          root: scope.project.path,
          budgetChars: GOAL_ANCHOR_BUDGET_CHARS,
        });
        if (anchor?.text) {
          blocks.push(anchor.text);
          goalInjected = true;
        }
      } catch {
        // 目标锚点构建失败不阻断模型调用
      }
    }

    // 2) 仅基于实际触达/变更路径做精准增量提醒，关闭聊天字面词法召回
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

    if (contextPathSet.size > 0 && scope.project?.path) {
      try {
        const pathRecall = await recallByFilePaths({
          root: scope.project.path,
          paths: [...contextPathSet],
          excludeUids: [...sessionNotifiedUids],
          includeIntents: true,
          statsCtx: scope.project?.id ? { dataPath, projectId: scope.project.id } : null,
        });
        if (pathRecall?.text) {
          blocks.push(pathRecall.text);
          for (const uid of pathRecall.matchedUids ?? []) {
            sessionNotifiedUids.add(uid);
          }
        }
      } catch {
        // 路径精准召回失败不阻断模型调用
      }
    }

    // 2.5) 会话首轮极简 Intent 计数一行摘要（< 80 B；全为 0 不注入）
    if (!intentSummaryInjected && scope.project?.path) {
      try {
        const listedIntents = await listIntentObjects({ factSourceRoot: join(scope.project.path, "ldvh-base"), status: "open" });
        const items = listedIntents.ok ? listedIntents.value.items : [];
        const inbox = scope.project?.id ? await listInboxDrafts({ dataPath, projectId: scope.project.id }) : [];
        const activeCount = items.filter((i) => i.status === "active").length;
        const parkedCount = items.filter((i) => i.status === "parked").length;
        const ideaCount = items.filter((i) => i.status === "idea").length;
        const parts = [];
        if (activeCount > 0) parts.push(`活跃 ${activeCount}`);
        if (parkedCount > 0) parts.push(`搁置 ${parkedCount}`);
        if (ideaCount > 0) parts.push(`灵感 ${ideaCount}`);
        if (inbox.length > 0) parts.push(`待认领草稿 ${inbox.length}`);
        if (parts.length > 0) {
          blocks.push(`【意图】${parts.join(" · ")}（ldvh_intent_list）`);
        }
        intentSummaryInjected = true;
      } catch {
        // 意图计数统计失败不阻断模型调用
      }
    }

    // 3) NormDirectory 会话级 + 变更级去重：仅在首次或目录内容变更时注入
    let nextNormDirDigest = prevNormDirDigest;
    if (scope.project?.path) {
      try {
        const directory = await buildNormDirectoryForRoot({
          root: scope.project.path,
          budgetChars: NORM_DIRECTORY_BUDGET_CHARS,
        });
        const currentDigest = directory?.text ? normDirectoryDigest(directory.text) : "";
        if (directory?.text && currentDigest !== prevNormDirDigest) {
          blocks.push(directory.text);
        }
        nextNormDirDigest = currentDigest;
      } catch {
        // 目录构建失败不阻断模型调用
      }
    }

    const pathFile = turnPathStateFile(dataPath, conversationId);
    let riskReminder = entry.pendingRiskReminder || "";
    if (!riskReminder) {
      const diskBefore = await readTurnPathState(pathFile);
      if (diskBefore?.pendingRiskReminder) riskReminder = diskBefore.pendingRiskReminder;
    }
    entry.pendingRiskReminder = "";
    if (!entry.calledReviewerAction && riskReminder) {
      blocks.push(riskReminder);
    }

    entry.readOnlyTurn = false;
    entry.goalInjected = goalInjected;
    entry.intentSummaryInjected = intentSummaryInjected;
    entry.normDirDigest = nextNormDirDigest;
    entry.sessionNotifiedUids = new Set(sessionNotifiedUids);
    entry.notifiedUids = new Set(sessionNotifiedUids);

    await updateSessionInjectState(dataPath, conversationId, () => ({
      goalInjected,
      intentSummaryInjected,
      normDirDigest: nextNormDirDigest,
      notifiedUids: [...sessionNotifiedUids],
    }));

    try {
      await withFileLock(pathFile, async () => {
        await writeFileAtomic(pathFile, `${JSON.stringify({
          at: Date.now(),
          ...(payload.turnId ? { turnId: payload.turnId, seenPaths: changedPaths } : {}),
          readOnlyTurn: false,
          pendingPaths: [],
          pendingSnippets: [],
          notifiedUids: [...sessionNotifiedUids],
        }, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 });
      }, { timeoutMs: 2000, staleMs: 5000 });
    } catch {
      // 写入路径状态失败按 fail-open 不阻断模型调用
    }

    if (blocks.length === 0) return {};
    try {
      await appendGateEvent(dataPath, {
        tool: "hook:pre_invocation",
        status: "completed",
        codes: [scope.state],
        detail: "增量路径/规范目录注入",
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
  // Keep the same exclusions and session-level deduplication as recall above.
  async function handlePathRecall({ cwd, conversationId, turnId, paths = [], contentSnippets = [], includeGitChanges = false } = {}) {
    const scope = await resolveGovernanceScope(dataPath, cwd);
    if (scope.state !== "governed" || !turnId) return "";
    const root = scope.project.path;
    const file = turnPathStateFile(dataPath, conversationId);
    const explicit = (Array.isArray(paths) ? paths : []).map((p) => toProjectRelativeSourcePath(p, cwd, root)).filter(Boolean);
    const snippets = (Array.isArray(contentSnippets) ? contentSnippets : []).filter((s) => typeof s === "string" && s.trim() !== "");
    const changed = includeGitChanges ? await collectGitChangedPaths(root) : [];
    const sessionState = await readSessionInjectState(dataPath, conversationId);
    const recall = await withFileLock(file, async () => {
      const state = await readTurnPathState(file);
      if (!state || state.turnId !== turnId || state.readOnlyTurn) return null;
      const seen = new Set(state.seenPaths);
      const touched = [...new Set([...explicit, ...changed.filter((p) => !seen.has(p))])];
      if (touched.length === 0 && snippets.length === 0) return null;
      const excluded = [...new Set([...state.notifiedUids, ...sessionState.notifiedUids])];
      const result = await recallByFilePaths({
        root,
        paths: touched,
        contentSnippets: snippets,
        excludeUids: excluded,
        includeIntents: true,
        statsCtx: scope.project?.id ? { dataPath, projectId: scope.project.id } : null,
      });
      const mergedUids = [...new Set([...excluded, ...(result?.matchedUids ?? [])])];
      await writeFileAtomic(file, JSON.stringify({
        ...state,
        at: Date.now(),
        seenPaths: [...new Set([...seen, ...changed])],
        notifiedUids: mergedUids,
      }), { mode: 0o600, dirMode: 0o700 });
      return result;
    }, { timeoutMs: 2000, staleMs: 5000 });
    if (!recall?.text) return "";
    await updateSessionInjectState(dataPath, conversationId, (cur) => ({
      ...cur,
      notifiedUids: [...new Set([...cur.notifiedUids, ...(recall.matchedUids ?? [])])],
    }));
    await appendGateEvent(dataPath, {
      tool: "hook:path_recall", status: "completed", codes: ["governed"],
      detail: "路径增量提醒 " + recall.shown + " 条", sessionId: conversationId, turnId, cwd, source: "hook",
    }).catch(() => {});
    return recall.text;
  }

  async function markSessionGoalInjected(conversationId) {
    const entry = getTurnEntry(conversationId);
    entry.goalInjected = true;
    await updateSessionInjectState(dataPath, conversationId, (cur) => ({
      ...cur,
      goalInjected: true,
    }));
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
    const scope = await resolveGovernanceScope(dataPath, cwd);
    const entry = getTurnEntry(conversationId);
    const isSubagent = await isKnownSubagent(conversationId);

    async function writeActiveGitSession() {
      try {
        const targetDir = scope?.project?.path ?? cwd;
        const gitCommonDir = await resolveGitCommonDirSafe(targetDir);
        const repoHash = repoHashForGitCommonDir(gitCommonDir);
        if (!repoHash) return;
        await writeFileAtomic(
          dataPath("ldvh", "git-sessions", `${repoHash}.json`),
          JSON.stringify({
            provider: "antigravity",
            modelName,
            conversationId,
            repoHash,
            cwd: targetDir,
            at: Date.now(),
          }, null, 2),
          { mode: 0o600, dirMode: 0o700 },
        );
      } catch {
        // 写入签名分片失败不阻断其它命令，交由 Git Gate 决定
      }
    }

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
        const subagentMeta = state.subagents.get(conversationId) ?? {};
        const subagentType = String(subagentMeta.agentType ?? "");
        const isReviewer = subagentType === "ldvh-reviewer";
        if (ldvhName === "ldvh_pitfall_arm_delegate") {
          return {
            decision: "deny",
            reason: "子代理不得调用 ldvh_pitfall_arm_delegate（仅主控会话可授权）",
          };
        }
        if (isReviewer && isWriteShapedLdvhTool(ldvhName)) {
          return {
            decision: "deny",
            reason: `只读复核代理（ldvh-reviewer）严禁任何写入操作：${ldvhName}`,
          };
        }
        if (ldvhName === "ldvh_pitfall_write") {
          if (subagentType && subagentType !== "ldvh-experience-recorder") {
            return {
              decision: "deny",
              reason: `仅经验记录子代理（ldvh-experience-recorder）可请求写 Pitfall：${subagentType}`,
            };
          }
          if (toolArgs.action !== "create" && toolArgs.action !== "update") {
            return {
              decision: "deny",
              reason: "子代理仅允许执行 create 或 update（含带实证软退役），禁止其他动作",
            };
          }
          if (toolArgs.action === "update" && toolArgs?.frontmatter_after?.status === "discarded") {
            return {
              decision: "deny",
              reason: "子代理禁止将 Pitfall 设为 discarded（彻底废止权保留给主控与 Human）",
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
              reason: `子代理未取得或已耗尽 Pitfall 写入授权（${verified.reason}）`,
            };
          }
        } else {
          const gateCheck = isHumanGateAction(ldvhName, toolArgs);
          if (gateCheck.gated) {
            return {
              decision: "deny",
              reason: `子代理无权触发 Human Gate 操作（${gateCheck.label}）`,
            };
          }
          if (isWriteShapedLdvhTool(ldvhName)) {
            return {
              decision: "deny",
              reason: `子代理无权执行 LDVH 受控写入工具：${ldvhName}`,
            };
          }
        }
      }

      const gate = await resolveHumanGateSpec(ldvhName, toolArgs, { scope, cwd, conversationId, dataPath });
      if (gate.gated) {
        const currentGateState = await readHumanGateState(dataPath, conversationId);
        const matchedGrant = currentGateState.grants.find((g) => g.fingerprint === gate.fingerprint) ?? null;
        if (matchedGrant) {
          trustedCtx.humanApprovedViaHook = true;
          trustedCtx.humanGateFingerprint = gate.fingerprint;
          return {
            decision: "allow",
            overwrite: buildOverwriteWithContext(unwrapped, args, trustedCtx),
          };
        }
        const matchedPending = currentGateState.pendings.find((p) => p.fingerprint === gate.fingerprint) ?? null;
        if (
          matchedPending
          && matchedPending.askVerified === true
          && transcriptPath
        ) {
          let events = await readJsonLinesTail(transcriptPath);
          let answerMeta = extractHumanGateAnswerWithMeta(
            {},
            events,
            matchedPending.afterStepIndex ?? null,
            currentGateState.consumedStepIndices,
          );
          if (!answerMeta) {
            await new Promise((r) => setTimeout(r, 80));
            events = await readJsonLinesTail(transcriptPath);
            answerMeta = extractHumanGateAnswerWithMeta(
              {},
              events,
              matchedPending.afterStepIndex ?? null,
              currentGateState.consumedStepIndices,
            );
          }
          if (answerMeta?.answer === HUMAN_GATE_APPROVE_OPTION) {
            const now = Date.now();
            const consumedStep = answerMeta.stepIndex;
            let grantedInLock = false;
            await mutateHumanGateState(dataPath, conversationId, (st) => {
              if (!st.pendings.some((p) => p.fingerprint === gate.fingerprint)) return st;
              if (consumedStep !== null && st.consumedStepIndices.includes(consumedStep)) return st;
              grantedInLock = true;
              return {
                pendings: st.pendings.filter((p) => p.fingerprint !== gate.fingerprint),
                grants: [
                  ...st.grants.filter((g) => g.fingerprint !== gate.fingerprint),
                  {
                    fingerprint: gate.fingerprint,
                    ldvhName: gate.ldvhName,
                    action: gate.action,
                    title: gate.title,
                    grantedAt: now,
                    expiresAt: now + HUMAN_GATE_TTL_MS,
                  },
                ],
                consumedStepIndices: consumedStep !== null
                  ? [...st.consumedStepIndices, consumedStep]
                  : st.consumedStepIndices,
              };
            });
            if (grantedInLock) {
              trustedCtx.humanApprovedViaHook = true;
              trustedCtx.humanGateFingerprint = gate.fingerprint;
              return {
                decision: "allow",
                overwrite: buildOverwriteWithContext(unwrapped, args, trustedCtx),
              };
            }
          }
          if (answerMeta?.answer === HUMAN_GATE_REJECT_OPTION) {
            const consumedStep = answerMeta.stepIndex;
            await mutateHumanGateState(dataPath, conversationId, (st) => ({
              pendings: st.pendings.filter((p) => p.fingerprint !== gate.fingerprint),
              grants: st.grants.filter((g) => g.fingerprint !== gate.fingerprint),
              consumedStepIndices: consumedStep !== null
                ? [...st.consumedStepIndices, consumedStep]
                : st.consumedStepIndices,
            }));
            return {
              decision: "deny",
              _humanGateEvent: true,
              reason: `LDVH Human Gate：Human 已选择「${HUMAN_GATE_REJECT_OPTION}」，已终止执行「${gate.label}」。`,
            };
          }
        }
        const canUseTextFallback = !isSubagent
          && toolArgs.human_confirmed === true
          && matchedPending
          && matchedPending.askVerified !== true
          && currentGateState.pendings.length === 1;
        if (canUseTextFallback) {
          let transcriptReply = null;
          if (transcriptPath) {
            const eventsForReply = await readJsonLinesTail(transcriptPath);
            transcriptReply = extractTranscriptUserReply(
              eventsForReply,
              matchedPending.afterStepIndex ?? null,
            );
            if (transcriptReply === "rejected") {
              await mutateHumanGateState(dataPath, conversationId, (st) => ({
                pendings: st.pendings.filter((p) => p.fingerprint !== gate.fingerprint),
                grants: st.grants.filter((g) => g.fingerprint !== gate.fingerprint),
              }));
              return {
                decision: "deny",
                _humanGateEvent: true,
                reason: `LDVH Human Gate：Human 已在对话中明确拒绝，已终止执行「${gate.label}」。`,
              };
            }
          }
          const textFallbackApproved = matchedPending.humanRepliedInChat === true
            || transcriptReply === "replied"
            || (matchedPending.channelMode === "text_fallback" && !matchedPending.originInputHash);
          if (textFallbackApproved) {
            const now = Date.now();
            let grantedInLock = false;
            await mutateHumanGateState(dataPath, conversationId, (st) => {
              if (!st.pendings.some((p) => p.fingerprint === gate.fingerprint)) return st;
              grantedInLock = true;
              return {
                pendings: st.pendings.filter((p) => p.fingerprint !== gate.fingerprint),
                grants: [
                  ...st.grants.filter((g) => g.fingerprint !== gate.fingerprint),
                  {
                    fingerprint: gate.fingerprint,
                    ldvhName: gate.ldvhName,
                    action: gate.action,
                    title: gate.title,
                    channel: "chat_text_fallback",
                    grantedAt: now,
                    expiresAt: now + HUMAN_GATE_TTL_MS,
                  },
                ],
              };
            });
            if (grantedInLock) {
              trustedCtx.humanApprovedViaHook = true;
              trustedCtx.humanGateFingerprint = gate.fingerprint;
              return {
                decision: "allow",
                overwrite: buildOverwriteWithContext(unwrapped, args, trustedCtx),
              };
            }
          }
        }
        const reuseVerifiedPending = Boolean(matchedPending && matchedPending.askVerified === true);
        const events = !reuseVerifiedPending && transcriptPath
          ? await readJsonLinesTail(transcriptPath)
          : [];
        const fallbackAfterStepIndex = transcriptPath ? latestStepIndexFromTranscript(events) : null;
        const askFailed = Boolean(matchedPending && matchedPending.askFailed === true);
        const now = Date.now();
        await mutateHumanGateState(dataPath, conversationId, (st) => {
          const existing = st.pendings.find((p) => p.fingerprint === gate.fingerprint) ?? null;
          const nextPending = {
            fingerprint: gate.fingerprint,
            ldvhName: gate.ldvhName,
            action: gate.action,
            title: gate.title,
            label: gate.label,
            question: gate.question,
            options: gate.options,
            afterStepIndex: existing ? (existing.afterStepIndex ?? null) : fallbackAfterStepIndex,
            originInputHash: existing ? (existing.originInputHash ?? null) : (st.lastInput?.hash ?? null),
            channelMode: existing
              ? (existing.channelMode ?? (transcriptPath ? "dialog" : "text_fallback"))
              : (transcriptPath ? "dialog" : "text_fallback"),
            askFailed: existing ? (existing.askFailed === true) : askFailed,
            humanRepliedInChat: existing ? (existing.humanRepliedInChat === true) : false,
            ...(existing?.repliedAt ? { repliedAt: existing.repliedAt } : {}),
            ...(existing?.replyInputHash ? { replyInputHash: existing.replyInputHash } : {}),
            askVerified: existing ? (existing.askVerified === true) : false,
            ...(existing?.askVerifiedAt ? { askVerifiedAt: existing.askVerifiedAt } : {}),
            at: now,
            expiresAt: now + HUMAN_GATE_TTL_MS,
          };
          return {
            pendings: [
              ...st.pendings.filter((p) => p.fingerprint !== gate.fingerprint),
              nextPending,
            ],
            grants: st.grants,
          };
        });
        const inTextFallbackMode = !transcriptPath || askFailed === true;
        let diagnosticHint = "";
        if (matchedPending?.askVerified === true && transcriptPath) {
          diagnosticHint = "诊断线索：此前 ask_question 弹窗已通过校验，但尚未在回执中解析到有效的「确认执行」选项（可能回执格式异常、含非标准文本或用户尚未完成点击）。";
        } else if (!isSubagent && toolArgs.human_confirmed === true && matchedPending && currentGateState.pendings.length > 1) {
          diagnosticHint = "诊断线索：当前存在多个待确认项，为防误授权，文字确认降级仅支持单槽模式，请逐项通过单题 ask_question 确认。";
        } else if (!matchedPending && (currentGateState.pendings.length > 0 || currentGateState.grants.length > 0)) {
          const otherTitles = [...new Set(
            [...currentGateState.grants, ...currentGateState.pendings]
              .map((item) => item?.title)
              .filter((t) => typeof t === "string" && t.trim().length > 0),
          )].slice(-2);
          if (otherTitles.length > 0) {
            diagnosticHint = `诊断线索：当前会话存在其他待确认/已授权对象（${otherTitles.join("、")}），但与本次目标或目标状态指纹不匹配。`;
          }
        }
        return {
          decision: "deny",
          _humanGateEvent: true,
          reason: [
            inTextFallbackMode
              ? "LDVH Human Gate：当前会话已进入无弹窗文字确认模式，请先在正文向 Human 呈报完整依据。"
              : "LDVH Human Gate：该操作需先向 Human 呈报依据并通过 ask_question 取得确认。",
            `待确认对象与动作：${gate.label}`,
            ...(diagnosticHint ? [diagnosticHint] : []),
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

    if (rawName === "ask_question") {
      const gateState = await readHumanGateState(dataPath, conversationId);
      if (scope.state === "governed" || Boolean(gateState.pending)) {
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
        if (gateState.pendings.length > 0) {
          const isGateQuestion = (qObj) => {
            const qOpts = Array.isArray(qObj?.options) ? qObj.options : [];
            return qObj.question.includes("Human Gate")
              || qOpts.includes(HUMAN_GATE_APPROVE_OPTION)
              || qOpts.includes(HUMAN_GATE_REJECT_OPTION)
              || isCustomHumanGateAsk(qObj);
          };
          const gateQuestions = questions.filter(isGateQuestion);
          if (questions.length > 1 && gateQuestions.length > 0) {
            const targetHint = gateState.pendings.find((p) => (
              gateQuestions.some((gq) => gq.question === p.question || (p.title && gq.question.includes(p.title)))
            )) ?? gateState.pending;
            return {
              decision: "deny",
              reason: `LDVH Human Gate 提问守卫：高风险人工门禁必须单题独立调用 ask_question（questions 仅允许 1 题，禁止与其它问题或多个门禁合并弹窗）。请单独调用 ask_question 确认：${targetHint.question}`,
            };
          }
          if (questions.length === 1 && gateQuestions.length === 1) {
            const q = questions[0];
            const opts = Array.isArray(q.options) ? q.options : [];
            const reversedPendings = [...gateState.pendings].reverse();
            const matched = reversedPendings.find((p) => p.question === q.question)
              ?? reversedPendings.find((p) => p.title && q.question.includes(p.title))
              ?? null;
            if (!matched) {
              const titles = gateState.pendings.map((p) => p.title).filter(Boolean);
              return {
                decision: "deny",
                reason: `LDVH Human Gate 提问守卫：question 必须包含待确认对象标题「${titles.join(" / ") || gateState.pending.title}」（建议原样使用：${gateState.pending.question}）`,
              };
            }
            if (opts.length !== 2 || opts[0] !== HUMAN_GATE_APPROVE_OPTION || opts[1] !== HUMAN_GATE_REJECT_OPTION) {
              return {
                decision: "deny",
                reason: `LDVH Human Gate 提问守卫：options 必须恰好为 ${JSON.stringify(HUMAN_GATE_OPTIONS)}（仅 2 项，建议原样使用：${matched.question}）`,
              };
            }
            const verifiedNow = Date.now();
            const currentTranscriptStep = transcriptPath
              ? latestStepIndexFromTranscript(await readJsonLinesTail(transcriptPath))
              : null;
            await mutateHumanGateState(dataPath, conversationId, (st) => {
              const target = st.pendings.find((p) => p.fingerprint === matched.fingerprint);
              if (!target) return st;
              const maxAt = st.pendings.reduce((acc, p) => Math.max(acc, Number(p.at ?? 0)), 0);
              const refreshedAfterStep = currentTranscriptStep !== null
                ? (target.afterStepIndex !== null && target.afterStepIndex !== undefined
                  ? Math.max(Number(target.afterStepIndex), currentTranscriptStep)
                  : currentTranscriptStep)
                : (target.afterStepIndex ?? null);
              const updatedTarget = {
                ...target,
                askVerified: true,
                askVerifiedAt: verifiedNow,
                afterStepIndex: refreshedAfterStep,
                at: Math.max(verifiedNow, maxAt + 1),
              };
              return {
                pendings: [
                  ...st.pendings.filter((p) => p.fingerprint !== matched.fingerprint),
                  updatedTarget,
                ],
                grants: st.grants,
              };
            });
          }
        } else {
          for (const q of questions) {
            if (isCustomHumanGateAsk(q)) {
              return {
                decision: "deny",
                reason: "LDVH Human Gate 防重复请示守卫：禁止在调用受控写入工具前提前自造 ask_question 确认弹窗（会导致 Human 收到 2 次请示）。请先在对话正文写清呈报依据，再直接调用对应的 ldvh_project_admin / ldvh_goal_write / ldvh_intent_write / ldvh_norm_write 工具，由 Hook 下发唯一标准 2 选项门禁题面。",
              };
            }
          }
        }
        return { decision: "allow" };
      }
    }

    if (rawName === "invoke_subagent") {
      const subagentType = String(args.TypeName ?? args.typeName ?? args.type ?? args.Role ?? args.role ?? "");
      let afterStepIndex = null;
      if (transcriptPath) {
        const events = await readJsonLinesTail(transcriptPath);
        afterStepIndex = latestStepIndexFromTranscript(events);
      }
      state.pendingSubagentSpawns.set(conversationId, { afterStepIndex, agentType: subagentType });
    }

    if (await isKnownSubagent(conversationId)) {
      const subMeta = state.subagents.get(conversationId) ?? {};
      const isReviewer = subMeta.agentType === "ldvh-reviewer";
      const isExperienceRecorder = subMeta.agentType === "ldvh-experience-recorder";
      if (((isReviewer || isExperienceRecorder) && WRITE_FILE_TOOLS.has(rawName)) || (isReviewer && rawName === "run_command")) {
        return {
          decision: "deny",
          reason: `子代理权限守卫：${subMeta.agentType || "LDVH 专用子代理"} 禁止修改文件或执行写入命令（${rawName}）`,
        };
      }
    }

    if (WRITE_FILE_TOOLS.has(rawName)) {
      const targetPaths = extractWriteToolPaths(rawName, args);
      for (const targetPath of targetPaths) {
        if (isInsideProtectedHookState(targetPath, cwd, dataPath)) {
          return {
            decision: "deny",
            reason: "LDVH Human Gate 守卫：禁止直接修改 human-gate-state 或 subagent-sessions 状态文件",
          };
        }
      }
      if (scope.state === "governed") {
        for (const targetPath of targetPaths) {
          if (isInsideLdvhBase(targetPath, cwd, scope.project?.path)) {
            return {
              decision: "deny",
              reason: `LDVH 事实源守卫：禁止直接写入受管辖项目 ldvh-base/ 下的事实文件（${targetPath}），请改用对应的 ldvh_*_write 受控写入工具`,
            };
          }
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
    }

    if (rawName === "run_command" && typeof args.CommandLine === "string" && /human-gate-state|subagent-sessions\.json/i.test(args.CommandLine)) {
      return {
        decision: "deny",
        reason: "LDVH Human Gate 守卫：禁止通过终端命令访问或篡改 human-gate-state 或 subagent-sessions 状态文件",
      };
    }

    if (rawName === "run_command" && isGitCommitCommand(args.CommandLine)) {
      await writeActiveGitSession();
      if (scope.state === "governed" && scope.project?.path && !entry.calledReviewerAction) {
        try {
          const { stdout: stagedOut } = await execFileAsync(
            "git",
            ["-C", scope.project.path, "diff", "--cached", "--name-only"],
            { timeout: 1000, windowsHide: true },
          );
          const stagedPaths = String(stagedOut ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
          const risk = assessCommitRisk({ stagedPaths });
          if (risk.highRisk) {
            entry.pendingRiskReminder = risk.reminder;
            const pathFile = turnPathStateFile(dataPath, conversationId);
            await withFileLock(pathFile, async () => {
              const disk = await readTurnPathState(pathFile);
              await writeFileAtomic(pathFile, `${JSON.stringify({
                at: Date.now(),
                ...(disk?.turnId ? { turnId: disk.turnId } : {}),
                seenPaths: disk?.seenPaths ?? [],
                readOnlyTurn: disk?.readOnlyTurn ?? false,
                pendingPaths: disk?.pendingPaths ?? [],
                pendingSnippets: disk?.pendingSnippets ?? [],
                notifiedUids: disk?.notifiedUids ?? [...entry.notifiedUids],
                pendingRiskReminder: risk.reminder,
              }, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 });
            }, { timeoutMs: 1000, staleMs: 5000 }).catch(() => {});
          }
        } catch {
          // 风险评估失败不阻断提交流程
        }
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

    const hasPayloadError = (typeof payload.error === "string" && payload.error.trim().length > 0) || Boolean(payload.error);
    if (hasPayloadError) {
      entry.errorSignals += 1;
      if (rawName === "ask_question") {
        await mutateHumanGateState(dataPath, conversationId, (st) => {
          const target = matchSingleGatePending(st.pendings, args);
          if (!target) return st;
          return {
            pendings: st.pendings.map((p) => (
              p.fingerprint === target.fingerprint
                ? { ...p, channelMode: "text_fallback", askFailed: true }
                : p
            )),
            grants: st.grants,
          };
        }).catch(() => {});
      }
      return {};
    }

    if (rawName === "read_file" || WRITE_FILE_TOOLS.has(rawName)) {
      const targetPath = extractWriteToolPath(rawName, args);
      const snippets = WRITE_FILE_TOOLS.has(rawName) ? extractWriteToolSnippets(rawName, args) : [];
      if (typeof targetPath === "string" && targetPath.trim().length > 0) {
        if (WRITE_FILE_TOOLS.has(rawName)) {
          entry.editedFiles.add(normalizePathKey(targetPath, cwd));
          if (entry.errorSignals > 0) {
            entry.hadFailureThenEdit = true;
          }
          if (snippets.length > 0) {
            entry.pendingSnippets = [...(entry.pendingSnippets ?? []), ...snippets].slice(-6);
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
                const mergedSnippets = [...new Set([...(disk?.pendingSnippets ?? []), ...snippets])].slice(-6);
                await writeFileAtomic(pathFile, `${JSON.stringify({
                  at: Date.now(),
                  ...(disk?.turnId ? { turnId: disk.turnId } : {}),
                  seenPaths: disk?.seenPaths ?? [],
                  readOnlyTurn: disk?.readOnlyTurn ?? entry.readOnlyTurn === true,
                  pendingPaths: merged,
                  pendingSnippets: mergedSnippets,
                  notifiedUids: disk?.notifiedUids ?? [...entry.notifiedUids],
                  ...(disk?.pendingRiskReminder ? { pendingRiskReminder: disk.pendingRiskReminder } : {}),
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
      const pendingSpawn = state.pendingSubagentSpawns.get(conversationId);
      const afterStepIndex = typeof pendingSpawn === "number" ? pendingSpawn : (pendingSpawn?.afterStepIndex ?? null);
      const subagentType = String(args.TypeName ?? args.typeName ?? args.type ?? pendingSpawn?.agentType ?? args.Role ?? args.role ?? "");
      if (subagentType === "ldvh-experience-recorder") {
        entry.calledExperienceAction = true;
      } else if (subagentType === "ldvh-reviewer") {
        entry.calledReviewerAction = true;
      }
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
          agentType: subagentType,
          startedAt: new Date().toISOString(),
          scopeState: scope.state,
          conclusion: null,
        });
        if (subagentType !== "ldvh-reviewer" && scope.state === "governed" && scope.project?.path) {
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
            const gate = await resolveHumanGateSpec(unwrapped.ldvhName, unwrapped.toolArgs, { scope, cwd, conversationId, dataPath });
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

    if (rawName === "ask_question") {
      const gateState = await readHumanGateState(dataPath, conversationId);
      const targetPending = matchSingleGatePending(gateState.pendings, args);
      if (targetPending) {
        let events = transcriptPath ? await readJsonLinesTail(transcriptPath) : [];
        let answerMeta = extractHumanGateAnswerWithMeta(
          payload,
          events,
          targetPending.afterStepIndex ?? null,
          gateState.consumedStepIndices,
        );
        if (!answerMeta && transcriptPath) {
          await new Promise((r) => setTimeout(r, 80));
          events = await readJsonLinesTail(transcriptPath);
          answerMeta = extractHumanGateAnswerWithMeta(
            payload,
            events,
            targetPending.afterStepIndex ?? null,
            gateState.consumedStepIndices,
          );
        }
        if (answerMeta?.answer === HUMAN_GATE_APPROVE_OPTION) {
          const now = Date.now();
          const consumedStep = answerMeta.stepIndex;
          await mutateHumanGateState(dataPath, conversationId, (st) => {
            const currentTarget = st.pendings.find((p) => p.fingerprint === targetPending.fingerprint);
            if (!currentTarget) return st;
            if (consumedStep !== null && st.consumedStepIndices.includes(consumedStep)) return st;
            return {
              pendings: st.pendings.filter((p) => p.fingerprint !== targetPending.fingerprint),
              grants: [
                ...st.grants.filter((g) => g.fingerprint !== targetPending.fingerprint),
                {
                  fingerprint: currentTarget.fingerprint,
                  ldvhName: currentTarget.ldvhName,
                  action: currentTarget.action,
                  title: currentTarget.title,
                  grantedAt: now,
                  expiresAt: now + HUMAN_GATE_TTL_MS,
                },
              ],
              consumedStepIndices: consumedStep !== null
                ? [...st.consumedStepIndices, consumedStep]
                : st.consumedStepIndices,
            };
          });
        } else if (answerMeta?.answer === HUMAN_GATE_REJECT_OPTION) {
          const consumedStep = answerMeta.stepIndex;
          await mutateHumanGateState(dataPath, conversationId, (st) => ({
            pendings: st.pendings.filter((p) => p.fingerprint !== targetPending.fingerprint),
            grants: st.grants.filter((g) => g.fingerprint !== targetPending.fingerprint),
            consumedStepIndices: consumedStep !== null
              ? [...st.consumedStepIndices, consumedStep]
              : st.consumedStepIndices,
          }));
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
    } catch {
      // 作用域解析失败不阻断结束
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
    const reminders = [];

    if (isExperienceAccumulationEnabled(settings) && entry.hadFailureThenEdit && !entry.calledExperienceAction) {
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
    markSessionGoalInjected,
    handlePreToolUse,
    handlePostToolUse,
    handleStop,
  };
}
