import { join } from "node:path";
import {
  createIntentObject,
  readIntentObject,
  updateIntentObject,
  listIntentObjects,
  listOtherBranchIntents,
  resolveIntentObjectUid,
  isTerminalIntentStatus,
  INTENT_REMOVABLE_FIELDS,
} from "./intent-writer.js";
import {
  listInboxDrafts,
  proposeInboxDraft,
  dismissInboxDraft,
  getInboxDraft,
  takeInboxDraft,
} from "./intent-inbox.js";
import { defineTool } from "./define-tool.js";
import { toParameterSpec } from "./parameter-spec-adapter.js";
import { objectRef, resolveObjectUidArg, OBJECT_UID_ALIAS_SCHEMA_PROPERTIES } from "./object-reference.js";
import { currentRouteValues } from "./session-signature.js";
import { FRONTMATTER_AFTER_DESCRIPTION, FRONTMATTER_REMOVALS_DESCRIPTION, normalizeFrontmatterAfter } from "./after-integrity.js";
import { authoritativeSignature } from "./signature-channel.js";
import { resolveGovernanceScope } from "./governance-scope.js";
import { registerWriteShapedTool } from "./host-seams.js";

const OPERATIONS = {
  "intent-list-objects": {
    toolName: "ldvh_intent_list",
    summary: "列出项目 Intent（默认非终态 active/parked/idea；含本机未认领草稿 inbox 及跨本地分支只读角标）。",
    effect: "read",
  },
  "intent-write-object": {
    toolName: "ldvh_intent_write",
    summary: "写入或流转 Intent：propose/dismiss 写本机收件箱免门禁；create/promote 与转终态 done/dropped 须过 Human Gate。",
    effect: "may_change_state",
    awaitsHumanDecision: true,
    writeShaped: true,
  },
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
    follow_up: [],
  });
}

async function governedProject(dshHomePath, exec) {
  const cwd = exec?.agent?.session?.header?.cwd;
  const scope = await resolveGovernanceScope(dshHomePath, cwd);
  if (scope.state !== "governed") return { ok: false, scope };
  return { ok: true, scope, project: scope.project };
}

async function signatureFor(deps, exec) {
  const route = await currentRouteValues(deps.sessionPersistence?.(), exec?.agent);
  if (!route.ok) return { ok: false, reason: route.reason };
  return { ok: true, value: authoritativeSignature({ provider: route.value.provider, model: route.value.model }) };
}

async function requestIntentGate(deps, exec, { action, objectTitle, summary, humanConfirmed }) {
  const gate = deps?.hostSeams;
  if (gate === undefined || typeof gate.requestIntentConsent !== "function") {
    return {
      ok: false,
      envelope: envelope("intent-write-object", "unavailable", {
        result: null,
        scope: { requested: action, completed: [], not_completed: [action] },
        sources: [],
        gaps: ["Human Gate is not wired into this host session"],
        verification: { checks: ["human-confirmation"], passed: false },
        follow_up: [],
      }),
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
      gaps: [`Human confirmation required for ${action}: ${consent?.reason ?? "no confirmation obtained"}`],
      verification: { checks: ["human-confirmation"], passed: false },
      follow_up: [],
    }),
  };
}

