
import {
  createIntentObject,
  readIntentObject,
  updateIntentObject,
  listIntentObjects,
  resolveIntentObjectUid,
  resolveRefsTargets,
  INTENT_REMOVABLE_FIELDS,
} from "./intent-writer.js";
import { defineTool } from "./define-tool.js";
import { toParameterSpec } from "./parameter-spec-adapter.js";
import { currentRouteValues } from "./session-signature.js";
import { FRONTMATTER_AFTER_DESCRIPTION, normalizeFrontmatterAfter } from "./after-integrity.js";
import { authoritativeSignature } from "./signature-channel.js";
import { resolveGovernanceScope } from "./governance-scope.js";
import { join } from "node:path";
import { registerWriteShapedTool } from "./host-seams.js";
import { objectRef, objectRefOf, resolveObjectUidArg, OBJECT_UID_ALIAS_SCHEMA_PROPERTIES, shortUid } from "./object-reference.js";

const OPERATIONS = {
  "intent-list-objects": {
    toolName: "ldvh_intent_list",
    summary: "Enumerate Intent fact objects (title/question/status/refs/priority/file/fingerprint); open-only by default. Read full content with read_file.",
    effect: "read"
  },
  "intent-write-object": {
    toolName: "ldvh_intent_write",
    writeShaped: true,
    awaitsHumanDecision: true,
    summary: "Controlled write of Intent fact objects: create and CAS update with change_log. In Hook-gated main chats (Antigravity / DSH), present the proposal in conversation body and call directly to trigger Human Gate without custom ask_question; in non-hook hosts (Codex), confirm in chat then pass human_confirmed=true.",
    effect: "may_change_state"
  }
};

