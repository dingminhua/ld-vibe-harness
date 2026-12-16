
import {
  createGoalObject,
  readGoalObject,
  updateGoalObject,
} from "./goal-writer.js";
import { defineTool } from "./define-tool.js";
import { toParameterSpec } from "./parameter-spec-adapter.js";
import { currentRouteValues } from "./session-signature.js";
import { FRONTMATTER_AFTER_DESCRIPTION, FRONTMATTER_REMOVALS_DESCRIPTION } from "./after-integrity.js";
import { authoritativeSignature } from "./signature-channel.js";
import { resolveGovernanceScope } from "./governance-scope.js";
import { registerWriteShapedTool } from "./host-seams.js";

const OPERATIONS = {
  "goal-write-object": {
    toolName: "ldvh_goal_write",
    summary: "Controlled create (project init conversation) or CAS update of the singleton Goal object (ldvh-base/goal.md); read via read_file. Every create or revision requires Human confirmation.",
    effect: "may_change_state",
    writeShaped: true,
    awaitsHumanDecision: true,
  }
};

function envelope(operationKey, outcome, fields) {
  return { operation_key: operationKey, outcome, ...fields };
}

function invalidRequest(operationKey, message, action) {
  return envelope(operationKey, "invalid_request", {
    result: null,
    scope: { requested: action ?? null, completed: [], not_completed: [action ?? operationKey] },
    sources: [],
    gaps: [message],
    verification: { checks: [], passed: false },
    follow_up: []
  });
}

async function signatureFor(deps, exec) {
  const route = await currentRouteValues(deps.sessionPersistence?.(), exec?.agent);
  if (!route.ok) return { ok: false, reason: route.reason };
  return { ok: true, value: authoritativeSignature({ provider: route.value.provider, model: route.value.model }) };
}

async function governedProject(dshHomePath, exec) {
  const cwd = exec?.agent?.session?.header?.cwd;
  const scope = await resolveGovernanceScope(dshHomePath, cwd);
  if (scope.state !== "governed") return { ok: false, scope };
  return { ok: true, scope, path: scope.project.path };
}