async function executeListObjects(args, exec, deps) {
  const governed = await governedProject(deps.dshHomePath, exec);
  if (!governed.ok) {
    return envelope("intent-list-objects", "unavailable", {
      result: null,
      scope: { requested: "list", completed: [], not_completed: ["list"] },
      sources: [],
      gaps: [`governance state is ${governed.scope.state}: governed projects only`],
      verification: { checks: ["governance-scope"], passed: false },
      follow_up: [],
    });
  }
  const factSourceRoot = join(governed.project.path, FACT_SOURCE_ROOT_DIR);
  const status = args?.status === "all" ? "all" : "open";
  const limit = typeof args?.limit === "number" && Number.isInteger(args.limit) && args.limit > 0 ? args.limit : 200;
  const listed = await listIntentObjects({
    factSourceRoot,
    status,
    keyword: typeof args?.keyword === "string" ? args.keyword : undefined,
    priorities: Array.isArray(args?.priorities) ? args.priorities : undefined,
    limit,
  });
  if (!listed.ok) {
    return envelope("intent-list-objects", "unavailable", {
      result: null,
      scope: { requested: "list", completed: [], not_completed: ["list"] },
      sources: [{ kind: "fact-object", path: join(factSourceRoot, "intents") }],
      gaps: [`${listed.error.code}: ${listed.error.message}`],
      verification: { checks: ["directory-scan"], passed: false },
      follow_up: [],
    });
  }

  const projectId = governed.project.id ?? governed.project.projectId;
  const includeInbox = args?.include_inbox !== false;
  const includeOtherBranches = args?.include_other_branches !== false;
  const inbox = includeInbox && projectId
    ? await listInboxDrafts({ dataPath: deps.dshHomePath, projectId })
    : [];
  const otherBranches = includeOtherBranches
    ? await listOtherBranchIntents({
        projectRoot: governed.project.path,
        currentUids: Array.isArray(listed.value.all_uids)
          ? listed.value.all_uids
          : listed.value.items.map((item) => item.object_uid),
      })
    : [];

  return envelope("intent-list-objects", listed.value.complete ? "completed" : "partial", {
    result: {
      count: listed.value.items.length,
      total: listed.value.total,
      filter: status === "all" ? "all" : "non-terminal",
      items: listed.value.items,
      inbox,
      other_branches: otherBranches,
    },
    scope: { requested: "list", completed: ["list"], not_completed: [] },
    sources: [{ kind: "fact-object", path: join(factSourceRoot, "intents") }],
    gaps: listed.value.invalid.map((entry) => `invalid carrier ${entry.file}: ${entry.reason}`),
    verification: { checks: ["directory-scan", "frontmatter-parse"], passed: listed.value.invalid.length === 0 },
    follow_up: ["使用 read_file 读取具体 file 路径查看完整上下文"],
  });
}