const FACT_SOURCE_ROOT_DIR = "ldvh-base";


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
    return envelope("intent-list-objects", "unavailable", {
      result: null,
      scope: { requested: "list", completed: [], not_completed: ["list"] },
      sources: [],
      gaps: [`governance state is ${governed.scope.state}: fact-object discovery serves governed sessions only`],
      verification: { checks: ["governance-scope"], passed: false },
      follow_up: []
    });
  }
  const includeTerminal = args?.status === "all";
  const limit = typeof args?.limit === "number" && Number.isInteger(args.limit) && args.limit > 0 ? args.limit : 200;
  const keyword = args?.keyword === undefined ? null : args.keyword;
  const priorities = args?.priorities === undefined ? null : args.priorities;
  const factSourceRoot = join(governed.project.path, FACT_SOURCE_ROOT_DIR);
  const listed = await listIntentObjects({ factSourceRoot, includeTerminal, limit, keyword, priorities });
  if (!listed.ok) {
    return envelope("intent-list-objects", "unavailable", {
      result: null,
      scope: { requested: "list", completed: [], not_completed: ["list"] },
      sources: [{ kind: "fact-object", path: join(factSourceRoot, "intents") }],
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
  const appliedFilters = [];
  if (value.filters.keyword !== null) appliedFilters.push(`keyword=${JSON.stringify(value.filters.keyword)}`);
  if (value.filters.priorities !== null) appliedFilters.push(`priorities=${value.filters.priorities.join("/")}`);
  if (appliedFilters.length > 0) {
    gaps.push(
      `result is narrowed by ${appliedFilters.join(" · ")} — this is the filtered hit set, not the whole Intent collection; ` +
        `a zero or short list does not mean no such direction exists elsewhere (re-run without the narrowing to compare)`,
    );
  }
  return envelope("intent-list-objects", value.complete ? "completed" : "partial", {
    result: {
      count: value.items.length,
      total: value.complete ? value.items.length : value.total,
      filter: includeTerminal ? "all" : "open",
      filters: {
        keyword: value.filters.keyword,
        priorities: value.filters.priorities,
      },
      items: value.items,
    },
    scope: {
      requested: "list",
      completed: value.complete ? ["list"] : [`first ${value.items.length} of ${value.total}`],
      not_completed: value.complete ? [] : [`${value.total - value.items.length} objects beyond the limit`],
    },
    sources: [{ kind: "fact-object", path: join(factSourceRoot, "intents") }],
    gaps,
    verification: { checks: ["directory-scan", "frontmatter-parse"], passed: gaps.length === 0 },
    follow_up: [
      "dedup is a semantic comparison over title/question — performed by the AI on this projection",
      "read the full file with read_file using each item's file path",
    ]
  });
}

function intentCreateReport(draft, dedupResult) {
  const lines = [];
  lines.push(`查重结论：${String(dedupResult).trim()}`);
  if (typeof draft.question === "string" && draft.question.trim().length > 0) lines.push(`调查问题：${draft.question.trim()}`);
  if (typeof draft.scope_boundary === "string" && draft.scope_boundary.trim().length > 0) lines.push(`调查边界：${draft.scope_boundary.trim()}`);
  return lines.join("\n\n");
}

function intentTerminalReport(frontmatterAfter, resolveTargetType) {
  const lines = [];
  lines.push(`拟转状态：${String(frontmatterAfter?.status ?? "").trim() || "（缺失）"}`);
  const disposition = typeof frontmatterAfter?.disposition === "string" ? frontmatterAfter.disposition.trim() : "";
  lines.push(`disposition：${disposition.length > 0 ? disposition : "（缺失）"}`);
  const relations = Array.isArray(frontmatterAfter?.relations) ? frontmatterAfter.relations : [];
  if (relations.length > 0) {
    const targets = relations
      .map((r) => {
        const uid = typeof r?.target?.object_uid === "string" ? r.target.object_uid : "";
        const type = typeof uid === "string" && uid.length > 0 && typeof resolveTargetType === "function"
          ? resolveTargetType(uid)
          : undefined;
        const ref = objectRef({ object_uid: uid, fact_type_key: type });
        return `${String(r?.relation_key ?? "?")} → ${ref || (uid.length > 0 ? shortUid(uid) : "?")}`;
      })
      .join("；");
    lines.push(`关系目标：${targets}`);
  }
  return lines.join("\n\n");
}

async function requestIntentGate(deps, exec, { action, objectTitle, summary, humanConfirmed = false }) {
  const gate = deps?.hostSeams;
  if (gate === undefined || typeof gate.requestIntentConsent !== "function") {
    return {
      ok: false,
      envelope: envelope("intent-write-object", "unavailable", {
        result: null,
        scope: { requested: action, completed: [], not_completed: [action] },
        sources: [],
        gaps: ["ctx.userQuestions.ask is not wired into this composition, so the 20 §16 Human Gate "
          + "cannot be obtained. 20 §13/§16 require an explicit Human confirmation before this action; "
          + "REPORT TO HUMAN — an unconfirmed write must not silently become a stable fact."],
        verification: { checks: ["governance-scope", "human-confirmation"], passed: false },
        follow_up: ["human must confirm this Intent action through a session that provides an answerer, then retry"]
      })
    };
  }
  const consent = await gate.requestIntentConsent({
    action,
    objectTitle,
    summary,
    humanConfirmed,
    agent: exec?.agent,
    signal: exec?.signal,
  });
  if (consent?.granted === true) return { ok: true };
  return {
    ok: false,
    envelope: envelope("intent-write-object", "rejected", {
      result: null,
      scope: { requested: action, completed: [], not_completed: [action] },
      sources: [],
      gaps: [`20 §16 requires an explicit Human confirmation for this action: ${consent?.reason ?? "no confirmation obtained"}`],
      verification: { checks: ["governance-scope", "human-confirmation"], passed: false },
      follow_up: consent?.fallback_available === true
        ? ["先在对话正文完整呈报上述内容（查重结论、核心问题、停止边界或终态去向），取得 Human 明确文字同意后，携带 human_confirmed=true 重试"]
        : ["obtain the Human's explicit confirmation, then retry — do not proceed on an assumed consent"]
    })
  };
}

async function intentBoundaryDelta({ factSourceRoot, objectUid, frontmatterAfter }) {
  const before = await readIntentObject({ factSourceRoot, objectUid });
  if (!before.ok) return null;
  const prev = before.value.frontmatter;
  const pick = (fm, key) => (typeof fm?.[key] === "string" ? fm[key] : null);
  const changed = [];
  for (const field of ["question", "scope_boundary"]) {
    const from = pick(prev, field);
    const to = pick(frontmatterAfter, field);
    if (from !== to) changed.push({ field, before: from, after: to });
  }
  return changed.length === 0 ? null : changed;
}

async function executeWriteObject(args, exec, deps) {
  const action = args?.action;
  if (action !== "create" && action !== "update") {
    return invalidRequest("intent-write-object", `action must be create|update; got ${JSON.stringify(action)}`, action ?? null);
  }
  const governed = await governedProject(deps.dshHomePath, exec);
  if (!governed.ok) {
    return envelope("intent-write-object", "unavailable", {
      result: null,
      scope: { requested: action, completed: [], not_completed: [action] },
      sources: [],
      gaps: [`governance state is ${governed.scope.state}: controlled writes serve governed projects only`],
      verification: { checks: ["governance-scope"], passed: false },
      follow_up: []
    });
  }
  const factSourceRoot = join(governed.project.path, FACT_SOURCE_ROOT_DIR);
  const sig = await signatureFor(deps, exec);
  if (!sig.ok) {
    return envelope("intent-write-object", "unavailable", {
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
      return invalidRequest("intent-write-object", "frontmatter_draft (object) and body_markdown (markdown starting with '## 当前理解') are required for action=create", "create");
    }
    const dedupResult = args?.dedup_result;
    if (typeof dedupResult !== "string" || dedupResult.trim().length === 0) {
      return invalidRequest("intent-write-object", "dedup_result is required for action=create (20 §6.2/§17.7): state the semantic dedup conclusion against existing open and terminal Intents (e.g. \"no same-topic Intent found\" / \"overlaps <uid> but is a distinct direction\"). Dedup is not mechanically decidable — the conclusion stays with you, but an unrecorded one is a Stop Condition.", "create");
    }
    const dry = await createIntentObject({
      factSourceRoot,
      frontmatterDraft: draft,
      bodyMarkdown,
      sessionSignature: sig.ok ? sig.value : null,
      dryRun: true,
    });
    if (!dry.ok) {
      return writeRejected("intent-write-object", dry, factSourceRoot);
    }
    const humanConfirmed = args?.human_confirmed === true || exec?.agent?.session?.header?.explicitHumanConfirmed === true;
    const consent = await requestIntentGate(deps, exec, {
      action: "create",
      objectTitle: typeof draft.title === "string" ? draft.title : null,
      summary: intentCreateReport(draft, dedupResult),
      humanConfirmed,
    });
    if (!consent.ok) return consent.envelope;
    const created = await createIntentObject({
      factSourceRoot,
      frontmatterDraft: draft,
      bodyMarkdown,
      sessionSignature: sig.ok ? sig.value : null,
    });
    if (!created.ok) {
      return writeRejected("intent-write-object", created, factSourceRoot);
    }
    const readBack = await readIntentObject({ factSourceRoot, objectUid: created.value.object_uid });
    if (!readBack.ok || readBack.value.fingerprint !== created.value.fingerprint) {
      return envelope("intent-write-object", "partial", {
        result: { object_uid: created.value.object_uid, file: created.value.file, fingerprint: created.value.fingerprint, read_back: "failed" },
        scope: { requested: "create", completed: ["create"], not_completed: ["read-back"], residual_risks: ["write landed but is unverified — file state unknown until re-read"] },
        sources: [{ kind: "fact-object", path: created.value.file }],
        gaps: [`created but read-back failed: ${readBack.ok ? "fingerprint mismatch" : readBack.error.message}`],
        verification: { checks: ["create"], passed: false },
        follow_up: ["STOP further writes and success claims (03 §9.4 item 7); re-read and verify the file state before anything else"]
      });
    }
    return envelope("intent-write-object", "completed", {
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
      verification: { checks: ["frontmatter-closed-set", "question-single-sentence", "body-structure", "carrier-coherence", "refs-resolution", "atomic-write", "read-back"], passed: true },
      follow_up: ["the object is created and read back; committing it to Git goes through the controlled-commit contract (specs/06)"]
    });
  }

  const objectUidInput = resolveObjectUidArg(args);
  if (typeof objectUidInput !== "string" || objectUidInput.length === 0) {
    return invalidRequest("intent-write-object", "object_uid is required for action=update", "update");
  }
  const uidResolution = await resolveIntentObjectUid(factSourceRoot, objectUidInput, governed.project.id);
  if (!uidResolution.ok) {
    return writeRejected("intent-write-object", uidResolution, factSourceRoot);
  }
  const objectUid = uidResolution.objectUid;
  const expectedFingerprint = args?.expected_fingerprint;
  const frontmatterAfter = normalizeFrontmatterAfter(args?.frontmatter_after);
  const frontmatterRemovals = Array.isArray(args?.frontmatter_removals) ? args.frontmatter_removals : null;
  const bodyMarkdownAfter = args?.body_markdown_after;
  const changeSummary = args?.change_summary;
  if (typeof expectedFingerprint !== "string" || expectedFingerprint.length === 0) {
    return invalidRequest("intent-write-object", "expected_fingerprint is required for action=update (CAS baseline — from your last precise read)", "update");
  }
  if (frontmatterAfter === null) {
    return invalidRequest("intent-write-object", "frontmatter_after must be an object for action=update (omit or pass {} when no fields change)", "update");
  }
  if (typeof bodyMarkdownAfter !== "string" || bodyMarkdownAfter.length === 0) {
    return invalidRequest("intent-write-object", "body_markdown_after is required for action=update — the COMPLETE target body starting at \"## 当前理解\" (the H1 is generated from title); a partial body, or a body read back with its H1, is refused", "update");
  }
  if (typeof changeSummary !== "string" || changeSummary.length === 0) {
    return invalidRequest("intent-write-object", "change_summary (one short semantic summary for the change_log) is required for action=update", "update");
  }

  const requestedStatus = frontmatterAfter.status;
  const isTerminalTransition = requestedStatus === "implemented" || requestedStatus === "discarded";
  if (isTerminalTransition) {
    const before = await readIntentObject({ factSourceRoot, objectUid });
    if (!before.ok) return writeRejected("intent-write-object", before, factSourceRoot);
    if (before.value.fingerprint !== expectedFingerprint) {
      return writeRejected("intent-write-object", {
        ok: false,
        error: {
          code: "intent/cas_conflict",
          message: `fingerprint mismatch: expected ${expectedFingerprint}, actual ${before.value.fingerprint}`,
          details: {},
        },
      }, factSourceRoot);
    }
    const updateDry = await updateIntentObject({
      factSourceRoot,
      objectUid,
      expectedFingerprint,
      frontmatterAfter,
    frontmatterRemovals,
      bodyMarkdownAfter,
      changeSummary,
      sessionSignature: sig.ok ? sig.value : null,
      dryRun: true,
      currentProjectId: governed.project.id,
    });
    if (!updateDry.ok) {
      return writeRejected("intent-write-object", updateDry, factSourceRoot);
    }
    const wasTerminal = before.value.frontmatter.status !== "open";
    if (!wasTerminal) {
      const relationTargets = Array.isArray(frontmatterAfter?.relations) ? frontmatterAfter.relations : [];
      const relationLookup = relationTargets.length > 0
        ? await resolveRefsTargets(factSourceRoot, relationTargets)
        : null;
      const resolveTargetType = (uid) => relationLookup?.resolved?.get(uid)?.type;
      const humanConfirmed = args?.human_confirmed === true || exec?.agent?.session?.header?.explicitHumanConfirmed === true;
      const consent = await requestIntentGate(deps, exec, {
        action: "terminal",
        objectTitle: before.value.frontmatter.title ?? null,
        summary: intentTerminalReport(frontmatterAfter, resolveTargetType),
        humanConfirmed,
      });
      if (!consent.ok) return consent.envelope;
    }
  }

  const boundaryDelta = await intentBoundaryDelta({ factSourceRoot, objectUid, frontmatterAfter });

  const updated = await updateIntentObject({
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
    return writeRejected("intent-write-object", updated, factSourceRoot);
  }
  const readBack = await readIntentObject({ factSourceRoot, objectUid });
  if (!readBack.ok || readBack.value.fingerprint !== updated.value.fingerprint) {
    return envelope("intent-write-object", "partial", {
      result: { object_uid: objectUid, fingerprint: updated.value.fingerprint, read_back: "failed" },
      scope: { requested: "update", completed: ["update"], not_completed: ["read-back"], residual_risks: ["write landed but is unverified — file state unknown until re-read"] },
      sources: [{ kind: "fact-object", path: join(factSourceRoot, "intents") }],
      gaps: [`updated but read-back failed: ${readBack.ok ? "fingerprint mismatch" : readBack.error.message}`],
      verification: { checks: ["update"], passed: false },
      follow_up: ["STOP further writes and success claims (03 §9.7); re-read the object before anything else"]
    });
  }
  return envelope("intent-write-object", "completed", {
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
    ...boundaryDelta === null
      ? {}
      : {
          boundary_delta: boundaryDelta,
          boundary_delta_note: "20 §13/§16 大改项为 09 §6 弱约束：本字段交还 question/scope_boundary 的现值与拟改值对照供 Human 判断，不构成该 Human Gate 已取得的证据，也不由机械验证。"
        },
    gaps: sig.ok ? [] : [`change_log entry carries no provider/model: ${sig.reason}`],
    verification: { checks: ["cas-baseline", "frontmatter-closed-set", "question-single-sentence", "body-structure", "carrier-coherence", "refs-resolution", "relations-contract", "terminal-state-guard", "atomic-write", "read-back"], passed: true },
    follow_up: ["use the NEW fingerprint from this result for the next update; committing goes through the controlled-commit contract (specs/06)"]
  });
}

function writeRejected(operationKey, failureResult, factSourceRoot) {
  const code = failureResult.error.code;
  const mechanicalCodes = new Set([
    "intent/frontmatter_invalid", "intent/body_invalid", "intent/coherence_invalid",
    "intent/relations_invalid", "intent/relation_target_unresolvable", "intent/refs_unresolvable",
    "intent/initial_state_violation", "intent/status_transition_invalid", "intent/status_terminal",
    "intent/cas_conflict", "intent/change_summary_required", "intent/invalid_uid",
    "intent/candidate_changed", "intent/candidate_fingerprint_required", "intent/dedup_result_required",
    "invalid_request",
  ]);
  const outcome = mechanicalCodes.has(code) ? "rejected" : "unavailable";
  const issues = Array.isArray(failureResult.error.details?.issues) ? failureResult.error.details.issues : [];
  return envelope(operationKey, outcome, {
    result: null,
    scope: { requested: "write", completed: [], not_completed: ["write"] },
    sources: [{ kind: "fact-object", path: join(factSourceRoot, "intents") }],
    gaps: [`${code}: ${failureResult.error.message}`, ...issues],
    verification: { checks: [], passed: false },
    follow_up: code === "intent/cas_conflict"
      ? ["re-read the object (intent-read-object), reconcile the concurrent change, and retry with the fresh fingerprint"]
      : code === "intent/status_terminal"
        ? ["terminal intents do NOT change status (20 §9.2: 终态不可重开), but their content stays correctable — fix a wrong or over-long terminal record in place with a correction; for later unresolved info create a NEW open Intent and reference the old uid in its summary/change_log"]
        : ["fix the reported mechanical issues and retry; zero write has occurred"]
  });
}


function text(body) {
  return [{ type: "text", text: body }];
}

function renderEnvelope(operationKey, value) {
  const env = value?.envelope ?? {};
  const lines = [`LDVH ${env.operation_key ?? operationKey}: ${env.outcome ?? "unknown"}`];
  const result = env.result;
  if (result?.object_uid !== undefined) lines.push(`object: ${objectRef({ object_uid: result.object_uid, fact_type_key: result.fact_type_key ?? "intent" })}`);
  if (result?.title !== undefined) lines.push(`title: ${result.title}`);
  if (result?.status !== undefined) lines.push(`status: ${result.status}`);
  if (Array.isArray(result?.refs) && result.refs.length > 0) {
    lines.push(`refs: ${result.refs.map((r) => {
      if (r === null || typeof r !== "object") return JSON.stringify(r);
      const ref = objectRef(r, { withTitle: typeof r.title === "string" });
      return ref || (typeof r.object_uid === "string" ? shortUid(r.object_uid) : JSON.stringify(r));
    }).join(", ")}`);
  }
  if (result?.question !== undefined) lines.push(`question: ${result.question}`);
  if (result?.fingerprint !== undefined) lines.push(`fingerprint: ${result.fingerprint}`);
  if (result?.body_valid !== undefined) lines.push(`body_valid: ${result.body_valid}`);
  if (result?.mechanical_outcome !== undefined) lines.push(`mechanical_outcome: ${result.mechanical_outcome}`);
  if (result?.candidate_fingerprint !== undefined) lines.push(`candidate_fingerprint: ${result.candidate_fingerprint}`);
  if (result?.error_code !== undefined) lines.push(`error_code: ${result.error_code}`);
  if (result?.read_back?.ok !== undefined) lines.push(`read_back: ${result.read_back.ok ? "ok" : "FAILED"}`);
  if (result?.actual_ref !== undefined) lines.push(`file: ${result.actual_ref}`);
  if (result?.count !== undefined) lines.push(`count: ${result.count}${result.total !== undefined && result.total !== result.count ? ` (of ${result.total})` : ""}`);
  if (Array.isArray(result?.items)) {
    for (const item of result.items) {
      const hit = typeof item.hitReason === "string" && item.hitReason !== "" ? ` 〔${item.hitReason}〕` : "";
      lines.push(`- ${objectRef(item)} [${item.status}]${item.priority ? ` ${item.priority}` : ""} ${item.title}${hit}${Array.isArray(item.refs) && item.refs.length > 0 ? ` → ${item.refs.map((r) => (r !== null && typeof r === "object" ? objectRef(r) || shortUid(r.object_uid) : String(r))).join(", ")}` : ""}`);
    }
  }
  if (Array.isArray(result?.changes)) for (const change of result.changes) lines.push(`change: ${change.change} ${objectRefOf(change.object_uid, change.fact_type_key ?? "intent")}`);
  for (const gap of env.gaps ?? []) lines.push(`gap: ${typeof gap === "string" ? gap : JSON.stringify(gap)}`);
  const warnings = Array.isArray(env.result?.warnings) ? env.result.warnings : (Array.isArray(env.warnings) ? env.warnings : []);
  for (const w of warnings) lines.push(`warning: ${typeof w === "string" ? w : JSON.stringify(w)}`);
  for (const next of env.follow_up ?? []) lines.push(`follow_up: ${typeof next === "string" ? next : JSON.stringify(next)}`);
  return text(lines.join("\n"));
}

const OUTPUT_SCHEMA = { type: "object", additionalProperties: true };

function parameterSchemaFor(operationKey) {
  const evolutionEntry = {
    type: "object",
    properties: {
      at: { type: "string", description: "when the pivot happened" },
      summary: { type: "string", description: "what changed and its impact" }
    },
    required: ["at", "summary"],
    additionalProperties: false
  };
  const relationEntry = {
    type: "object",
    properties: {
      relation_key: { type: "string", enum: ["merged-into", "split-into"] },
      target: { type: "object", properties: { object_uid: { type: "string" } }, required: ["object_uid"], additionalProperties: false }
    },
    required: ["relation_key", "target"],
    additionalProperties: false
  };
  const refsEntry = {
    type: "object",
    properties: { object_uid: { type: "string", description: "canonical object_uid of an existing same-project fact object" } },
    required: ["object_uid"],
    additionalProperties: false
  };
  const intentFrontmatter = {
    type: "object",
    description: "AI-supplied type fields; Code assigns object_uid/fact_type_key/created_at/change_log and generates the H1 from title",
    properties: {
      title: { type: "string", description: "≤ 30 characters; candidate locating and Human scanning" },
      status: { type: "string", enum: ["open", "implemented", "discarded"], description: "create must be open; update may transition open→implemented/discarded. A terminal status does NOT change again (20 §9.2: 终态不可重开, 终态不可重开但内容可更正) — content correction is still allowed" },
      question: { type: "string", description: "single readable sentence (at most one terminal 。？！ ending the string); must appear verbatim in the 调查问题 body section (carrier coherence, 20 §14.1; frontmatter is the single authoritative text — the body only expands it)" },
      scope_boundary: { type: "string", description: "when to stop (boundary, not goal achievement); must appear verbatim in the 调查边界 body section (carrier coherence, 20 §14.1; frontmatter is the single authoritative text — the body only expands it)" },
      purpose: { type: "string", description: "why this is worth keeping + the follow-up direction" },
      summary: { type: "string", description: "complete current semantic snapshot — what this thread currently knows and how to judge it. Index/summary layer: the body 当前理解 section expands it and need NOT repeat it verbatim (02 §7.1, Human 2026-11-10)" },
      evolution: { type: "array", items: evolutionEntry, description: "substantive-pivot log (cap 20); when non-empty the body must carry a 演变 H2 section" },
      refs: { type: "array", items: refsEntry, description: "related fact objects (03 §7.2 关联引用型, 20 §8): any type; target status is NOT checked (an association survives the target closing); every target must resolve to an existing, readable, same-project object_uid or the write is rejected; cap 10; state-neutral; omit when none. Surfaced on the F1 list card for Human scanning." },
      priority: { type: "string", enum: ["P0", "P1", "P2", "P3"], description: "suspension ordering tier (20 §8): closed set P0–P3; REQUIRED when status=open (AI proposes an initial tier, Human may adjust), terminal must omit it" },
      disposition: { type: "string", description: "terminal destination and scope; required iff status is implemented/discarded, forbidden while open" },
      relations: { type: "array", items: relationEntry, description: "merged-into (cardinality 1) / split-into (1..n); only on discarded, targets must be existing open intents (20 §11)" },
      change_summary: { type: "string", description: "one-line summary for the initial change_log entry" }
    },
    required: ["title", "question", "scope_boundary", "purpose", "summary"],
    additionalProperties: false
  };
  switch (operationKey) {
    case "intent-list-objects":
      return {
        type: "object",
        properties: {
          status: { type: "string", enum: ["open", "all"], description: "open = default (ordinary unresolved candidates only, 20 §12); all = include implemented/discarded for historical tracing" },
          keyword: { type: "string", description: "literal case-insensitive substring over title and question (the two semantic inputs 20 §6.2 names for dedup). Substring only — whether two Intents are the same question stays a semantic judgement by the AI, never a mechanical verdict (02 §9 第 4 项 / 02:262: Code must not use similarity, embedding or keyword weights to adjudicate relevance)" },
          priorities: { type: "array", items: { type: "string", enum: ["P0", "P1", "P2", "P3"] }, description: "keep only Intents whose declared priority is among these (20 §8). Untiered Intents are never inferred into a tier, so they do not match any priority filter (20 §8: 排序缺失者排末位、不推定档位)" },
          limit: { type: "number", description: "max items returned (default 200; exceeding the cap returns a partial page with the true total — never a silent truncation, 03 §8.1). The cap applies AFTER filtering, and total is the filtered hit count" }
        },
        additionalProperties: false
      };
    case "intent-write-object":
      return {
        type: "object",
        properties: {
          action: { type: "string", enum: ["create", "update"] },
          dedup_result: { type: "string", description: "create (required): the semantic dedup conclusion against existing open and terminal Intents (20 §6.2/§17.7 — 03 §8.2 forbids a mechanical similarity verdict, so the conclusion stays with you, but it is required and is presented to the Human at the 20 §16 Gate). An unrecorded dedup is a Stop Condition." },
          frontmatter_draft: intentFrontmatter,
          body_markdown: { type: "string", description: "create: the body markdown starting with '## 当前理解' (H2 sections 当前理解/调查问题/调查边界, plus 演变 iff evolution non-empty; the H1 is generated from title)" },
          object_uid: { type: "string", description: "update target: canonical UUIDv4, <type>-<uuid>, <type>-<8hex>, <projectId>@…, or a bare 8-hex id resolved within this type; a cross-project prefix is rejected" },
          ...OBJECT_UID_ALIAS_SCHEMA_PROPERTIES,
          expected_fingerprint: { type: "string", description: "update: CAS baseline fingerprint from your last precise read" },
          frontmatter_after: (() => { const { required: _r, ...rest } = intentFrontmatter; return { ...rest, description: FRONTMATTER_AFTER_DESCRIPTION }; })(),
          frontmatter_removals: { type: "array", description: `update: explicit deletion declarations (specs/02 §10.5: 未在通道内重述即继承基线；显式删除只经本通道声明). The accepted field names are NOT restated here — this enum is computed from the writer's own allow-list (INTENT_REMOVABLE_FIELDS for update: ${[...INTENT_REMOVABLE_FIELDS].join("/")}), so the schema and the writer cannot drift apart. Naming a field the writer does not accept is refused with zero writes; naming an absent field is a no-op (02 §10.5).`, items: { type: "string", enum: [...INTENT_REMOVABLE_FIELDS] } },
          body_markdown_after: { type: "string", description: "update: the complete target body markdown (same shape as body_markdown)" },
          change_summary: { type: "string", description: "update: one short semantic summary for the change_log entry" },
          human_confirmed: { type: "boolean", description: "可选：在侧边聊天或无交互弹窗的会话中，先在对话正文完整呈报依据并取得 Human 明确文字同意后传 true；正常主对话仍走宿主标准确认弹窗，不凭此字段绕过。" }
        },
        required: ["action"],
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
    ...operation.awaitsHumanDecision === true ? {} : { timeoutMs: 30000 },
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

export function registerIntentTools(ctx, deps) {
  const handlers = {
    "intent-list-objects": (args, exec) => executeListObject(args, exec, deps),
    "intent-write-object": (args, exec) => executeWriteObject(args, exec, deps),
  };
  const disposers = [];
  for (const [operationKey, operation] of Object.entries(OPERATIONS)) {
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

export { renderEnvelope as renderEnvelopeForTest };
