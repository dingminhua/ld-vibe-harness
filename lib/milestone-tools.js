
import {
  createMilestoneObject,
  precheckMilestoneCreate,
  readMilestoneObject,
  updateMilestoneObject,
  resolveMilestoneObjectUid,
  listMilestoneObjects,
} from "./milestone-writer.js";
import { defineTool } from "./define-tool.js";
import { toParameterSpec } from "./parameter-spec-adapter.js";
import { objectRefOf } from "./object-reference.js";
import { currentRouteValues } from "./session-signature.js";
import { FRONTMATTER_AFTER_DESCRIPTION, FRONTMATTER_REMOVALS_DESCRIPTION } from "./after-integrity.js";
import { authoritativeSignature } from "./signature-channel.js";
import { resolveGovernanceScope } from "./governance-scope.js";
import { join } from "node:path";
import { registerWriteShapedTool } from "./host-seams.js";
import {
  PROGRESSIVE_READ_SCHEMA_PROPERTIES,
  applyProgressiveRead,
  parseProgressiveReadOptions,
} from "./progressive-read.js";

const OPERATIONS = {
  "milestone-read-object": {
    toolName: "ldvh_milestone_read",
    summary: "Precise read of one Milestone fact object by object_uid: frontmatter, body, mechanical issues and file fingerprint (specs/02 §9.2, specs/28 §13)",
    effect: "read"
  },
  "milestone-list-objects": {
    toolName: "ldvh_milestone_list",
    summary: "Enumerate Milestone fact objects (F0/F1 discovery): order/title/status/criterion projection for the governed project; active-only by default; ordered by the optional `order` field, then created_at — never by identifier (specs/28 §12.4)",
    effect: "read"
  },
  "milestone-precheck-create": {
    toolName: "ldvh_milestone_precheck_create",
    summary: "只读机械预检一份 Milestone 创建候选：对候选 frontmatter_draft 与 body_markdown 跑**与受控创建完全相同的校验器**，返回 passed/failed/unverifiable、逐条 issues 与候选内容指纹；不落盘、不分配标识（specs/28 §13 提请前机械预检；与 devlog-precheck-create 同形——同一 validator 的两个入口）",
    effect: "read"
  },
  "milestone-write-object": {
    toolName: "ldvh_milestone_write",
    writeShaped: true,
    summary: "Controlled write of Milestone fact objects: create (after Human-confirmed proposal; requires a resolvable parent goal) and CAS update with change_log; `order` is freely adjustable, `object_uid` is not (28 §8), active→achieved and active→retired are terminal (specs/02 §10, specs/28 §13)",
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


async function executeReadObject(args, exec, deps) {
  const opts = parseProgressiveReadOptions(args);
  if (!opts.ok) {
    return invalidRequest("milestone-read-object", opts.message, args?.object_uid ?? null);
  }
  const governed = await governedProject(deps.dshHomePath, exec);
  if (!governed.ok) {
    return envelope("milestone-read-object", "unavailable", {
      result: null,
      scope: { requested: args?.object_uid ?? null, completed: [], not_completed: [args?.object_uid ?? "milestone-read-object"] },
      sources: [],
      gaps: [`governance state is ${governed.scope.state}: fact-object reads serve governed sessions only`],
      verification: { checks: ["governance-scope"], passed: false },
      follow_up: []
    });
  }
  const objectUid = args?.object_uid;
  if (typeof objectUid !== "string" || objectUid.length === 0) {
    return invalidRequest("milestone-read-object", "object_uid is required", null);
  }
  const factSourceRoot = join(governed.project.path, FACT_SOURCE_ROOT_DIR);
  const read = await readMilestoneObject({ factSourceRoot, objectUid, currentProjectId: governed.project.id });
  if (!read.ok) {
    const rejectedCodes = new Set(["milestone/invalid_uid", "milestone/not_found"]);
    const outcome = rejectedCodes.has(read.error.code) ? "rejected" : "unavailable";
    return envelope("milestone-read-object", outcome, {
      result: null,
      scope: { requested: objectUid, completed: [], not_completed: [objectUid] },
      sources: [{ kind: "fact-object", path: join(factSourceRoot, "milestones") }],
      gaps: [`${read.error.code}: ${read.error.message}`],
      verification: { checks: ["precise-read"], passed: false },
      follow_up: []
    });
  }
  const value = read.value;
  const fm = value.frontmatter;

  const servesLookup = await deriveServingObjects(factSourceRoot, value.object_uid);
  const prog = await applyProgressiveRead({
    filePath: value.file,
    body: value.body,
    includeBody: opts.includeBody,
    sections: opts.sections,
  });

  return envelope("milestone-read-object", prog.isPartial ? "partial" : "completed", {
    result: {
      object_uid: value.object_uid,
      file: value.file,
      fingerprint: value.fingerprint,
      title: typeof fm.title === "string" ? fm.title : undefined,
      order: typeof fm.order === "number" ? fm.order : undefined,
      parent_goal: fm.parent_goal,
      status: fm.status,
      criterion: fm.criterion,
      criterion_kind: fm.criterion_kind,
      alignment: fm.alignment,
      disposition: typeof fm.disposition === "string" ? fm.disposition : undefined,
      body_valid: value.body_valid,
      mechanical_issues: value.mechanical_issues,
      frontmatter: fm,
      ...(prog.body_omitted ? {} : { body: prog.body }),
      headings: prog.headings,
      line_basis: prog.line_basis,
      body_bytes: prog.body_bytes,
      ...(prog.body_omitted ? { body_omitted: true } : {}),
      ...(prog.body_partial ? { body_partial: true, matched_sections: prog.matched_sections, missing_sections: prog.missing_sections } : {}),
      serving_objects: servesLookup.items,
      serving_objects_unresolved: servesLookup.items.length === 0,
    },
    scope: {
      requested: objectUid,
      completed: [objectUid],
      not_completed: [
        ...(value.body_valid ? [] : ["body-structure (mechanical issues present — see mechanical_issues)"]),
        ...prog.not_completed,
      ],
    },
    sources: [{ kind: "fact-object", path: value.file, content_fingerprint: value.fingerprint }],
    gaps: [
      ...value.mechanical_issues,
      ...servesLookup.gaps,
      ...prog.gaps,
      ...(servesLookup.items.length === 0
        ? ["serving-empty: 该里程碑名下暂无 serves 引用——既可能未拆解，也可能下游未声明，两种情形机械层不可区分（28 §8.1）"]
        : []),
    ],
    verification: { checks: ["frontmatter-parse", "body-structure", "closed-set", "serves-reverse-lookup"], passed: value.mechanical_issues.length === 0 },
    follow_up: prog.isPartial
      ? [
        "whether the criterion is really decidable and whether alignment really tracks the goal statement are AI/Human semantic judgements — NOT mechanical results (28 §15)",
        ...prog.follow_up,
      ]
      : [
        "whether the criterion is really decidable and whether alignment really tracks the goal statement are AI/Human semantic judgements — NOT mechanical results (28 §15)",
        "milestone-write-object action=update with the observed fingerprint when a controlled change is needed",
      ]
  });
}

async function deriveServingObjects(factSourceRoot, objectUid) {
  if (typeof objectUid !== "string" || objectUid.length === 0) return { items: [], gaps: [] };
  try {
    const { listIntentObjects } = await import("./intent-writer.js");
    const items = [];
    const gaps = [];

    const intents = await listIntentObjects({ factSourceRoot, includeTerminal: true, limit: 2000 });
    if (!intents.ok) {
      gaps.push(`serves-lookup(intent): ${intents.error?.code ?? "unknown"}: ${intents.error?.message ?? ""}`);
    } else {
      for (const item of intents.value.items ?? []) {
        if (item?.serves === objectUid) {
          items.push({ fact_type_key: "intent", object_uid: item.object_uid, title: item.title, status: item.status });
        }
      }
      if (intents.value.total > (intents.value.items ?? []).length) {
        gaps.push(`serves-lookup(intent) truncated: ${(intents.value.items ?? []).length} of ${intents.value.total} — the derived list may be incomplete`);
      }
    }
    return { items, gaps };
  } catch (error) {
    return { items: [], gaps: [`serves-lookup failed: ${String(error?.message ?? error)} — the empty result above is NOT evidence that nothing serves this milestone`] };
  }
}

async function executeListObject(args, exec, deps) {
  const governed = await governedProject(deps.dshHomePath, exec);
  if (!governed.ok) {
    return envelope("milestone-list-objects", "unavailable", {
      result: null,
      scope: { requested: "list", completed: [], not_completed: ["list"] },
      sources: [],
      gaps: [`governance state is ${governed.scope.state}: fact-object discovery serves governed sessions only`],
      verification: { checks: ["governance-scope"], passed: false },
      follow_up: []
    });
  }
  const wantAll = args?.status === "all";
  const factSourceRoot = join(governed.project.path, FACT_SOURCE_ROOT_DIR);
  const listed = await listMilestoneObjects({ factSourceRoot, status: wantAll ? "all" : "active", limit: args?.limit });
  if (!listed.ok) {
    return envelope("milestone-list-objects", "unavailable", {
      result: null,
      scope: { requested: "list", completed: [], not_completed: ["list"] },
      sources: [{ kind: "fact-object", path: join(factSourceRoot, "milestones") }],
      gaps: [`${listed.error.code}: ${listed.error.message}`],
      verification: { checks: ["directory-scan"], passed: false },
      follow_up: []
    });
  }
  const value = listed.value;
  const gaps = value.unreadable.map((entry) => `invalid carrier ${entry.file}: ${entry.reason}`);
  if (value.total > value.items.length) {
    gaps.push(`projection truncated at limit of ${value.items.length} of ${value.total} matching objects — narrow the filter or raise the limit; do not treat this page as the full set (02 §9.1)`);
  }
  return envelope("milestone-list-objects", gaps.length > 0 ? "partial" : "completed", {
    result: {
      count: value.items.length,
      total: value.total,
      filter: wantAll ? "all" : "active",
      items: value.items,
    },
    scope: { requested: "list", completed: ["list"], not_completed: [] },
    sources: [{ kind: "fact-object", path: join(factSourceRoot, "milestones") }],
    gaps,
    verification: { checks: ["directory-scan", "frontmatter-parse"], passed: gaps.length === 0 },
    follow_up: [
      "dedup (28 §6.2) is a semantic comparison over the criterion text — performed by the AI on this projection, never by the tool",
      "milestone-read-object for the F3 full content of any candidate",
    ]
  });
}

async function executePrecheckCreate(args, exec, deps) {
  const governed = await governedProject(deps.dshHomePath, exec);
  if (!governed.ok) {
    return envelope("milestone-precheck-create", "unavailable", {
      result: { mechanical_outcome: "unverifiable" },
      scope: { requested: "precheck", completed: [], not_completed: ["precheck"] },
      sources: [],
      gaps: [`governance state is ${governed.scope.state}: the precheck contract serves governed projects only`],
      verification: { checks: ["governance-scope"], passed: false },
      follow_up: []
    });
  }
  const draft = args?.frontmatter_draft;
  const bodyMarkdown = args?.body_markdown;
  if (typeof draft !== "object" || draft === null || typeof bodyMarkdown !== "string" || bodyMarkdown.length === 0) {
    return invalidRequest("milestone-precheck-create", "frontmatter_draft (object) and body_markdown are required for a create precheck", "precheck");
  }
  const factSourceRoot = join(governed.project.path, FACT_SOURCE_ROOT_DIR);
  const evaluated = await precheckMilestoneCreate({ factSourceRoot, frontmatterDraft: draft, bodyMarkdown });
  if (!evaluated.ok) {
    return envelope("milestone-precheck-create", "unavailable", {
      result: { mechanical_outcome: "unverifiable" },
      scope: { requested: "precheck", completed: [], not_completed: ["precheck"] },
      sources: [{ kind: "fact-object", path: join(factSourceRoot, "milestones") }],
      gaps: [`${evaluated.error.code}: ${evaluated.error.message}`],
      verification: { checks: ["precheck"], passed: false },
      follow_up: []
    });
  }
  const value = evaluated.value;
  return envelope(
    "milestone-precheck-create",
    value.mechanical_outcome === "unverifiable" ? "partial" : "completed",
    {
      result: value,
      scope: {
        requested: "precheck",
        completed: ["precheck"],
        not_completed: value.mechanical_outcome === "passed" ? [] : ["candidate has not passed the mechanical checks"],
      },
      sources: [{ kind: "fact-object", path: join(factSourceRoot, "milestones") }],
      gaps: [
        ...(value.error_code ? [`${value.error_code}: ${value.error_message}`] : []),
        ...(value.issues ?? []),
      ],
      verification: { checks: ["precheck", "candidate-fingerprint"], passed: value.mechanical_outcome === "passed" },
      follow_up: value.mechanical_outcome === "passed"
        ? ["pass the returned candidate_fingerprint to ldvh_milestone_write(action=create) as expected_candidate_fingerprint — the write refuses when the content changes in between"]
        : ["fix the reported issues and re-run the precheck; do not retry the write hoping for a different verdict (02 §10.1)"],
    },
  );
}

async function executeWriteObject(args, exec, deps) {
  const action = args?.action;
  if (action !== "create" && action !== "update") {
    return invalidRequest("milestone-write-object", `action must be create|update; got ${JSON.stringify(action)}`, action ?? null);
  }
  const governed = await governedProject(deps.dshHomePath, exec);
  if (!governed.ok) {
    return envelope("milestone-write-object", "unavailable", {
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
    return envelope("milestone-write-object", "unavailable", {
      result: null,
      scope: { requested: action, completed: [], not_completed: [action] },
      sources: [],
      gaps: [`authoritative signature unavailable (${sig.reason}): refusing to write an unsigned change_log entry (specs/09)`],
      verification: { checks: ["session-signature"], passed: false },
      follow_up: ["report to Human: this write cannot be signed, so it must not be recorded as a stable fact"]
    });
  }

  if (action === "create") {
    const draft = args?.frontmatter_draft;
    const bodyMarkdown = args?.body_markdown;
    if (typeof draft !== "object" || draft === null || typeof bodyMarkdown !== "string" || bodyMarkdown.length === 0) {
      return invalidRequest("milestone-write-object", "frontmatter_draft (object) and body_markdown (markdown starting with '## 达成条件') are required for action=create", "create");
    }
    const expectedFingerprint = typeof args?.expected_candidate_fingerprint === "string"
      && args.expected_candidate_fingerprint.length > 0
      ? args.expected_candidate_fingerprint
      : null;
    if (expectedFingerprint === null) {
      return writeRejected("milestone-write-object", {
        ok: false,
        error: {
          code: "milestone/candidate_fingerprint_required",
          message: "expected_candidate_fingerprint is required for action=create (28 §13: 未携带该指纹的，按「同一性未确认」零写入) — "
            + "run ldvh_milestone_precheck_create on this candidate first and pass the candidate_fingerprint it returns",
          details: {},
        },
      }, factSourceRoot, "create");
    }
    const created = await createMilestoneObject({
      factSourceRoot,
      frontmatterDraft: draft,
      bodyMarkdown,
      sessionSignature: sig.value,
      expectedCandidateFingerprint: expectedFingerprint,
    });
    if (!created.ok) {
      return writeRejected("milestone-write-object", created, factSourceRoot, "create");
    }
    const readBack = await readMilestoneObject({ factSourceRoot, objectUid: created.value.object_uid });
    return envelope("milestone-write-object", "completed", {
      result: {
        action: "create",
        object_uid: created.value.object_uid,
        file: created.value.file,
        fingerprint: created.value.fingerprint,
        precheck_fingerprint_bound: true,
        read_back: readBack.ok ? "ok" : `failed: ${readBack.error.message}`,
      },
      scope: {
        requested: "create",
        completed: ["create", "read-back"],
        not_completed: [],
      },
      sources: [{ kind: "fact-object", path: created.value.file, content_fingerprint: created.value.fingerprint }],
      gaps: readBack.ok ? [] : [readBack.error.message],
      verification: { checks: ["frontmatter-closed-set", "identity-uniqueness", "parent-goal-resolvable", "body-skeleton", "write-read-back"], passed: readBack.ok },
      follow_up: [
        "whether this milestone really serves the goal statement, and whether the criterion is truly decidable, are AI/Human semantic judgements (28 §15) — this write only proves the shape",
        "milestone-write-object action=update with the read-back fingerprint for further controlled change",
      ]
    });
  }

  const objectUidInput = args?.object_uid;
  if (typeof objectUidInput !== "string" || objectUidInput.length === 0) {
    return invalidRequest("milestone-write-object", "object_uid is required for action=update", "update");
  }
  const uidResolution = await resolveMilestoneObjectUid(factSourceRoot, objectUidInput, governed.project.id);
  if (!uidResolution.ok) {
    return writeRejected("milestone-write-object", uidResolution, factSourceRoot);
  }
  const objectUid = uidResolution.objectUid;
  const expectedFingerprint = args?.expected_fingerprint;
  const frontmatterAfter = args?.frontmatter_after;
  const frontmatterRemovals = Array.isArray(args?.frontmatter_removals) ? args.frontmatter_removals : null;
  const bodyMarkdownAfter = args?.body_markdown_after;
  const changeSummary = args?.change_summary;
  if (typeof expectedFingerprint !== "string" || expectedFingerprint.length === 0) {
    return invalidRequest("milestone-write-object", "expected_fingerprint is required for action=update (CAS baseline — from your last precise read)", "update");
  }
  if (frontmatterAfter === undefined || frontmatterAfter === null || typeof frontmatterAfter !== "object") {
    return invalidRequest("milestone-write-object", "frontmatter_after is required for action=update (an EMPTY OBJECT {} is legal and means 'no field changes')", "update");
  }
  if (typeof bodyMarkdownAfter !== "string" || bodyMarkdownAfter.length === 0) {
    return invalidRequest("milestone-write-object", "body_markdown_after is required for action=update — the COMPLETE target body starting at \"## 达成条件\" (the H1 is generated from title); a partial body, or a body read back with its H1, is refused", "update");
  }
  if (typeof changeSummary !== "string" || changeSummary.length === 0) {
    return invalidRequest("milestone-write-object", "change_summary is required for action=update (02 §10.5: exactly one change_log entry per actual modification)", "update");
  }
  const updated = await updateMilestoneObject({
    factSourceRoot,
    objectUid,
    expectedFingerprint,
    frontmatterAfter,
    frontmatterRemovals,
    bodyMarkdownAfter,
    changeSummary,
    sessionSignature: sig.value,
    currentProjectId: governed.project.id,
  });
  if (!updated.ok) {
    return writeRejected("milestone-write-object", updated, factSourceRoot, "update");
  }
  const readBack = await readMilestoneObject({ factSourceRoot, objectUid });
  return envelope("milestone-write-object", "completed", {
    result: {
      action: "update",
      transition: updated.value.transition,
      object_uid: updated.value.object_uid,
      file: updated.value.file,
      fingerprint: updated.value.fingerprint,
      read_back: readBack.ok ? "ok" : `failed: ${readBack.error.message}`,
      ...(Array.isArray(updated.value.warnings) && updated.value.warnings.length > 0
        ? { warnings: updated.value.warnings }
        : {})
    },
    scope: { requested: "update", completed: ["update", "read-back"], not_completed: [] },
    sources: [{ kind: "fact-object", path: updated.value.file, content_fingerprint: updated.value.fingerprint }],
    gaps: readBack.ok ? [] : [readBack.error.message],
    verification: { checks: ["cas-fingerprint", "transition-legality", "identity-frozen", "closed-set", "body-skeleton", "write-read-back"], passed: readBack.ok },
    follow_up: updated.value.transition === "achieve"
      ? "achieved is terminal (28 §9.2): the file is read-only afterwards; if the criterion later proves wrong, create a NEW milestone rather than reopening this one"
      : updated.value.transition === "retire"
        ? "retired is terminal (28 §9.2): existing serves references keep their value and go through the local re-batch path (21 §10.3); a new milestone is a new object, never a revival of this one"
        : "28 §8: `order` is display-only and may be changed freely; `object_uid` is the identity and cannot change",
  });
}

export function renderIdentityConflictGaps(details) {
  const conflicts = Array.isArray(details?.conflicts) ? details.conflicts : [];
  if (conflicts.length === 0) return [];
  return [
    `同一对象身份出现在 ${conflicts.length} 条载体上（28 §17 第 5 项：两处权威）——先消除重复载体再继续写入`,
    ...conflicts.map((entry) => `占用者：${entry?.title ?? "(无标题)"}｜文件=${entry?.file ?? "(未知)"}｜status=${entry?.status ?? "(未知)"}`)
  ];
}

export function writeRejected(operationKey, result, factSourceRoot, action) {
  const code = result.error.code;
  const isRejection = code.startsWith("milestone/frontmatter")
    || code.startsWith("milestone/body")
    || code.startsWith("milestone/coherence")
    || code.startsWith("milestone/fingerprint")
    || code.startsWith("milestone/identity_")
    || code.startsWith("milestone/parent_goal")
    || code.startsWith("milestone/serves_")
    || code === "milestone/transition_invalid"
    || code === "milestone/terminal_readonly"
    || code === "milestone/initial_state_violation"
    || code === "milestone/disposition_required"
    || code === "milestone/evidence_basis_required"
    || code === "milestone/invalid_uid"
    || code === "milestone/not_found"
    || code === "milestone/change_summary_required"
    || code === "milestone/candidate_changed"
    || code === "milestone/candidate_fingerprint_required"
    || code === "invalid_request";
  const outcome = isRejection ? "rejected" : "unavailable";
  const details = result.error.details?.issues ?? result.error.details ?? {};
  return envelope(operationKey, outcome, {
    result: null,
    scope: { requested: action, completed: [], not_completed: [action] },
    sources: [{ kind: "fact-object", path: join(factSourceRoot, "milestones") }],
    gaps: [
      `${code}: ${result.error.message}`,
      ...(Array.isArray(details) ? details : []),
      ...renderIdentityConflictGaps(result.error.details),
    ],
    verification: { checks: ["mechanical-checks"], passed: false },
    follow_up: code === "milestone/identity_duplicated"
      ? ["two carriers claim the same object_uid — resolve the duplication by hand; the writer will not guess which one is authoritative (28 §17 第 5 项)"]
      : code === "milestone/parent_goal_unresolvable"
        ? ["the project goal carrier must exist and carry goal_key=project-goal before any milestone can be written (28 §14.1)"]
        : [],
  });
}


function text(body) {
  return [{ type: "text", text: body }];
}

function renderEnvelope(operationKey, value) {
  const env = value?.envelope ?? value ?? {};
  const lines = [`LDVH ${env.operation_key ?? operationKey}: ${env.outcome ?? "unknown"}`];
  if (env.result) {
    lines.push(JSON.stringify(projectResultRefs(env.result, envelopeFactTypeKey(env)), null, 2));
  }
  if (Array.isArray(env.gaps) && env.gaps.length > 0) {
    lines.push("gaps:", ...env.gaps.map((gap) => `  - ${typeof gap === "string" ? gap : JSON.stringify(gap)}`));
  }
  const __warnings = Array.isArray(env.result?.warnings) ? env.result.warnings : (Array.isArray(env.warnings) ? env.warnings : []);
  if (__warnings.length > 0) {
    lines.push("warnings:", ...__warnings.map((w) => `  - ${typeof w === "string" ? w : JSON.stringify(w)}`));
  }
  if (Array.isArray(env.follow_up) && env.follow_up.length > 0) {
    lines.push("follow-up:", ...env.follow_up.map((item) => `  - ${typeof item === "string" ? item : JSON.stringify(item)}`));
  }
  return text(lines.join("\n"));
}

function envelopeFactTypeKey(env) {
  const operationKey = typeof env.operation_key === "string" ? env.operation_key : "";
  const factType = operationKey.split("-")[0];
  return factType === "milestone" ? factType : "";
}

function projectResultRefs(value, factTypeKey) {
  if (Array.isArray(value)) return value.map((entry) => projectResultRefs(entry, factTypeKey));
  if (!value || typeof value !== "object") return value;
  const ownType = typeof value.fact_type_key === "string" && value.fact_type_key !== "" ? value.fact_type_key : factTypeKey;
  const out = {};
  for (const [key, raw] of Object.entries(value)) {
    if (key === "object_uid" && typeof raw === "string" && raw !== "") {
      out[key] = objectRefOf(raw, ownType ?? "") || raw;
      continue;
    }
    out[key] = projectResultRefs(raw, ownType);
  }
  return out;
}

const OUTPUT_SCHEMA = { type: "object", additionalProperties: true };

function parameterSchemaFor(operationKey) {
  const milestoneFrontmatter = {
    type: "object",
    description: "AI-supplied type fields; Code assigns object_uid/fact_type_key/created_at/change_log and generates the H1 from title",
    properties: {
      title: { type: "string", description: "≤ 40 characters; milestone short title for locating and Human scanning (28 §8)" },
      order: { type: "integer", description: "optional display order (28 §8): positive integer, may be omitted, need not be unique or contiguous; it carries NO reference duty, so it may be changed freely at any time" },
      parent_goal: { type: "string", enum: ["project-goal"], description: "the goal key this milestone serves; must match the goal carrier's goal_key (28 §8)" },
      status: { type: "string", enum: ["active", "achieved", "retired"], description: "create must be active (28 §9.2 — the only legal initial state); update may transition active→achieved or active→retired, both terminal and read-only afterwards" },
      criterion: { type: "string", description: "the decidable achievement condition — one sentence stating WHAT MATERIAL must appear for this milestone to count as achieved (28 §8/§10.2). This statement must appear VERBATIM in the 达成条件 body section (carrier coherence, 28 §8 字段间不变量 1; frontmatter is the single authoritative text — the body only expands it). 'Complete task X' / 'close N tasks' is NOT a criterion (28 §6.3)" },
      criterion_kind: { type: "string", enum: ["metric", "closure-records", "executable-check"], description: "how the criterion is proven (28 §10.2): metric = an observable value reaches a threshold; closure-records = a chain of closing records constitutes the material; executable-check = a reproducible check passes. This makes 'how would we prove it' a required answer at creation — it does NOT make the criterion decidable by itself" },
      alignment: { type: "string", description: "why this milestone serves the goal statement — must point at specific content of the goal statement, not a generic phrase (28 §8; red line 7). Non-empty is mechanically checkable; whether it is TRUE is a semantic judgement (28 §15)" },
      disposition: { type: "string", description: "terminal destination & reason; required iff status=retired, forbidden otherwise (28 §8)" },
      change_summary: { type: "string", description: "one-line summary for the initial change_log entry" }
    },
    required: ["title", "parent_goal", "criterion", "criterion_kind", "alignment"],
    additionalProperties: false
  };
  const milestoneFrontmatterAfter = (() => {
    const { required: _r, ...rest } = milestoneFrontmatter;
    return { ...rest, description: FRONTMATTER_AFTER_DESCRIPTION };
  })();

  if (operationKey === "milestone-read-object") {
    return {
      type: "object",
      properties: {
        object_uid: { type: "string", description: "Canonical object_uid of the Milestone object to read — accepts five written forms and normalizes them to the canonical id: (1) bare canonical UUIDv4; (2) `<type>-<uuid>`; (3) `<type>-<8hex>` (02 §9.3 指称形态) 或裸 `<8hex>`（第五种：无类型前缀，反查时跨类型目录，命中即回填真实类型）; (4) `<projectId>@<any of those>` (what the Web 「复制对象引用」 button produces). A type prefix must match the entry being called; a short id is resolved against this project's carriers and rejected if it matches more than one (02 §9.3 第 4 条). Cross-project prefixes are rejected." },
        ...PROGRESSIVE_READ_SCHEMA_PROPERTIES,
      },
      required: ["object_uid"],
      additionalProperties: false
    };
  }
  if (operationKey === "milestone-precheck-create") {
    return {
      type: "object",
      properties: {
        frontmatter_draft: { ...milestoneFrontmatter, description: "the candidate's AI-supplied type fields (exactly what create would receive)" },
        body_markdown: { type: "string", description: "the candidate's body markdown starting with '## 达成条件' (exactly what create would receive)" },
      },
      required: ["frontmatter_draft", "body_markdown"],
      additionalProperties: false
    };
  }
  if (operationKey === "milestone-list-objects") {
    return {
      type: "object",
      properties: {
        status: { type: "string", enum: ["active", "all"], description: "active = default (ordinary unresolved candidates, 28 §12.4); all = include achieved/retired for historical tracing" },
        limit: { type: "number", description: "max items returned (default 200; exceeding the cap returns a partial page with the true total — never a silent truncation, 02 §9.1)" }
      },
      additionalProperties: false
    };
  }
  return {
    type: "object",
    properties: {
      action: { type: "string", enum: ["create", "update"], description: "create: new Milestone in status=active (Human decision required, 28 §16); update: CAS write against an existing object" },
      frontmatter_draft: milestoneFrontmatter,
      body_markdown: { type: "string", description: "create: the body markdown starting with '## 达成条件' (H2 sections 达成条件/对齐说明, both required and non-empty; criterion and alignment must appear VERBATIM inside them; the H1 is generated from title)" },
      object_uid: { type: "string", description: "update target: canonical UUIDv4, <type>-<uuid>, <type>-<8hex>, <projectId>@…, or a bare 8-hex id resolved within this type; a cross-project prefix is rejected" },
      expected_fingerprint: { type: "string", description: "update: CAS baseline fingerprint from your last precise read" },
      frontmatter_after: milestoneFrontmatterAfter,
      frontmatter_removals: { type: "array", items: { type: "string" }, description: FRONTMATTER_REMOVALS_DESCRIPTION },
      body_markdown_after: { type: "string", description: "update: the complete target body markdown (same shape as body_markdown, INCLUDING the H1 line — pass back what a precise read returned)" },
      change_summary: { type: "string", description: "update: one short semantic summary for the change_log entry; for active→achieved it must state the evidence basis (28 §9.2)" },
      expected_candidate_fingerprint: { type: "string", description: "create (required): the candidate_fingerprint returned by ldvh_milestone_precheck_create for THIS candidate content. 28 §13 makes it a required entry parameter — a create without it is refused with zero writes (「同一性未确认」). The write also refuses when the content changed since the precheck." }
    },
    required: ["action"],
    additionalProperties: false
  };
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

export function makeExecute(deps) {
  const handlers = {
    "milestone-precheck-create": (args, exec) => executePrecheckCreate(args, exec, deps),
    "milestone-read-object": (args, exec) => executeReadObject(args, exec, deps),
    "milestone-list-objects": (args, exec) => executeListObject(args, exec, deps),
    "milestone-write-object": (args, exec) => executeWriteObject(args, exec, deps),
  };
  return { handlers };
}

export function registerMilestoneTools(ctx, deps) {
  const { handlers } = makeExecute(deps);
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