async function executeWriteObject(args, exec, deps) {
  const action = args?.action;
  if (!["propose", "dismiss", "promote", "create", "update"].includes(action)) {
    return invalidRequest("intent-write-object", `action must be propose|dismiss|promote|create|update; got ${JSON.stringify(action)}`, action ?? null);
  }
  const governed = await governedProject(deps.dshHomePath, exec);
  if (!governed.ok) {
    return envelope("intent-write-object", "unavailable", {
      result: null,
      scope: { requested: action, completed: [], not_completed: [action] },
      sources: [],
      gaps: [`governance state is ${governed.scope.state}: governed projects only`],
      verification: { checks: ["governance-scope"], passed: false },
      follow_up: [],
    });
  }

  const projectId = governed.project.id ?? governed.project.projectId;
  const factSourceRoot = join(governed.project.path, FACT_SOURCE_ROOT_DIR);

  // 1) propose: 写本机收件箱草稿，免 Human Gate
  if (action === "propose") {
    const draft = args?.frontmatter_draft ?? {};
    const title = typeof draft.title === "string" ? draft.title : args?.title;
    const priority = draft.priority ?? args?.priority;
    const paths = draft.paths ?? args?.paths;
    const body = typeof args?.body_markdown === "string" ? args.body_markdown : (args?.body ?? "");
    const proposed = await proposeInboxDraft({
      dataPath: deps.dshHomePath,
      projectId,
      title,
      priority,
      paths,
      body,
      sourceConversation: exec?.agent?.session?.id ?? null,
    });
    if (!proposed.ok) {
      return invalidRequest("intent-write-object", proposed.error.message, "propose");
    }
    return envelope("intent-write-object", "completed", {
      result: { action: "propose", ...proposed.value },
      scope: { requested: "propose", completed: ["propose"], not_completed: [] },
      sources: [{ kind: "local-inbox", path: proposed.value.filePath }],
      gaps: [],
      verification: { checks: ["local-inbox"], passed: true },
      follow_up: ["请在回复文末附 1–2 行极简提请，由 Human 决定是否认领入库（promote）"],
    });
  }

  // 2) dismiss: 丢弃本机收件箱草稿，免 Human Gate
  if (action === "dismiss") {
    const draftId = args?.draft_id;
    const dismissed = await dismissInboxDraft({ dataPath: deps.dshHomePath, projectId, draftId });
    if (!dismissed.ok) {
      return invalidRequest("intent-write-object", dismissed.error.message, "dismiss");
    }
    return envelope("intent-write-object", "completed", {
      result: { action: "dismiss", draft_id: draftId },
      scope: { requested: "dismiss", completed: ["dismiss"], not_completed: [] },
      sources: [{ kind: "local-inbox", path: "intent-inbox.json" }],
      gaps: [],
      verification: { checks: ["local-inbox"], passed: true },
      follow_up: [],
    });
  }

  // 以下 action=promote / create / update 落盘 Git 事实源，必须有权威签名
  const sig = await signatureFor(deps, exec);
  if (!sig.ok) {
    return envelope("intent-write-object", "unavailable", {
      result: null,
      scope: { requested: action, completed: [], not_completed: [action] },
      sources: [],
      gaps: [`signature_unavailable: ${sig.reason}`],
      verification: { checks: ["session-signature"], passed: false },
      follow_up: [],
    });
  }

  const humanConfirmed = args?.human_confirmed === true || exec?.agent?.session?.header?.explicitHumanConfirmed === true;

  // 3) promote: 将本机草稿升格落盘至 ldvh-base/intents/（需过 Human Gate）
  if (action === "promote") {
    const draftId = args?.draft_id;
    const draft = await getInboxDraft({ dataPath: deps.dshHomePath, projectId, draftId });
    if (!draft) {
      return invalidRequest("intent-write-object", `draft "${draftId}" not found in local inbox`, "promote");
    }
    const targetTitle = typeof args?.frontmatter_draft?.title === "string" && args.frontmatter_draft.title.trim()
      ? args.frontmatter_draft.title.trim()
      : draft.title;
    const gate = await requestIntentGate(deps, exec, {
      action: "create",
      objectTitle: targetTitle,
      summary: `将本机草稿「${targetTitle}」升格为项目正式 Intent`,
      humanConfirmed,
    });
    if (!gate.ok) return gate.envelope;

    const created = await createIntentObject({
      factSourceRoot,
      frontmatterDraft: {
        title: targetTitle,
        status: args?.frontmatter_draft?.status ?? "active",
        ...(args?.frontmatter_draft?.priority ?? draft.priority ? { priority: args?.frontmatter_draft?.priority ?? draft.priority } : {}),
        ...(args?.frontmatter_draft?.paths ?? (draft.paths.length > 0 ? draft.paths : undefined)
          ? { paths: args?.frontmatter_draft?.paths ?? draft.paths }
          : {}),
        change_summary: "认领草稿并创建正式 Intent",
      },
      bodyMarkdown: typeof args?.body_markdown === "string" && args.body_markdown.trim()
        ? args.body_markdown
        : (draft.body || draft.title),
      sessionSignature: sig.value,
    });
    if (!created.ok) return writeRejected("intent-write-object", created, factSourceRoot);
    await takeInboxDraft({ dataPath: deps.dshHomePath, projectId, draftId }).catch(() => {});
    return envelope("intent-write-object", "completed", {
      result: { action: "promote", draft_id: draftId, ...created.value, actual_ref: created.value.file },
      scope: { requested: "promote", completed: ["promote", "create"], not_completed: [] },
      sources: [{ kind: "fact-object", path: created.value.file, content_fingerprint: created.value.fingerprint }],
      gaps: [],
      verification: { checks: ["human-gate", "atomic-write"], passed: true },
      follow_up: [],
    });
  }

  // 4) create: 直接创建正式 Intent（需过 Human Gate）
  if (action === "create") {
    const draft = args?.frontmatter_draft;
    const bodyMarkdown = args?.body_markdown;
    if (typeof draft !== "object" || draft === null || typeof bodyMarkdown !== "string" || bodyMarkdown.trim().length === 0) {
      return invalidRequest("intent-write-object", "frontmatter_draft and non-empty body_markdown are required for action=create", "create");
    }
    const gate = await requestIntentGate(deps, exec, {
      action: "create",
      objectTitle: typeof draft.title === "string" ? draft.title : "",
      summary: typeof draft.change_summary === "string" ? draft.change_summary : `创建 Intent「${draft.title ?? ""}」`,
      humanConfirmed,
    });
    if (!gate.ok) return gate.envelope;

    const created = await createIntentObject({
      factSourceRoot,
      frontmatterDraft: draft,
      bodyMarkdown,
      sessionSignature: sig.value,
    });
    if (!created.ok) return writeRejected("intent-write-object", created, factSourceRoot);
    const readBack = await readIntentObject({ factSourceRoot, objectUid: created.value.object_uid });
    return envelope("intent-write-object", "completed", {
      result: {
        action: "create",
        object_uid: created.value.object_uid,
        actual_ref: created.value.file,
        fingerprint: created.value.fingerprint,
        read_back: readBack.ok ? { ok: true, fingerprint: readBack.value.fingerprint, body_valid: readBack.value.body_valid } : { ok: false },
      },
      scope: { requested: "create", completed: ["create", "read-back"], not_completed: [] },
      sources: [{ kind: "fact-object", path: created.value.file, content_fingerprint: created.value.fingerprint }],
      gaps: [],
      verification: { checks: ["human-gate", "atomic-write", "read-back"], passed: true },
      follow_up: [],
    });
  }

  // 5) update: 流转或修改既有 Intent（转终态 done/dropped 须过 Human Gate）
  const objectUidInput = resolveObjectUidArg(args);
  if (typeof objectUidInput !== "string" || objectUidInput.length === 0) {
    return invalidRequest("intent-write-object", "object_uid is required for action=update", "update");
  }
  const uidRes = await resolveIntentObjectUid(factSourceRoot, objectUidInput, projectId);
  if (!uidRes.ok) return writeRejected("intent-write-object", uidRes, factSourceRoot);
  const objectUid = uidRes.objectUid;
  const expectedFingerprint = args?.expected_fingerprint;
  if (typeof expectedFingerprint !== "string" || expectedFingerprint.length === 0) {
    return invalidRequest("intent-write-object", "expected_fingerprint is required for action=update", "update");
  }
  const frontmatterAfter = normalizeFrontmatterAfter(args?.frontmatter_after) ?? {};
  const frontmatterRemovals = Array.isArray(args?.frontmatter_removals) ? args.frontmatter_removals : null;
  const bodyMarkdownAfter = args?.body_markdown_after;
  const changeSummary = args?.change_summary;
  if (typeof changeSummary !== "string" || changeSummary.trim().length === 0) {
    return invalidRequest("intent-write-object", "change_summary is required for action=update", "update");
  }

  const current = await readIntentObject({ factSourceRoot, objectUid });
  if (!current.ok) return writeRejected("intent-write-object", current, factSourceRoot);
  if (current.value.fingerprint !== expectedFingerprint) {
    return writeRejected("intent-write-object", {
      ok: false,
      error: {
        code: "intent/fingerprint_mismatch",
        message: `CAS mismatch: expected ${expectedFingerprint}, disk is ${current.value.fingerprint}`,
      },
    }, factSourceRoot);
  }

  if (frontmatterAfter.status !== undefined && isTerminalIntentStatus(frontmatterAfter.status)
    && !isTerminalIntentStatus(current.value.frontmatter.status)) {
    const gate = await requestIntentGate(deps, exec, {
      action: "terminal",
      objectTitle: current.value.frontmatter.title,
      summary: `${changeSummary}（拟转终态：${frontmatterAfter.status}）`,
      humanConfirmed,
    });
    if (!gate.ok) return gate.envelope;
  }

  const updated = await updateIntentObject({
    factSourceRoot,
    objectUid,
    expectedFingerprint,
    frontmatterAfter,
    frontmatterRemovals,
    bodyMarkdownAfter,
    changeSummary,
    sessionSignature: sig.value,
    currentProjectId: projectId,
  });
  if (!updated.ok) return writeRejected("intent-write-object", updated, factSourceRoot);
  return envelope("intent-write-object", "completed", {
    result: {
      action: "update",
      object_uid: objectUid,
      fingerprint: updated.value.fingerprint,
      status: updated.value.status,
      transition: updated.value.transition,
    },
    scope: { requested: "update", completed: ["update"], not_completed: [] },
    sources: [{ kind: "fact-object", path: updated.value.file, content_fingerprint: updated.value.fingerprint }],
    gaps: [],
    verification: { checks: ["cas-baseline", "atomic-write"], passed: true },
    follow_up: [],
  });
}

