
import {
  createPitfallObject,
  readPitfallObject,
  updatePitfallObject,
  resolvePitfallObjectUid,
  listPitfallObjects,
} from "./pitfall-writer.js";
import { defineTool } from "./define-tool.js";
import { toParameterSpec } from "./parameter-spec-adapter.js";
import { currentRouteValues } from "./session-signature.js";
import { FRONTMATTER_AFTER_DESCRIPTION, FRONTMATTER_REMOVALS_DESCRIPTION, normalizeFrontmatterAfter } from "./after-integrity.js";
import { authoritativeSignature } from "./signature-channel.js";
import { resolveGovernanceScope } from "./governance-scope.js";
import { access, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { registerWriteShapedTool } from "./host-seams.js";
import { objectRef, objectRefOf, resolveObjectUidArg, OBJECT_UID_ALIAS_SCHEMA_PROPERTIES } from "./object-reference.js";

const OPERATIONS = {
  "pitfall-list-objects": {
    toolName: "ldvh_pitfall_list",
    summary: "Enumerate Pitfall fact objects (title/scope/status/file/fingerprint) for dedup and inspection; read full content directly with read_file. Active-only by default.",
    effect: "read"
  },
  "pitfall-write-object": {
    toolName: "ldvh_pitfall_write",
    writeShaped: true,
    summary: "Controlled write of Pitfall fact objects: create and CAS update (ADD / UPDATE / RETIRE via status=retired + superseded_by); delegated subagents may ADD / UPDATE / RETIRE with evidence, never discarded.",
    effect: "may_change_state"
  },
  "pitfall-arm-delegate": {
    toolName: "ldvh_pitfall_arm_delegate",
    rootOnly: true,
    summary: "Arm the NEXT delegated subagent of THIS governed root session to record experience (Pitfall): grant lifetime is one child session and one bounded window (default 15 min). Root sessions only.",
    effect: "may_change_state"
  }
};

function hasText(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isDelegatedCaller(header) {
  if (header === undefined || header === null) return false;
  if (header.origin === "subagent") return true;
  const parentSession = header.parentSession;
  if (typeof parentSession !== "string" || parentSession.trim().length === 0) return false;
  return !(header.isSeeded === true && header.delegationDepth === 0);
}

const FACT_SOURCE_ROOT_DIR = "ldvh-base";
const ACTIVE_PITFALL_SOFT_CAP = 30;

function normalizeRefToken(value) {
  return String(value ?? "").trim().toLowerCase().replace(/^pitfall-/, "");
}

function matchesRetireTarget(armingEntry, objectUid) {
  const targets = armingEntry?.evidence?.retire_targets;
  if (!Array.isArray(targets) || targets.length === 0) return false;
  const full = objectUid.toLowerCase();
  const short8 = full.slice(0, 8);
  return targets.some((raw) => {
    const clean = normalizeRefToken(raw);
    return clean === full || (clean.length === 8 && clean === short8);
  });
}

function globToRegexForCheck(pattern) {
  const clean = String(pattern ?? "").replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\//, "");
  let regexStr = "^";
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (ch === "*") {
      if (clean[i + 1] === "*") {
        if (clean[i + 2] === "/") { regexStr += "(?:.+/)?"; i += 2; }
        else { regexStr += ".*"; i += 1; }
      } else { regexStr += "[^/]*"; }
    } else if (ch === "?") {
      regexStr += "[^/]";
    } else {
      regexStr += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`${regexStr}$`, "i");
}

async function listWorkspaceRelFiles(projectRoot, rel = "", depth = 0, out = [], state = { truncated: false }) {
  if (depth > 6 || out.length >= 2000) {
    state.truncated = true;
    return { files: out, truncated: true };
  }
  const dirPath = rel ? join(projectRoot, rel) : projectRoot;
  let entries;
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch {
    return { files: out, truncated: state.truncated };
  }
  for (const entry of entries) {
    if (entry.name === ".git" || entry.name === "node_modules" || entry.name === "ldvh-base") continue;
    const childRel = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      await listWorkspaceRelFiles(projectRoot, childRel, depth + 1, out, state);
      if (state.truncated) return { files: out, truncated: true };
    } else if (entry.isFile()) {
      out.push(childRel);
      if (out.length >= 2000) {
        state.truncated = true;
        return { files: out, truncated: true };
      }
    }
  }
  return { files: out, truncated: state.truncated };
}

function isPathInsideRoot(projectRoot, pat) {
  const absRoot = resolve(projectRoot);
  const absTarget = resolve(absRoot, pat);
  const cleanRoot = process.platform === "win32" ? absRoot.toLowerCase() : absRoot;
  const cleanTarget = process.platform === "win32" ? absTarget.toLowerCase() : absTarget;
  const sep = process.platform === "win32" ? "\\" : "/";
  return cleanTarget === cleanRoot || cleanTarget.startsWith(`${cleanRoot}${sep}`);
}

async function allPitfallPathsDeadOnDisk(projectRoot, paths) {
  if (!Array.isArray(paths) || paths.length === 0) return false;
  let cachedScan = null;
  let checked = 0;
  for (const raw of paths) {
    if (typeof raw !== "string" || raw.trim() === "") continue;
    const pat = raw.trim().replace(/\\/g, "/").replace(/^\.\//, "");
    if (!pat || pat.split("/").includes("..")) return false;
    checked += 1;
    if (!/[*?]/.test(pat)) {
      if (!isPathInsideRoot(projectRoot, pat)) return false;
      try {
        await access(resolve(projectRoot, pat));
        return false;
      } catch {
        continue;
      }
    }
    if (cachedScan === null) cachedScan = await listWorkspaceRelFiles(projectRoot);
    if (cachedScan.truncated) return false;
    const re = globToRegexForCheck(pat);
    if (cachedScan.files.some((f) => re.test(f))) return false;
  }
  return checked > 0;
}

async function softCapFollowUp(factSourceRoot) {
  try {
    const active = await listPitfallObjects({ factSourceRoot, includeTerminal: false, limit: 200 });
    if (active.ok && active.value.total >= ACTIVE_PITFALL_SOFT_CAP) {
      return [`当前活跃 Pitfall 已达 ${active.value.total} 条（软上限 ${ACTIVE_PITFALL_SOFT_CAP}），建议退役已根治或绑定死路径的旧坑`];
    }
  } catch {
    // 软上限提醒失败不阻断写入
  }
  return [];
}


function envelope(operationKey, outcome, fields) {
  return { operation_key: operationKey, outcome, ...fields };
}

function invalidRequest(operationKey, gap, requested) {
  return envelope(operationKey, "invalid_request", {
    result: null,
    scope: { requested: requested ?? null, completed: [], not_completed: [requested ?? operationKey] },
    sources: [],
    gaps: [gap],
    verification: { checks: [], passed: false },
    follow_up: []
  });
}

async function governedProject(dshHomePath, exec) {
  const cwd = exec?.agent?.session?.header?.cwd;
  const scope = await resolveGovernanceScope(dshHomePath, cwd);
  if (scope.state !== "governed") {
    return { ok: false, scope };
  }
  return { ok: true, scope, project: scope.project };
}

async function signatureFor(deps, exec) {
  const route = await currentRouteValues(deps.sessionPersistence?.(), exec?.agent);
  if (!route.ok) return { ok: false, reason: route.reason };
  return { ok: true, value: authoritativeSignature({ provider: route.value.provider, model: route.value.model }) };
}


async function executeListObject(args, exec, deps) {
  const governed = await governedProject(deps.dshHomePath, exec);
  if (!governed.ok) {
    return envelope("pitfall-list-objects", "unavailable", {
      result: null,
      scope: { requested: "list", completed: [], not_completed: ["list"] },
      sources: [],
      gaps: [`governance state is ${governed.scope.state}: fact-object discovery serves governed sessions only`],
      verification: { checks: ["governance-scope"], passed: false },
      follow_up: []
    });
  }
  const statusFilter = undefined;
  const includeTerminal = args?.status === "all";
  const limit = typeof args?.limit === "number" && Number.isInteger(args.limit) && args.limit > 0 ? args.limit : 200;
  const factSourceRoot = join(governed.project.path, FACT_SOURCE_ROOT_DIR);
  const listed = await listPitfallObjects({ factSourceRoot, includeTerminal, statusFilter, limit });
  if (!listed.ok) {
    return envelope("pitfall-list-objects", "unavailable", {
      result: null,
      scope: { requested: "list", completed: [], not_completed: ["list"] },
      sources: [{ kind: "fact-object", path: join(factSourceRoot, "pitfalls") }],
      gaps: [`${listed.error.code}: ${listed.error.message}`],
      verification: { checks: ["directory-scan"], passed: false },
      follow_up: []
    });
  }
  const value = listed.value;
  const gaps = value.invalid.map((entry) => `invalid carrier ${entry.file}: ${entry.reason}`);
  if (!value.complete) {
    gaps.push(`projection truncated at limit=${limit} of ${value.total} matching objects — narrow the filter or raise the limit; do not treat this page as the full set (03 §8.1)`);
  }
  const softWarnings = await softCapFollowUp(factSourceRoot);
  return envelope("pitfall-list-objects", value.complete ? "completed" : "partial", {
    result: {
      count: value.items.length,
      total: value.complete ? value.items.length : value.total,
      filter: includeTerminal ? "all" : "active",
      items: value.items,
    },
    scope: {
      requested: "list",
      completed: value.complete ? ["list"] : [`first ${value.items.length} of ${value.total}`],
      not_completed: value.complete ? [] : [`${value.total - value.items.length} objects beyond the limit`],
    },
    sources: [{ kind: "fact-object", path: join(factSourceRoot, "pitfalls") }],
    gaps,
    verification: { checks: ["directory-scan", "frontmatter-parse"], passed: gaps.length === 0 },
    follow_up: [
      ...softWarnings,
      "dedup is a semantic comparison over title/scope/paths — performed by the AI on this projection",
      "read the full file with read_file using each item's file path",
    ]
  });
}

async function executeWriteObject(args, exec, deps) {
  const action = args?.action;
  if (action !== "create" && action !== "update") {
    return invalidRequest("pitfall-write-object", `action must be create|update; got ${JSON.stringify(action)}`, action ?? null);
  }
  const governed = await governedProject(deps.dshHomePath, exec);
  if (!governed.ok) {
    return envelope("pitfall-write-object", "unavailable", {
      result: null,
      scope: { requested: action, completed: [], not_completed: [action] },
      sources: [],
      gaps: [`governance state is ${governed.scope.state}: controlled writes serve governed projects only`],
      verification: { checks: ["governance-scope"], passed: false },
      follow_up: []
    });
  }
  const factSourceRoot = join(governed.project.path, FACT_SOURCE_ROOT_DIR);

  const isSubagentCaller = isDelegatedCaller(exec?.agent?.session?.header);
  let verifiedArming = null;
  if (isSubagentCaller) {
    if (action === "update" && args?.frontmatter_after?.status === "discarded") {
      return envelope("pitfall-write-object", "rejected", {
        result: null,
        scope: { requested: action, completed: [], not_completed: [action] },
        sources: [{ kind: "authorization", path: "experience-arming ledger" }],
        gaps: ["delegated_caller_may_not_discard: 子代理禁止将 Pitfall 设为 discarded（彻底废止权保留给主控与 Human），仅允许 create、update 补充或有实证的 active→retired 软退役"],
        verification: { checks: ["governance-scope", "caller-capability"], passed: false },
        follow_up: ["若确实需要废弃旧经验，请将理由交回主控裁决"]
      });
    }
    const arming = deps.experienceArming;
    if (arming === undefined) {
      return envelope("pitfall-write-object", "unavailable", {
        result: null,
        scope: { requested: action, completed: [], not_completed: [action] },
        sources: [],
        gaps: ["arming_ledger_unavailable: 本组合未装配经验授权账，分身不得写入事实源（fail-closed）"],
        verification: { checks: ["governance-scope", "arming-ledger"], passed: false },
        follow_up: ["改由主控经受控入口写入"]
      });
    }
    const header = exec?.agent?.session?.header;
    const childSessionId = header?.id ?? exec?.agent?.id;
    if ((header?.host === "codex" || header?.hasHookChannel === true) && typeof arming.load === "function") {
      await arming.load({ reload: true });
    }
    const verified = arming.verifyWrite({ childSessionId, projectPath: governed.project.path });
    if (!verified.ok) {
      return envelope("pitfall-write-object", "rejected", {
        result: null,
        scope: { requested: action, completed: [], not_completed: [action] },
        sources: [{ kind: "authorization", path: "experience-arming ledger" }],
        gaps: [`arming_check_failed: ${verified.reason}${verified.detail ? ` — ${verified.detail}` : ""}。无有效开工授权或写入配额已耗尽的分身不得写入经验`],
        verification: { checks: ["governance-scope", "arming-validity", "project-alignment"], passed: false },
        follow_up: ["把该次发现交回主控，由主控经受控入口写入；不要重试"]
      });
    }
    verifiedArming = { arming, entry: verified.value.arming, childSessionId };
  }

  const sig = await signatureFor(deps, exec);
  if (!sig.ok) {
    return envelope("pitfall-write-object", "unavailable", {
      result: null,
      scope: { requested: action, completed: [], not_completed: [action] },
      sources: [],
      gaps: [`signature_unavailable: the authoritative provider/model could not be read from the DSH session record (${sig.reason}). `
        + "REFUSE to write an unsigned change_log entry; REPORT TO HUMAN — this write cannot be signed and must not be recorded as a stable fact."],
      verification: { checks: ["governance-scope", "signature-source"], passed: false },
      follow_up: ["human must resolve the session signature source, then retry"]
    });
  }

  if (action === "create") {
    const draft = args?.frontmatter_draft;
    const bodyMarkdown = args?.body_markdown;
    if (typeof draft !== "object" || draft === null || typeof bodyMarkdown !== "string" || bodyMarkdown.length === 0) {
      return invalidRequest("pitfall-write-object", "frontmatter_draft (object) and body_markdown (markdown starting with '## 根因' or legacy H2) are required for action=create", "create");
    }
    const created = await createPitfallObject({
      factSourceRoot,
      frontmatterDraft: draft,
      bodyMarkdown,
      sessionSignature: sig.ok ? sig.value : null,
    });
    if (!created.ok) {
      return writeRejected("pitfall-write-object", created, factSourceRoot);
    }
    if (verifiedArming) {
      await verifiedArming.arming.recordWrite({
        childSessionId: verifiedArming.childSessionId,
        projectPath: governed.project.path,
      });
    }
    const readBack = await readPitfallObject({ factSourceRoot, objectUid: created.value.object_uid });
    if (!readBack.ok || readBack.value.fingerprint !== created.value.fingerprint) {
      return envelope("pitfall-write-object", "partial", {
        result: { object_uid: created.value.object_uid, file: created.value.file, fingerprint: created.value.fingerprint, read_back: "failed" },
        scope: { requested: "create", completed: ["create"], not_completed: ["read-back"], residual_risks: ["write landed but is unverified — file state unknown until re-read"] },
        sources: [{ kind: "fact-object", path: created.value.file }],
        gaps: [`created but read-back failed: ${readBack.ok ? "fingerprint mismatch" : readBack.error.message}`],
        verification: { checks: ["create"], passed: false },
        follow_up: ["STOP further writes and success claims; re-read and verify the file state before anything else"]
      });
    }
    const softWarnings = await softCapFollowUp(factSourceRoot);
    return envelope("pitfall-write-object", "completed", {
      result: {
        action: "create",
        object_uid: created.value.object_uid,
        actual_ref: created.value.file,
        fingerprint: created.value.fingerprint,
        read_back: { ok: true, fingerprint: readBack.value.fingerprint, body_valid: readBack.value.body_valid },
        changes: [{ object_uid: created.value.object_uid, change: "created", carrier: created.value.file }]
      },
      scope: { requested: "create", completed: ["create", "read-back"], not_completed: [] },
      sources: [{ kind: "fact-object", path: created.value.file, content_fingerprint: created.value.fingerprint }],
      gaps: sig.ok ? [] : [`change_log entry carries no provider/model: ${sig.reason}`],
      verification: { checks: ["frontmatter-closed-set", "body-structure", "carrier-coherence", "atomic-write", "read-back"], passed: true },
      follow_up: [
        ...softWarnings,
        "the object is created and read back; committing it to Git goes through the controlled-commit contract",
      ]
    });
  }

  const objectUidInput = resolveObjectUidArg(args)
    ?? (typeof args?.target_uid === "string" && args.target_uid.trim().length > 0 ? args.target_uid : undefined);
  if (typeof objectUidInput !== "string" || objectUidInput.length === 0) {
    return invalidRequest("pitfall-write-object", "object_uid is required for action=update", "update");
  }
  const uidResolution = await resolvePitfallObjectUid(factSourceRoot, objectUidInput, governed.project.id);
  if (!uidResolution.ok) {
    return writeRejected("pitfall-write-object", uidResolution, factSourceRoot);
  }
  const objectUid = uidResolution.objectUid;
  const expectedFingerprint = args?.expected_fingerprint ?? args?.before_fingerprint;
  const frontmatterAfter = normalizeFrontmatterAfter(args?.frontmatter_after);
  const frontmatterRemovals = Array.isArray(args?.frontmatter_removals) ? args.frontmatter_removals : null;
  const bodyMarkdownAfter = args?.body_markdown_after ?? args?.body_markdown;
  const changeSummary = args?.change_summary;
  if (typeof expectedFingerprint !== "string" || expectedFingerprint.length === 0) {
    return invalidRequest("pitfall-write-object", "expected_fingerprint is required for action=update (CAS baseline — from your last precise read)", "update");
  }
  if (frontmatterAfter === null) {
    return invalidRequest("pitfall-write-object", "frontmatter_after must be an object for action=update (omit or pass {} when no fields change)", "update");
  }
  if (typeof bodyMarkdownAfter !== "string" || bodyMarkdownAfter.length === 0) {
    return invalidRequest("pitfall-write-object", "body_markdown_after is required for action=update", "update");
  }
  if (typeof changeSummary !== "string" || changeSummary.length === 0) {
    return invalidRequest("pitfall-write-object", "change_summary (one short semantic summary for the change_log) is required for action=update", "update");
  }
  if (verifiedArming && frontmatterAfter?.status === "retired") {
    const current = await readPitfallObject({ factSourceRoot, objectUid, currentProjectId: governed.project.id });
    if (!current.ok) {
      return writeRejected("pitfall-write-object", current, factSourceRoot);
    }
    const explicitlyTargeted = matchesRetireTarget(verifiedArming.entry, objectUid);
    const deadPaths = explicitlyTargeted
      ? true
      : await allPitfallPathsDeadOnDisk(governed.project.path, current.value.frontmatter?.paths);
    if (!explicitlyTargeted && !deadPaths) {
      return envelope("pitfall-write-object", "rejected", {
        result: null,
        scope: { requested: "update", completed: [], not_completed: ["update"] },
        sources: [{ kind: "fact-object", path: current.value.file }],
        gaps: ["retire_evidence_required: 子代理执行 active→retired 须满足「主控 evidence.retire_targets 明确指涉」或「该 Pitfall paths 在磁盘上全量死路径实证」"],
        verification: { checks: ["retire-evidence-guard"], passed: false },
        follow_up: ["交回主控或补充明确指涉与路径后再评估退役"]
      });
    }
  }
  const updated = await updatePitfallObject({
    factSourceRoot,
    objectUid,
    expectedFingerprint,
    frontmatterAfter,
    frontmatterRemovals,
    bodyMarkdownAfter,
    changeSummary,
    sessionSignature: sig.ok ? sig.value : null,
    currentProjectId: governed.project.id,
  });
  if (!updated.ok) {
    return writeRejected("pitfall-write-object", updated, factSourceRoot);
  }
  if (verifiedArming) {
    await verifiedArming.arming.recordWrite({
      childSessionId: verifiedArming.childSessionId,
      projectPath: governed.project.path,
    });
  }
  const readBack = await readPitfallObject({ factSourceRoot, objectUid });
  if (!readBack.ok || readBack.value.fingerprint !== updated.value.fingerprint) {
    return envelope("pitfall-write-object", "partial", {
      result: { object_uid: objectUid, fingerprint: updated.value.fingerprint, read_back: "failed" },
      scope: { requested: "update", completed: ["update"], not_completed: ["read-back"], residual_risks: ["write landed but is unverified — file state unknown until re-read"] },
      sources: [{ kind: "fact-object", path: join(factSourceRoot, "pitfalls") }],
      gaps: [`updated but read-back failed: ${readBack.ok ? "fingerprint mismatch" : readBack.error.message}`],
      verification: { checks: ["update"], passed: false },
      follow_up: ["STOP further writes and success claims; re-read the object before anything else"]
    });
  }
  const softWarnings = await softCapFollowUp(factSourceRoot);
  return envelope("pitfall-write-object", "completed", {
    result: {
      action: "update",
      object_uid: objectUid,
      fingerprint: updated.value.fingerprint,
      read_back: { ok: true, fingerprint: readBack.value.fingerprint, body_valid: readBack.value.body_valid },
      changes: [{ object_uid: objectUid, change: "updated", summary: changeSummary }],
      ...(Array.isArray(updated.value.warnings) && updated.value.warnings.length > 0
        ? { warnings: updated.value.warnings }
        : {})
    },
    scope: { requested: "update", completed: ["update", "read-back"], not_completed: [] },
    sources: [{ kind: "fact-object", path: readBack.value.file, content_fingerprint: updated.value.fingerprint }],
    gaps: sig.ok ? [] : [`change_log entry carries no provider/model: ${sig.reason}`],
    verification: { checks: ["cas-baseline", "frontmatter-closed-set", "body-structure", "carrier-coherence", "supplement-boundary", "terminal-state-guard", "atomic-write", "read-back"], passed: true },
    follow_up: [
      ...softWarnings,
      "use the NEW fingerprint from this result for the next update",
    ]
  });
}

function writeRejected(operationKey, failureResult, factSourceRoot) {
  const code = failureResult.error.code;
  const mechanicalCodes = new Set([
    "pitfall/frontmatter_invalid", "pitfall/body_invalid", "pitfall/coherence_invalid",
    "pitfall/initial_state_violation", "pitfall/status_required", "pitfall/status_transition_invalid", "pitfall/status_terminal",
    "pitfall/supplement_boundary", "pitfall/cas_conflict", "pitfall/change_summary_required", "pitfall/invalid_uid",
    "invalid_request",
  ]);
  const outcome = mechanicalCodes.has(code) ? "rejected" : "unavailable";
  const issues = Array.isArray(failureResult.error.details?.issues) ? failureResult.error.details.issues : [];
  return envelope(operationKey, outcome, {
    result: null,
    scope: { requested: "write", completed: [], not_completed: ["write"] },
    sources: [{ kind: "fact-object", path: join(factSourceRoot, "pitfalls") }],
    gaps: [`${code}: ${failureResult.error.message}`, ...issues],
    verification: { checks: [], passed: false },
    follow_up: code === "pitfall/cas_conflict"
      ? ["re-read the object via ldvh_pitfall_list or read_file, reconcile the concurrent change, and retry with the fresh fingerprint"]
      : code === "pitfall/status_terminal"
        ? ["discarded Pitfalls are read-only; a substantively changed mechanism goes through a NEW Pitfall object"]
        : code === "pitfall/supplement_boundary"
          ? ["scope changed — create a NEW Pitfall object for the different impact range"]
          : ["fix the reported mechanical issues and retry; zero write has occurred"]
  });
}


async function executeArmDelegate(args, exec, deps) {
  const operationKey = "pitfall-arm-delegate";
  const header = exec?.agent?.session?.header;
  if (header?.host === "codex" && header.codexSession?.ok !== true) {
    return invalidRequest(operationKey, "Codex must supply a verified parent thread before arming a delegate", "arm");
  }
  if (isDelegatedCaller(header) || header === undefined || header === null) {
    return envelope(operationKey, "rejected", {
      result: null,
      scope: { requested: "arm", completed: [], not_completed: ["arm"] },
      sources: [],
      gaps: ["root_session_only: 开工授权只能由受管辖的根会话（主控）记下。分身给自己授权等于自造权限，正是本机制要防的形态"],
      verification: { checks: ["caller-kind"], passed: false },
      follow_up: ["由主控在当次行动中调用本工具，再派生分身"]
    });
  }
  const purpose = args?.purpose;
  if (!hasText(purpose)) {
    return invalidRequest(operationKey, "purpose is required (one line stating which experience the delegate is armed to record) — an authorization record without a stated purpose cannot be read back by Human later", null);
  }
  const evidence = args?.evidence;
  if (evidence !== undefined) {
    const hasLightEvidence = hasText(evidence?.summary)
      || (Array.isArray(evidence?.files) && evidence.files.length > 0)
      || (Array.isArray(evidence?.retire_targets) && evidence.retire_targets.length > 0);
    if (!hasLightEvidence) {
      if (!hasText(evidence?.failure_output)) {
        return invalidRequest(operationKey, "evidence must provide summary/files/retire_targets or failure_output+reproduction+verification", "arm");
      }
      if (!hasText(evidence.reproduction?.locator) || !Array.isArray(evidence.reproduction.steps)
        || evidence.reproduction.steps.length === 0 || !evidence.reproduction.steps.every(hasText)) {
        return invalidRequest(operationKey, "evidence.reproduction needs a locator and at least one non-empty replay step", "arm");
      }
      if (!hasText(evidence.verification?.method) || !hasText(evidence.verification?.result)) {
        return invalidRequest(operationKey, "evidence.verification needs the check performed and its observed result", "arm");
      }
    }
  }
  const arming = deps.experienceArming;
  if (arming === undefined) {
    return envelope(operationKey, "unavailable", {
      result: null,
      scope: { requested: "arm", completed: [], not_completed: ["arm"] },
      sources: [],
      gaps: ["arming_ledger_unavailable: 本组合未装配经验授权账，不得记授权（fail-closed）"],
      verification: { checks: ["arming-ledger"], passed: false },
      follow_up: []
    });
  }
  const governed = await governedProject(deps.dshHomePath, exec);
  if (!governed.ok) {
    return envelope(operationKey, "unavailable", {
      result: null,
      scope: { requested: "arm", completed: [], not_completed: ["arm"] },
      sources: [],
      gaps: [`governance state is ${governed.scope.state}: arming serves governed root sessions only`],
      verification: { checks: ["caller-kind", "governance-scope"], passed: false },
      follow_up: []
    });
  }
  const ledgerEvidence = Array.isArray(evidence?.retire_targets) && evidence.retire_targets.length > 0
    ? { retire_targets: evidence.retire_targets }
    : null;
  const armed = await arming.arm({
    parentSessionId: header.id,
    projectPath: governed.project.path,
    projectId: governed.project.id ?? governed.project.projectId ?? null,
    purpose,
    ttlMs: args?.ttl_ms,
    maxWrites: args?.max_writes,
    evidence: ledgerEvidence,
  });
  if (!armed.ok) {
    return envelope(operationKey, "rejected", {
      result: null,
      scope: { requested: "arm", completed: [], not_completed: ["arm"] },
      sources: [{ kind: "authorization", path: "experience-arming ledger" }],
      gaps: [`arming_refused: ${armed.reason}${armed.detail ? ` — ${armed.detail}` : ""}`],
      verification: { checks: ["caller-kind", "governance-scope", "arm-persist"], passed: false },
      follow_up: []
    });
  }
  const e = armed.value.arming;
  return envelope(operationKey, "completed", {
    result: {
      arming_id: e.arming_id,
      parent_session_id: e.parent_session_id,
      project_path: e.project_path,
      armed_at: e.armed_at,
      expires_at: e.expires_at,
      grants: `下一个由本会话派生的 ldvh-experience-recorder：ldvh_pitfall_list / ldvh_pitfall_write（最多 ${armed.value.arming.max_writes ?? 2} 次写入：create、update 或带实证 active→retired，禁 discarded）；有效期至 expires_at`,
      purpose: e.purpose,
      // Reproduction artifacts travel in the receipt. The ledger only stores the grant.
      ...(evidence === undefined ? {} : { evidence })
    },
    scope: { requested: "arm", completed: ["arm", "persist"], not_completed: [] },
    sources: [{ kind: "authorization", path: "experience-arming ledger" }],
    gaps: [],
    verification: { checks: ["caller-kind", "governance-scope", "arm-persist"], passed: true },
    follow_up: [
      evidence === undefined
        ? "派生分身并交其任务书"
        : "派生 ldvh-experience-recorder，并在其任务书中交接本回执的 arming_id、purpose 和 evidence 原文",
      "派完即撒手，不等不追、不重复读回对象；待运行时投递回执时顺手转告 Human（25 §13 / ldvh-root proxy-auxiliary）"
    ]
  });
}


function text(body) {
  return [{ type: "text", text: body }];
}

function renderEnvelope(operationKey, value) {
  const env = value?.envelope ?? {};
  const lines = [`LDVH ${env.operation_key ?? operationKey}: ${env.outcome ?? "unknown"}`];
  const result = env.result;
  if (result?.object_uid !== undefined) lines.push(`object: ${objectRef({ object_uid: result.object_uid, fact_type_key: result.fact_type_key ?? "pitfall" })}`);
  if (result?.title !== undefined) lines.push(`title: ${result.title}`);
  if (result?.status !== undefined) lines.push(`status: ${result.status}`);
  if (result?.scope !== undefined) lines.push(`scope: ${result.scope}`);
  if (result?.trigger_signal !== undefined) lines.push(`trigger_signal: ${result.trigger_signal}`);
  if (result?.disposition !== undefined) lines.push(`disposition: ${result.disposition}`);
  if (result?.fingerprint !== undefined) lines.push(`fingerprint: ${result.fingerprint}`);
  if (result?.body_valid !== undefined) lines.push(`body_valid: ${result.body_valid}`);
  if (result?.read_back?.ok !== undefined) lines.push(`read_back: ${result.read_back.ok ? "ok" : "FAILED"}`);
  if (result?.actual_ref !== undefined) lines.push(`file: ${result.actual_ref}`);
  if (result?.count !== undefined) lines.push(`count: ${result.count}${result.total !== undefined && result.total !== result.count ? ` (of ${result.total})` : ""}`);
  if (Array.isArray(result?.items)) {
    for (const item of result.items) {
      lines.push(`- ${objectRef(item)} [${item.status}] ${item.title}${item.trigger_signal ? ` (信号: ${item.trigger_signal})` : ""}`);
      const meta = [];
      if (typeof item.file === "string" && item.file.length > 0) {
        const relFile = item.file.startsWith("ldvh-base/") ? item.file : `ldvh-base/pitfalls/${item.file}`;
        meta.push(`file: ${relFile}`);
      }
      if (typeof item.fingerprint === "string" && item.fingerprint.length > 0) {
        meta.push(`fingerprint: ${item.fingerprint}`);
      }
      if (Array.isArray(item.paths) && item.paths.length > 0) {
        meta.push(`paths: ${item.paths.join(", ")}`);
      }
      if (meta.length > 0) lines.push(`  ${meta.join(" | ")}`);
    }
  }
  if (Array.isArray(result?.changes)) for (const change of result.changes) lines.push(`change: ${change.change} ${objectRefOf(change.object_uid, change.fact_type_key ?? "pitfall")}`);
  for (const gap of env.gaps ?? []) lines.push(`gap: ${typeof gap === "string" ? gap : JSON.stringify(gap)}`);
  const __warnings = Array.isArray(env.result?.warnings) ? env.result.warnings : (Array.isArray(env.warnings) ? env.warnings : []);
  for (const w of __warnings) lines.push(`warning: ${typeof w === "string" ? w : JSON.stringify(w)}`);
  for (const next of env.follow_up ?? []) lines.push(`follow_up: ${typeof next === "string" ? next : JSON.stringify(next)}`);
  const content = text(lines.join("\n"));
  if (operationKey === "pitfall-arm-delegate" && env.outcome === "completed") {
    content.push(...text(JSON.stringify(result, null, 2)));
  }
  return content;
}

const OUTPUT_SCHEMA = { type: "object", additionalProperties: true };

function parameterSchemaFor(operationKey) {
  const pitfallFrontmatter = {
    type: "object",
    description: "AI-supplied type fields; Code assigns object_uid/fact_type_key/created_at/change_log and generates the H1 from title",
    properties: {
      title: { type: "string", description: "≤ 50 characters; failure-mechanism short title (highlight the platform when environment-specific)" },
      status: { type: "string", enum: ["active", "retired", "discarded"], description: "create: must be active; update: may keep active or transition active→retired (soft archive) / active→discarded" },
      paths: { type: "array", items: { type: "string" }, description: "optional file/directory glob patterns (preferred over free-text scope for zero-noise path recall)" },
      symbols: { type: "array", items: { type: "string" }, description: "optional high-entropy symbol/API names matched against written code snippets" },
      superseded_by: { type: "string", description: "optional uid of newer Pitfall/Norm when retired" },
      retired_at: { type: "string", description: "optional ISO timestamp assigned on status=retired" },
      scope: { type: "string", description: "optional applicability description (for human readers or legacy compatibility)" },
      trigger_signal: { type: "string", description: "optional signal when to re-examine this experience" },
      urls: { type: "array", items: { type: "object", properties: { ref: { type: "string" }, title: { type: "string" }, summary: { type: "string" } }, required: ["ref"], additionalProperties: false }, description: "optional external evidence links" },
      disposition: { type: "string", description: "terminal destination & reason; required iff status=discarded, forbidden otherwise" },
      change_summary: { type: "string", description: "one-line summary for the initial change_log entry" }
    },
    required: ["title", "status"],
    additionalProperties: false
  };
  switch (operationKey) {
    case "pitfall-list-objects":
      return {
        type: "object",
        properties: {
          status: { type: "string", enum: ["active", "all"], description: "active = default (current experience baseline, 25 §12 — 2026-11-03 起 Pitfall 无 draft 待确认档，候选与已入档是同一批对象); all = include discarded for review/historical tracing" },
          limit: { type: "number", description: "max items returned (default 200; exceeding the cap returns a partial page with the true total — never a silent truncation, 03 §8.1)" }
        },
        additionalProperties: false
      };
    case "pitfall-write-object":
      return {
        type: "object",
        properties: {
          action: { type: "string", enum: ["create", "update"] },
          frontmatter_draft: pitfallFrontmatter,
          body_markdown: { type: "string", description: "create: 3-section body starting with '## 根因' (根因 / 规避 / 影响范围; legacy 7-section format also accepted); update: alias of body_markdown_after" },
          object_uid: { type: "string", description: "update target: canonical UUIDv4, <type>-<uuid>, <type>-<8hex>, <projectId>@…, or a bare 8-hex id resolved within this type; a cross-project prefix is rejected" },
          ...OBJECT_UID_ALIAS_SCHEMA_PROPERTIES,
          target_uid: { type: "string", description: "update target alias of object_uid (used by ldvh-experience-recorder handoffs)" },
          expected_fingerprint: { type: "string", description: "update: CAS baseline fingerprint from your last precise read" },
          before_fingerprint: { type: "string", description: "update alias of expected_fingerprint" },
          frontmatter_after: (() => { const { required: _r, ...rest } = pitfallFrontmatter; return { ...rest, description: FRONTMATTER_AFTER_DESCRIPTION }; })(),
          frontmatter_removals: { type: "array", items: { type: "string" }, description: FRONTMATTER_REMOVALS_DESCRIPTION },
          body_markdown_after: { type: "string", description: "update: the complete target body markdown (same shape as body_markdown)" },
          change_summary: { type: "string", description: "update: one short semantic summary for the change_log entry" }
        },
        required: ["action"],
        additionalProperties: false
      };
    case "pitfall-arm-delegate":
      return {
        type: "object",
        properties: {
          purpose: { type: "string", description: "One line stating WHICH experience the delegate is armed to record. Required: an authorization record without a stated purpose cannot be read back later, so it is refused rather than defaulted" },
          ttl_ms: { type: "number", description: "Optional grant lifetime in milliseconds; defaults to 900000 (15 min) and is clamped to 3600000 (1 h). The grant binds ONE child session and is spent whether it writes or not" },
          max_writes: { type: "number", description: "Optional write quota for the armed child session (1 or 2; defaults to 2)" },
          evidence: {
            type: "object",
            description: "Optional material for the authorized experience recorder (lightweight { summary, files, retire_targets } or structured reproduction).",
            properties: {
              summary: { type: "string", description: "Short summary of the verified pitfall or workaround" },
              files: { type: "array", items: { type: "string" }, description: "Relevant file paths observed during troubleshooting" },
              retire_targets: { type: "array", items: { type: "string" }, description: "Optional explicit Pitfall object_uids (or 8-hex ids) approved for soft retirement" },
              failure_output: { type: "string", description: "A literal excerpt from the observed failure output" },
              reproduction: {
                type: "object",
                properties: {
                  locator: { type: "string", description: "A reproducible reference, such as a file and line, test name, command context, or run ID" },
                  steps: { type: "array", items: { type: "string" }, description: "The actual ordered steps that reproduce the failure" }
                },
                required: ["locator", "steps"],
                additionalProperties: false
              },
              verification: {
                type: "object",
                properties: {
                  method: { type: "string", description: "The specific test, command, or check run to validate the fix or workaround" },
                  result: { type: "string", description: "The observed verification result" }
                },
                required: ["method", "result"],
                additionalProperties: false
              }
            },
            additionalProperties: false
          }
        },
        required: ["purpose"],
        additionalProperties: false
      };
    default:
      return { type: "object", properties: {}, additionalProperties: false };
  }
}

export function toolDescriptorFor(operationKey, operation, handler) {
  return defineTool({
    name: operation.toolName,
    description: operation.summary,
    parameters: toParameterSpec(parameterSchemaFor(operationKey)),
    timeoutMs: 30000,
    async execute(args, exec) {
      try {
        const result = await handler(args, exec);
        return { envelope: JSON.parse(JSON.stringify(result)) };
      } catch (error) {
        return {
          envelope: envelope(operationKey, "execution_error", {
            result: null,
            scope: { requested: null, completed: [], not_completed: [operationKey] },
            sources: [],
            gaps: [String(error?.message ?? error)],
            verification: { checks: [], passed: false },
            follow_up: []
          })
        };
      }
    },
    output: {
      schema: OUTPUT_SCHEMA,
      render: (args, value) => renderEnvelope(operationKey, value)
    }
  });
}

export function registerPitfallTools(ctx, deps, { surface = "root" } = {}) {
  const handlers = {
    "pitfall-list-objects": (args, exec) => executeListObject(args, exec, deps),
    "pitfall-write-object": (args, exec) => executeWriteObject(args, exec, deps),
    "pitfall-arm-delegate": (args, exec) => executeArmDelegate(args, exec, deps),
  };
  const disposers = [];
  for (const [operationKey, operation] of Object.entries(OPERATIONS)) {
    if (surface === "child" && operation.rootOnly === true) continue;
    if (operation.writeShaped === true) registerWriteShapedTool(operation.toolName);
    disposers.push(ctx.tools.register(toolDescriptorFor(operationKey, operation, handlers[operationKey])));
  }
  return () => {
    for (const dispose of disposers) {
      try { dispose(); } catch {   }
    }
  };
}

export { OPERATIONS };
