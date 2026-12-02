import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { promisify } from "node:util";
import { cleanGitEnvironment } from "./commit-validation.js";
import { resolveGovernanceScope } from "./governance-scope.js";
import { resolveGitCommonDir } from "./governed-projects.js";

const execFileAsync = promisify(execFile);
const OPERATION_KEY = "review-receipt";
const VERSION = 1;
const ID_PATTERN = /^[0-9a-f]{64}$/;
const OID_PATTERN = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const RAW_HEADER_PATTERN = /^:([0-7]{6}) ([0-7]{6}) ([0-9a-f]+) ([0-9a-f]+) ([A-Z])$/;
const ACTIONS = ["snapshot", "record", "check"];
const VERDICTS = ["confirmed", "contradicted", "uncertain"];

export const REVIEW_RECEIPT_OPERATION = Object.freeze({
  toolName: "ldvh_review_receipt",
  summary: "读取当前受管 Git 工作树的暂存内容。snapshot 可用 claims 生成独立复核交接。record 用代理回传的内容身份、逐条证据和结论生成可传递回执。check 判断回执是否仍对应当前暂存内容。发起者负责确认复核人和证据来源。",
  effect: "read",
});

function stringProperty(description) {
  return { type: "string", description };
}

const claimSchema = { type: "array", items: stringProperty("一条需要独立核对的声明，数组位置从 1 编为 claim_id。") };
const handoffSchema = {
  type: "object",
  description: "从 snapshot 或收口复核模板取得的原始 handoff。",
  properties: {
    version: { type: "integer", enum: [VERSION] },
    project_id: stringProperty("受管项目 ID。"),
    worktree: stringProperty("实际暂存所在的 Git 工作树根路径。"),
    baseline_tree: { oneOf: [{ type: "string" }, { type: "null" }], description: "基线树对象 ID，首个提交为 null。" },
    content_identity: stringProperty("只包含 Git 暂存内容和基线树的快照身份。"),
    claims: claimSchema,
    handoff_identity: stringProperty("snapshot 返回的交接身份。"),
  },
  required: ["version", "project_id", "worktree", "baseline_tree", "content_identity", "claims", "handoff_identity"],
  additionalProperties: false,
};
const checksSchema = {
  type: "array",
  items: {
    type: "object",
    properties: {
      claim_id: { type: "integer", description: "对应交接 claims 的 1 起始序号。" },
      verdict: { type: "string", enum: VERDICTS },
      evidence: stringProperty("可复查的证据，写明文件与行、Git 对象、命令输出或具体核对缺口。"),
      conclusion: stringProperty("这条证据对该声明的含义。"),
    },
    required: ["claim_id", "verdict", "evidence", "conclusion"],
    additionalProperties: false,
  },
};
export const reviewReceiptSchema = {
  type: "object",
  description: "ldvh_review_receipt record 返回的原始 receipt。",
  properties: {
    handoff: handoffSchema,
    checks: checksSchema,
    conclusion: stringProperty("复核总体结论。"),
    receipt_identity: stringProperty("record 返回的回执身份。"),
  },
  required: ["handoff", "checks", "conclusion", "receipt_identity"],
  additionalProperties: false,
};

export const reviewReceiptParameterSchema = {
  type: "object",
  properties: {
    action: { type: "string", enum: ACTIONS },
    claims: claimSchema,
    handoff: handoffSchema,
    reviewed_content_identity: stringProperty("代理重新读到并实际核对的暂存内容身份，record 必填。"),
    checks: checksSchema,
    conclusion: stringProperty("代理给出的总体结论，record 必填。"),
    receipt: reviewReceiptSchema,
  },
  required: ["action"],
  additionalProperties: false,
};

async function git(cwd, args, encoding = "utf8") {
  const { stdout } = await execFileAsync("git", ["--no-optional-locks", "-C", cwd, ...args], {
    env: cleanGitEnvironment({ GIT_NO_REPLACE_OBJECTS: "1" }), encoding, timeout: 10000, maxBuffer: 64 * 1024 * 1024,
  });
  return stdout;
}

export async function resolveReviewWorktree(project, cwd) {
  const root = (await git(cwd, ["rev-parse", "--show-toplevel"])).replace(/\r?\n$/, "");
  const worktree = await realpath(root);
  if (worktree === await realpath(project.path)) return worktree;
  const [currentCommonDir, projectCommonDir] = await Promise.all([
    resolveGitCommonDir(worktree),
    resolveGitCommonDir(project.path),
  ]);
  if (currentCommonDir !== projectCommonDir) throw new Error("当前 Git 工作树不属于登记的受管项目。");
  return worktree;
}

async function baselineTree(worktree) {
  try {
    return (await git(worktree, ["rev-parse", "--verify", "--quiet", "HEAD^{tree}"])).trim();
  } catch (error) {
    if (error?.code !== 1) throw error;
    try {
      await git(worktree, ["rev-parse", "--verify", "--quiet", "HEAD"]);
    } catch (headError) {
      if (headError?.code === 1) return null;
      throw headError;
    }
    throw new Error("HEAD 存在，但无法读取基线树。");
  }
}