function writeRejected(operationKey, failureResult, factSourceRoot) {
  const code = failureResult.error.code;
  const outcome = code.startsWith("intent/") || code === "invalid_request" ? "rejected" : "unavailable";
  const issues = Array.isArray(failureResult.error.details?.issues) ? failureResult.error.details.issues : [];
  return envelope(operationKey, outcome, {
    result: null,
    scope: { requested: "write", completed: [], not_completed: ["write"] },
    sources: [{ kind: "fact-object", path: join(factSourceRoot, "intents") }],
    gaps: [`${code}: ${failureResult.error.message}`, ...issues],
    verification: { checks: [], passed: false },
    follow_up: [],
  });
}

function parameterSchemaFor(operationKey) {
  if (operationKey === "intent-list-objects") {
    return {
      type: "object",
      properties: {
        status: { type: "string", enum: ["open", "all"], description: "open = 非终态（active/parked/idea）；all = 含 done/dropped" },
        keyword: { type: "string", description: "标题/正文子串过滤" },
        priorities: { type: "array", items: { type: "string", enum: ["P0", "P1", "P2", "P3"] } },
        limit: { type: "number" },
        include_inbox: { type: "boolean", description: "是否包含本机待认领草稿 inbox（默认 true）" },
        include_other_branches: { type: "boolean", description: "是否只读透视本机其他 Git 分支意图（默认 true）" },
      },
      additionalProperties: false,
    };
  }
  const intentFrontmatter = {
    type: "object",
    properties: {
      title: { type: "string", description: "≤ 50 characters; concise Intent title" },
      status: { type: "string", enum: ["active", "parked", "idea", "done", "dropped", "open", "implemented", "discarded"], description: "active|parked|idea for live intents; done|dropped for terminal" },
      priority: { type: "string", enum: ["P0", "P1", "P2", "P3"] },
      paths: { type: "array", items: { type: "string" }, description: "optional soft file/glob clues for gentle cross-session reminders (never blocks commits)" },
      change_summary: { type: "string" },
    },
    additionalProperties: true,
  };
  return {
    type: "object",
    properties: {
      action: { type: "string", enum: ["propose", "dismiss", "promote", "create", "update"] },
      draft_id: { type: "string", description: "dismiss / promote: target draft_id from local inbox" },
      title: { type: "string", description: "propose: optional shorthand for frontmatter_draft.title" },
      priority: { type: "string", enum: ["P0", "P1", "P2", "P3"] },
      paths: { type: "array", items: { type: "string" } },
      body: { type: "string", description: "propose: optional shorthand for body_markdown" },
      frontmatter_draft: intentFrontmatter,
      body_markdown: { type: "string", description: "create / propose / promote: free-form markdown body (H1 is auto-generated from title)" },
      object_uid: { type: "string" },
      ...OBJECT_UID_ALIAS_SCHEMA_PROPERTIES,
      expected_fingerprint: { type: "string" },
      frontmatter_after: { ...intentFrontmatter, description: FRONTMATTER_AFTER_DESCRIPTION },
      frontmatter_removals: {
        type: "array",
        description: FRONTMATTER_REMOVALS_DESCRIPTION,
        items: { type: "string", enum: [...INTENT_REMOVABLE_FIELDS] },
      },
      body_markdown_after: { type: "string" },
      change_summary: { type: "string" },
      human_confirmed: { type: "boolean" },
    },
    required: ["action"],
    additionalProperties: false,
  };
}