export function makeExecute(deps) {
  const { dshHomePath } = deps;

  async function requestGoalGate(exec, { action, objectTitle, summary, humanConfirmed }) {
    const gate = deps?.hostSeams;
    if (gate === undefined || typeof gate.requestGoalConsent !== "function") {
      return {
        ok: false,
        envelope: envelope("goal-write-object", "unavailable", {
          result: null,
          scope: { requested: action ?? "goal-write-object", completed: [], not_completed: [action ?? "goal-write-object"] },
          sources: [],
          gaps: ["Human Gate unavailable: hostSeams.requestGoalConsent is not configured"],
          verification: { checks: ["human-gate"], passed: false },
          follow_up: ["ensure hostSeams is wired or confirm via a supported host"]
        })
      };
    }
    const consent = await gate.requestGoalConsent({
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
      envelope: envelope("goal-write-object", "rejected", {
        result: null,
        scope: { requested: action, completed: [], not_completed: [action] },
        sources: [],
        gaps: [`Goal ${action} requires explicit Human confirmation: ${consent?.reason ?? "no confirmation obtained"}`],
        verification: { checks: ["governance-scope", "human-confirmation"], passed: false },
        follow_up: consent?.fallback_available === true
          ? ["先在对话正文完整呈报目标标题与陈述内容，取得 Human 明确文字同意后，携带 human_confirmed=true 重试"]
          : ["obtain explicit Human confirmation, then retry"]
      }),
    };
  }

  async function executeWriteObject(args, exec) {
    const action = args?.action;
    if (action !== "create" && action !== "update") {
      return invalidRequest("goal-write-object", `action must be create|update; got ${JSON.stringify(action)}`, action ?? null);
    }
    const governed = await governedProject(dshHomePath, exec);
    if (!governed.ok) {
      return envelope("goal-write-object", "unavailable", {
        result: null,
        scope: { requested: action, completed: [], not_completed: [action] },
        sources: [],
        gaps: [`governance state is ${governed.scope.state}: controlled writes serve governed projects only`],
        verification: { checks: ["governance-scope"], passed: false },
        follow_up: []
      });
    }
    const factSourceRoot = `${governed.path}/ldvh-base`;
    const sig = await signatureFor(deps, exec);
    if (!sig.ok) {
      return envelope("goal-write-object", "unavailable", {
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
        return invalidRequest("goal-write-object", "frontmatter_draft (object) and body_markdown (markdown starting with '## 目标陈述') are required for action=create", "create");
      }
      const humanConfirmed = args?.human_confirmed === true || exec?.agent?.session?.header?.explicitHumanConfirmed === true;
      const gate = await requestGoalGate(exec, {
        action: "create",
        objectTitle: draft?.title,
        summary: draft?.change_summary ?? draft?.title ?? "创建项目 Goal",
        humanConfirmed,
      });
      if (!gate.ok) return gate.envelope;
      const created = await createGoalObject({ factSourceRoot, frontmatterDraft: draft, bodyMarkdown, sessionSignature: sig.value });
      if (!created.ok) {
        return envelope("goal-write-object", "rejected", {
          result: null,
          scope: { requested: "create", completed: [], not_completed: ["create"] },
          sources: [{ kind: "fact-object", path: `${factSourceRoot}/goal.md` }],
          gaps: [`${created.error.code}: ${created.error.message}`],
          verification: { checks: ["singleton-absent", "frontmatter-closed-set", "body-structure", "atomic-write"], passed: false },
          follow_up: created.error.code === "goal/already_exists"
            ? ["the goal already exists — revise it through action=update instead of re-creating"]
            : ["fix the reported issue and retry"]
        });
      }
      return envelope("goal-write-object", "completed", {
        result: { action: "create", file: created.value.file, fingerprint: created.value.fingerprint, read_back: created.value.read_back_fingerprint },
        scope: { requested: "create", completed: ["create", "read-back"], not_completed: [] },
        sources: [{ kind: "fact-object", path: created.value.file, content_fingerprint: created.value.fingerprint }],
        gaps: [],
        verification: { checks: ["singleton-absent", "goal-key", "status-active", "statement-present", "atomic-write", "read-back"], passed: true },
        follow_up: ["Goal creation completed — revise via goal-write-object action=update if the goal statement changes"]
      });
    }

    let expectedFingerprint = args?.expected_fingerprint;
    const frontmatterAfter = args?.frontmatter_after;
    const frontmatterRemovals = Array.isArray(args?.frontmatter_removals) ? args.frontmatter_removals : null;
    const bodyMarkdownAfter = args?.body_markdown_after;
    const changeSummary = args?.change_summary;
    if (frontmatterAfter === undefined || frontmatterAfter === null || typeof frontmatterAfter !== "object") {
      return invalidRequest("goal-write-object", "frontmatter_after is required for action=update (an EMPTY OBJECT {} is legal and means 'no field changes')", "update");
    }
    if (typeof bodyMarkdownAfter !== "string" || bodyMarkdownAfter.length === 0) {
      return invalidRequest("goal-write-object", "body_markdown_after is required for action=update — the COMPLETE target body starting at \"## 目标陈述\" (the H1 is generated from title)", "update");
    }
    if (typeof changeSummary !== "string" || changeSummary.length === 0) {
      return invalidRequest("goal-write-object", "change_summary is required for action=update (每条必含修订理由)", "update");
    }
    if (typeof expectedFingerprint !== "string" || expectedFingerprint.length === 0) {
      const current = await readGoalObject({ factSourceRoot });
      if (!current.ok) {
        return envelope("goal-write-object", current.error.code === "goal/not_initialised" ? "rejected" : "unavailable", {
          result: null,
          scope: { requested: "update", completed: [], not_completed: ["update"] },
          sources: [{ kind: "fact-object", path: `${factSourceRoot}/goal.md` }],
          gaps: [`${current.error.code}: ${current.error.message}`],
          verification: { checks: ["carrier-present"], passed: false },
          follow_up: [],
        });
      }
      expectedFingerprint = current.value.fingerprint;
    }
    const humanConfirmed = args?.human_confirmed === true || exec?.agent?.session?.header?.explicitHumanConfirmed === true;
    const gate = await requestGoalGate(exec, {
      action: "update",
      objectTitle: frontmatterAfter?.title,
      summary: changeSummary,
      humanConfirmed,
    });
    if (!gate.ok) return gate.envelope;
    const updated = await updateGoalObject({
      factSourceRoot, expectedFingerprint, frontmatterAfter, frontmatterRemovals, bodyMarkdownAfter, changeSummary,
      sessionSignature: sig.value,
    });
    if (!updated.ok) {
      return envelope("goal-write-object", "rejected", {
        result: null,
        scope: { requested: "update", completed: [], not_completed: ["update"] },
        sources: [{ kind: "fact-object", path: `${factSourceRoot}/goal.md` }],
        gaps: [`${updated.error.code}: ${updated.error.message}`],
        verification: { checks: ["cas-baseline", "anchor-stability", "frontmatter-closed-set", "body-structure"], passed: false },
        follow_up: updated.error.code === "goal/cas_conflict"
          ? ["re-read the goal, then retry with the new fingerprint"]
          : ["fix the reported issue and retry; do not bypass the guard"]
      });
    }
    return envelope("goal-write-object", "completed", {
      result: { action: "update", file: updated.value.file, fingerprint: updated.value.fingerprint },
      scope: { requested: "update", completed: ["update", "read-back"], not_completed: [] },
      sources: [{ kind: "fact-object", path: updated.value.file, content_fingerprint: updated.value.fingerprint }],
      gaps: [],
      verification: { checks: ["cas-baseline", "anchor-stability", "frontmatter-closed-set", "body-structure", "atomic-write", "read-back"], passed: true },
      follow_up: ["Goal 陈述已修订：请按需核对当前 open Intent 与在途工作是否仍与最新目标陈述保持一致"]
    });
  }

  const handlers = {
    "goal-write-object": executeWriteObject
  };
  return { handlers, OPERATIONS };
}

function text(body) {
  return [{ type: "text", text: body }];
}

const OUTPUT_SCHEMA = { type: "object", additionalProperties: true };

function renderEnvelope(operationKey, value) {
  const env = value?.envelope ?? value ?? {};
  const lines = [`LDVH ${env.operation_key ?? operationKey}: ${env.outcome ?? "unknown"}`];
  if (env.result) lines.push(JSON.stringify(env.result, null, 2));
  if (Array.isArray(env.gaps) && env.gaps.length > 0) {
    lines.push("gaps:", ...env.gaps.map((gap) => `  - ${typeof gap === "string" ? gap : JSON.stringify(gap)}`));
  }
  if (Array.isArray(env.follow_up) && env.follow_up.length > 0) {
    lines.push("follow-up:", ...env.follow_up.map((item) => `  - ${typeof item === "string" ? item : JSON.stringify(item)}`));
  }
  return text(lines.join("\n"));
}

export function toolDescriptorFor(operationKey, operation, handler) {
  return defineTool({
    name: operation.toolName,
    description: operation.summary,
    parameters: toParameterSpec(parameterSchemaFor(operationKey)),
    output: {
      schema: OUTPUT_SCHEMA,
      render: (args, value) => renderEnvelope(operationKey, value)
    },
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
    }
  });
}

function parameterSchemaFor(operationKey) {
  switch (operationKey) {
    case "goal-write-object":
      return {
        type: "object",
        properties: {
          action: { type: "string", enum: ["create", "update"], description: "create (project init conversation; refused when goal.md exists) or update (CAS revision)" },
          frontmatter_draft: { type: "object", description: "create: draft frontmatter; goal_key/created_at/change_log are Code-assigned (title carries the ≤40-char short title)", additionalProperties: true },
          body_markdown: { type: "string", description: "create: the markdown body starting with '## 目标陈述' (H1 is generated)" },
          expected_fingerprint: { type: "string", description: "update: optional CAS baseline fingerprint (defaults to current file fingerprint when omitted)" },
          frontmatter_after: { type: "object", description: FRONTMATTER_AFTER_DESCRIPTION, additionalProperties: true },
          frontmatter_removals: { type: "array", items: { type: "string" }, description: FRONTMATTER_REMOVALS_DESCRIPTION },
          body_markdown_after: { type: "string", description: "update: the complete target body (existing SG-n anchors must survive unchanged)" },
          change_summary: { type: "string", description: "update: one reason line — must independently answer 'what changed + why'" },
          human_confirmed: { type: "boolean", description: "可选：在侧边聊天或无交互弹窗的会话中，先在对话正文完整呈报依据并取得 Human 明确文字同意后传 true。" }
        },
        required: ["action"],
        additionalProperties: false
      };
    default:
      return { type: "object", properties: {}, additionalProperties: false };
  }
}

export function registerGoalTools(ctx, deps) {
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