function readRawChanges(raw) {
  const changes = [];
  let offset = 0;
  while (offset < raw.length) {
    const headerEnd = raw.indexOf(0, offset);
    const pathEnd = headerEnd < 0 ? -1 : raw.indexOf(0, headerEnd + 1);
    if (pathEnd <= headerEnd + 1) throw new Error("Git 返回了无法读取的暂存路径记录。");
    const header = raw.subarray(offset, headerEnd);
    const pathBytes = raw.subarray(headerEnd + 1, pathEnd);
    const match = RAW_HEADER_PATTERN.exec(header.toString("latin1"));
    if (match === null) throw new Error("Git 返回了无法读取的暂存对象记录。");
    const [, old_mode, new_mode, old_oid, new_oid, status] = match;
    if (status === "U") throw new Error("暂存区存在未解决的合并冲突。");
    if (!OID_PATTERN.test(old_oid) || !OID_PATTERN.test(new_oid) || !["A", "D", "M", "T"].includes(status)) {
      throw new Error("Git 返回了不受支持的暂存对象记录。");
    }
    const path = pathBytes.toString("utf8");
    const pathEncoding = Buffer.from(path, "utf8").equals(pathBytes) ? {} : { path_base64: pathBytes.toString("base64") };
    changes.push({ header, pathBytes, change: { path, ...pathEncoding, status, old_mode, new_mode, old_oid, new_oid } });
    offset = pathEnd + 1;
  }
  return changes.sort((a, b) => Buffer.compare(a.pathBytes, b.pathBytes));
}

export async function readStagedContent(worktree) {
  const baseline = await baselineTree(worktree);
  const raw = await git(worktree, [
    "diff", "--cached", "--raw", "-z", "--no-abbrev", "--no-renames", "--no-ext-diff", "--no-textconv",
    "--no-relative", "--no-color", "--ignore-submodules=none", "--ita-invisible-in-index", "-O/dev/null",
    ...(baseline === null ? [] : [baseline]), "--",
  ], "buffer");
  if (await baselineTree(worktree) !== baseline) throw new Error("读取暂存区期间 Git 基线树已变化，请重试。");
  const entries = readRawChanges(raw);
  // 直接编码路径字节、模式和完整 Git 对象 ID。改名用旧路径删除与新路径新增表示。
  const hash = createHash("sha256").update("ldvh-staged-content-v1\0").update(baseline ?? "").update("\0");
  for (const { header, pathBytes } of entries) hash.update(header).update("\0").update(pathBytes).update("\0");
  return { baseline_tree: baseline, content_identity: hash.digest("hex"), changes: entries.map(({ change }) => change) };
}

function digest(kind, value) {
  return createHash("sha256").update(`ldvh-review-${kind}-v1\0`).update(JSON.stringify(value)).digest("hex");
}