function renderEnvelope(operationKey, value) {
  const env = value?.envelope ?? {};
  const lines = [`LDVH ${env.operation_key ?? operationKey}: ${env.outcome ?? "unknown"}`];
  if (operationKey === "intent-list-objects" && env.result) {
    const items = Array.isArray(env.result.items) ? env.result.items : [];
    for (const item of items) {
      const ref = objectRef({ ...item, fact_type_key: item.fact_type_key ?? "intent" }) || item.object_uid;
      lines.push(`- ${ref} [${item.status}] ${item.title}${item.priority ? ` (${item.priority})` : ""}`);
      const meta = [];
      if (typeof item.file === "string" && item.file.length > 0) {
        const relFile = item.file.startsWith("ldvh-base/") ? item.file : `ldvh-base/intents/${item.file}`;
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
    if (Array.isArray(env.result.inbox) && env.result.inbox.length > 0) {
      lines.push(`inbox (${env.result.inbox.length}): ${env.result.inbox.map((d) => `${d.draft_id}:${d.title}`).join(", ")}`);
    }
    if (Array.isArray(env.result.other_branches) && env.result.other_branches.length > 0) {
      lines.push(`other_branches (${env.result.other_branches.length}): ${env.result.other_branches.map((b) => `[${b.branch_badge ?? b.branch}] ${b.title}`).join(", ")}`);
    }
  } else if (operationKey === "intent-write-object" && env.result) {
    if (env.result.object_uid) {
      const verb = env.result.action === "update" ? "updated" : "created";
      lines.push(`change: ${verb} ${objectRef({ object_uid: env.result.object_uid, fact_type_key: "intent" })}`);
    }
    lines.push(JSON.stringify(env.result, null, 2));
  } else if (env.result) {
    lines.push(JSON.stringify(env.result, null, 2));
  }
  if (Array.isArray(env.gaps) && env.gaps.length > 0) lines.push("gaps: " + env.gaps.join("; "));
  if (Array.isArray(env.follow_up) && env.follow_up.length > 0) lines.push("follow_up: " + env.follow_up.join("; "));
  return [{ type: "text", text: lines.join("\n") }];
}

export function registerIntentTools(ctx, deps) {
  const handlers = {
    "intent-list-objects": (args, exec) => executeListObjects(args, exec, deps),
    "intent-write-object": (args, exec) => executeWriteObject(args, exec, deps),
  };
  const disposers = [];
  for (const [operationKey, operation] of Object.entries(OPERATIONS)) {
    if (operation.writeShaped === true) registerWriteShapedTool(operation.toolName);
    disposers.push(ctx.tools.register(defineTool({
      name: operation.toolName,
      description: operation.summary,
      parameters: toParameterSpec(parameterSchemaFor(operationKey)),
      execute: async (args, exec) => {
        try {
          return { envelope: await handlers[operationKey](args, exec) };
        } catch (err) {
          return {
            envelope: envelope(operationKey, "execution_error", {
              result: null,
              scope: { requested: args?.action ?? "execute", completed: [], not_completed: [args?.action ?? "execute"] },
              sources: [],
              gaps: [String(err?.message ?? err)],
              verification: { checks: ["tool-execution"], passed: false },
              follow_up: [],
            }),
          };
        }
      },
      output: { schema: { type: "object", additionalProperties: true }, render: (args, value) => renderEnvelope(operationKey, value) },
    })));
  }
  return () => {
    for (const dispose of disposers) {
      try { dispose(); } catch { /* ignore */ }
    }
  };
}

export { OPERATIONS };