function isText(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function normalizeClaims(claims) {
  if (!Array.isArray(claims) || claims.length === 0 || !claims.every(isText)) {
    throw new Error("claims 必须提供一条或多条非空的逐条声明。");
  }
  return claims.map((claim) => claim.trim());
}

function createHandoff({ project_id, worktree, baseline_tree, content_identity, claims }) {
  const payload = { version: VERSION, project_id, worktree, baseline_tree, content_identity, claims: normalizeClaims(claims) };
  return { ...payload, handoff_identity: digest("handoff", payload) };
}

function validateHandoff(handoff) {
  if (handoff?.version !== VERSION || !isText(handoff.project_id) || !isText(handoff.worktree)
    || (handoff.baseline_tree !== null && !OID_PATTERN.test(handoff.baseline_tree))
    || !ID_PATTERN.test(handoff.content_identity)) throw new Error("缺少格式完整的原始 handoff。");
  const normalized = createHandoff(handoff);
  if (handoff.handoff_identity !== normalized.handoff_identity) throw new Error("handoff 内容与原始交接身份不一致。");
  return normalized;
}

function createReceipt(handoff, { checks, conclusion }) {
  if (!Array.isArray(checks) || checks.length !== handoff.claims.length || !isText(conclusion)) {
    throw new Error("按 handoff 的声明逐条提供 checks，并填写总体结论 conclusion。");
  }
  const byClaim = new Map();
  for (const check of checks) {
    const { claim_id, verdict, evidence, conclusion } = check ?? {};
    if (!Number.isInteger(claim_id) || claim_id < 1 || claim_id > handoff.claims.length || byClaim.has(claim_id)
      || !VERDICTS.includes(verdict) || !isText(evidence) || !isText(conclusion)) {
      throw new Error("每个 claim_id 只记录一次，并填写 verdict、有效 evidence 和结论 conclusion。");
    }
    byClaim.set(claim_id, { claim_id, verdict, evidence: evidence.trim(), conclusion: conclusion.trim() });
  }
  const payload = { handoff, checks: [...byClaim.values()].sort((a, b) => a.claim_id - b.claim_id), conclusion: conclusion.trim() };
  return { ...payload, receipt_identity: digest("receipt", payload) };
}

function validateReceipt(receipt) {
  const normalized = createReceipt(validateHandoff(receipt?.handoff), receipt);
  if (receipt.receipt_identity !== normalized.receipt_identity) throw new Error("回执内容与原始回执身份不一致。");
  return normalized;
}

function compareReceipt(receipt, snapshot) {
  const { handoff, receipt_identity } = receipt;
  const identity = { receipt_identity, reviewed_content_identity: handoff.content_identity, current_content_identity: snapshot.content_identity };
  if (handoff.project_id !== snapshot.project_id || handoff.worktree !== snapshot.worktree) {
    return { ...identity, status: "stale", reason: "worktree_changed", detail: "当前项目或 Git 工作树与交接不同。请用当前工作树重新交接。" };
  }
  if (handoff.baseline_tree !== snapshot.baseline_tree) {
    return { ...identity, status: "stale", reason: "baseline_changed", detail: "Git 基线树已变化。请基于当前暂存内容重新交接复核。" };
  }
  if (handoff.content_identity !== snapshot.content_identity) {
    return { ...identity, status: "stale", reason: "staged_content_changed", detail: "Git 暂存内容已变化。请基于当前暂存内容重新交接复核。" };
  }
  return { ...identity, status: "current", detail: "回执对应当前暂存内容。" };
}

export async function inspectReviewReceipt(value, project, worktree, { precheckContentIdentity } = {}) {
  let receipt;
  try {
    receipt = validateReceipt(value);
  } catch (error) {
    return { status: "invalid", detail: error.message };
  }
  try {
    const snapshot = { project_id: project.id, worktree, ...await readStagedContent(worktree) };
    if (precheckContentIdentity === null) {
      return { status: "unverifiable", reason: "precheck_content_unverifiable", detail: "未能读取预检开始时的暂存内容身份。请重新预检。" };
    }
    if (precheckContentIdentity !== undefined && precheckContentIdentity !== snapshot.content_identity) {
      return { status: "unverifiable", reason: "staged_content_changed_during_precheck", detail: "预检期间 Git 暂存内容已变化。请按当前暂存内容重新预检。" };
    }
    return compareReceipt(receipt, snapshot);
  } catch (error) {
    return { status: "unverifiable", detail: `读取 Git 暂存内容失败。${error.message}` };
  }
}

function envelope(action, outcome, result, gap) {
  const completed = outcome === "completed";
  return {
    operation_key: OPERATION_KEY,
    outcome,
    result,
    scope: { requested: action, completed: completed ? [action] : [], not_completed: completed ? [] : [action] },
    sources: result.worktree ? [{ kind: "git-index", path: result.worktree }] : [],
    gaps: gap ? [gap] : [],
    verification: { checks: result.worktree ? ["git-index"] : [], passed: result.status === "captured" || result.status === "current" },
    follow_up: result.status === "stale" ? ["按当前暂存内容重新生成交接和复核回执。"] : [],
  };
}

export async function executeReviewReceipt(args, exec, { dshHomePath } = {}) {
  const action = args?.action;
  let receipt;
  let claims;
  try {
    if (!ACTIONS.includes(action)) throw new Error("action 请选择 snapshot、record 或 check。");
    if (action === "snapshot" && args.claims !== undefined) claims = normalizeClaims(args.claims);
    if (action === "record") {
      const handoff = validateHandoff(args.handoff);
      if (args.reviewed_content_identity !== handoff.content_identity) throw new Error("代理实际核对的内容身份与原交接不同。请重新交接复核。");
      receipt = createReceipt(handoff, args);
    }
    if (action === "check") receipt = validateReceipt(args.receipt);
  } catch (error) {
    return envelope(action ?? null, "invalid_request", { status: "invalid", detail: error.message }, error.message);
  }

  const cwd = exec?.agent?.session?.header?.cwd;
  const scope = await resolveGovernanceScope(dshHomePath, cwd);
  if (scope.state !== "governed") {
    return envelope(action, "unavailable", { status: "unverifiable", detail: scope.detail }, scope.detail);
  }
  try {
    const worktree = await resolveReviewWorktree(scope.project, cwd);
    const snapshot = { project_id: scope.project.id, worktree, ...await readStagedContent(worktree) };
    if (action !== "snapshot") {
      const freshness = compareReceipt(receipt, snapshot);
      return envelope(action, "completed", { worktree, ...freshness, ...(action === "record" ? { receipt } : {}) });
    }
    if (snapshot.changes.length === 0) {
      const detail = "当前 Git 暂存区没有待提交的变更。";
      return envelope(action, "unavailable", { status: "empty", ...snapshot, detail }, detail);
    }
    const handoff = claims === undefined ? {} : { handoff: createHandoff({ ...snapshot, claims }) };
    return envelope(action, "completed", { status: "captured", ...snapshot, ...handoff });
  } catch (error) {
    const detail = `读取 Git 暂存内容失败。${error.message}`;
    return envelope(action, "unavailable", { status: "unverifiable", detail }, detail);
  }
}
