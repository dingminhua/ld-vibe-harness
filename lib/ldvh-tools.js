import { defineTool } from "./define-tool.js";
import { toParameterSpec } from "./parameter-spec-adapter.js";
import { resolveGovernanceScope } from "./governance-scope.js";
import { evaluateRegistrationEntry, registerProjectFromEntry, unregisterProject } from "./governed-projects.js";
import { registerIntentTools } from "./intent-tools.js";
import { registerPitfallTools } from "./pitfall-tools.js";
import { registerNormTools } from "./norm-tools.js";
import { registerGoalTools } from "./goal-tools.js";
import { registerGitDiffTools } from "./git-diff-tools.js";

const OPERATIONS = {
  "resolve-governance-scope": {
    toolName: "ldvh_resolve_governance_scope",
    summary: "Resolve the LDVH governance state (governed/not_governed/unavailable) for the current session working directory.",
    effect: "read",
  },
  "project-admin": {
    toolName: "ldvh_project_admin",
    summary: "Register or unregister a Git repository as LDVH-governed (requires Human confirmation). In Hook-gated main chats (Antigravity / DSH), present the target in conversation body and call directly to trigger the standard Human Gate prompt; in non-hook hosts (Codex), confirm in chat then pass human_confirmed=true.",
    effect: "may_change_state",
    awaitsHumanDecision: true,
  },
};

function envelope(operationKey, outcome, fields) {
  return {
    operation_key: operationKey,
    outcome,
    ...fields,
  };
}

function sources(entry) {
  return [entry];
}

function makeExecute(deps) {
  const { dshHomePath } = deps;

  async function requestConsent(depsRef, { action, projectId, projectPath, humanConfirmed = false, agent, signal }) {
    const gate = depsRef?.hostSeams;
    if (gate === undefined || typeof gate.requestRegistrationConsent !== "function") {
      return { granted: false, reason: "no host seam registry is wired, so Human Gate consent cannot be obtained" };
    }
    return gate.requestRegistrationConsent({ action, projectId, projectPath, humanConfirmed, agent, signal });
  }

  async function executeResolveGovernanceScope(_args, exec) {
    const cwd = exec?.agent?.session?.header?.cwd;
    const scope = await resolveGovernanceScope(dshHomePath, cwd);
    return envelope("resolve-governance-scope", "completed", {
      result: {
        state: scope.state,
        ...(scope.project !== undefined ? { project: scope.project } : {}),
        ...(scope.detail !== undefined ? { detail: scope.detail } : {}),
      },
      scope: {
        requested: cwd ?? null,
        completed: cwd !== undefined,
        not_completed: cwd === undefined ? ["session working directory"] : [],
      },
      sources: sources({ kind: "registration", path: "ldvh/governed-projects.yaml", fingerprint: scope.registrationFingerprint ?? null }),
      gaps: [],
      verification: { checks: ["registration-read", "cwd-realpath", "root-containment"], passed: true },
      follow_up: [],
    });
  }

  async function executeProjectAdmin(args, exec) {
    const action = args?.action;
    if (action !== "register" && action !== "unregister") {
      return envelope("project-admin", "invalid_request", {
        result: null,
        scope: { requested: action ?? null, completed: [], not_completed: ["action"] },
        sources: [],
        gaps: [`action must be register|unregister; got ${JSON.stringify(action)}`],
        verification: { checks: [], passed: false },
        follow_up: [],
      });
    }

    const cwd = exec?.agent?.session?.header?.cwd;
    const target = typeof args?.path === "string" && args.path.length > 0 ? args.path : cwd;
    const humanConfirmed = args?.human_confirmed === true || exec?.agent?.session?.header?.explicitHumanConfirmed === true;

    if (action === "register") {
      if (typeof args?.id !== "string" || args.id.length === 0 || typeof target !== "string" || target.length === 0) {
        return envelope("project-admin", "invalid_request", {
          result: null,
          scope: { requested: target ?? null, completed: [], not_completed: ["id", "project path"] },
          sources: [],
          gaps: ["register requires `id` and a resolvable project path"],
          verification: { checks: [], passed: false },
          follow_up: [],
        });
      }
      const consent = await requestConsent(deps, {
        action: "register",
        projectId: args.id,
        projectPath: target,
        humanConfirmed,
        agent: exec?.agent,
        signal: exec?.signal,
      });
      if (consent.granted !== true) {
        return envelope("project-admin", "rejected", {
          result: null,
          scope: { requested: target, completed: [], not_completed: ["human-consent", "registration"] },
          sources: [],
          gaps: [`Human Gate required: ${consent.reason}`],
          verification: { checks: ["human-gate"], passed: false },
          follow_up: consent?.fallback_available === true
            ? ["先在对话正文完整呈报目标仓库路径与项目 ID，取得 Human 明确文字同意后，携带 human_confirmed=true 重试"]
            : ["obtain explicit Human intent, then retry"],
        });
      }
      const result = await registerProjectFromEntry(dshHomePath, {
        id: args.id,
        path: target,
        name: typeof args?.name === "string" && args.name.length > 0 ? args.name : void 0,
        description: typeof args?.description === "string" && args.description.length > 0 ? args.description : void 0,
      });
      if (!result.ok) {
        return envelope("project-admin", result.unavailable === true ? "unavailable" : "rejected", {
          result: null,
          scope: { requested: target, completed: [], not_completed: ["registration"] },
          sources: [],
          gaps: [`${result.error.code}: ${result.error.message}`],
          verification: { checks: ["preconditions"], passed: false },
          follow_up: ["resolve the reported precondition, then retry; do not claim the project is governed"],
        });
      }
      return envelope("project-admin", "completed", {
        result: result.value,
        scope: { requested: target, completed: result.value.changed ? ["registration", "read-back"] : ["registration-check"], not_completed: [] },
        sources: sources({ kind: "registration", path: result.value.registration.path, fingerprint: result.value.registration.fingerprint }),
        gaps: [],
        verification: { checks: ["preconditions", "git-root", "atomic-write", "read-back"], passed: true },
        follow_up: result.value.changed ? ["ldvh_resolve_governance_scope"] : [],
      });
    }

    if (typeof args?.id !== "string" || args.id.length === 0 || typeof target !== "string" || target.length === 0) {
      return envelope("project-admin", "invalid_request", {
        result: null,
        scope: { requested: target ?? null, completed: [], not_completed: ["id", "project path"] },
        sources: [],
        gaps: ["unregister requires both `id` and a resolvable project path"],
        verification: { checks: [], passed: false },
        follow_up: [],
      });
    }
    const preconditions = await evaluateRegistrationEntry(dshHomePath);
    if (!preconditions.ok) {
      return envelope("project-admin", "unavailable", {
        result: null,
        scope: { requested: target, completed: [], not_completed: ["unregistration"] },
        sources: [],
        gaps: [`${preconditions.error.code}: ${preconditions.error.message}`],
        verification: { checks: ["preconditions"], passed: false },
        follow_up: ["resolve the reported precondition, then retry"],
      });
    }
    const consent = await requestConsent(deps, {
      action: "unregister",
      projectId: args.id,
      projectPath: target,
      humanConfirmed,
      agent: exec?.agent,
      signal: exec?.signal,
    });
    if (consent.granted !== true) {
      return envelope("project-admin", "rejected", {
        result: null,
        scope: { requested: target, completed: [], not_completed: ["human-consent", "unregistration"] },
        sources: [],
        gaps: [`Human Gate required: ${consent.reason}`],
        verification: { checks: ["human-gate"], passed: false },
        follow_up: consent?.fallback_available === true
          ? ["先在对话正文完整呈报待取消管辖的目标仓库路径与项目 ID，取得 Human 明确文字同意后，携带 human_confirmed=true 重试"]
          : ["obtain explicit Human intent, then retry"],
      });
    }
    const result = await unregisterProject(dshHomePath, {
      id: args.id,
      path: target,
      nextDefaultProjectId: typeof args?.next_default_project_id === "string" ? args.next_default_project_id : void 0,
    });
    if (!result.ok) {
      return envelope("project-admin", "rejected", {
        result: null,
        scope: { requested: target, completed: [], not_completed: ["unregistration"] },
        sources: [],
        gaps: [`${result.error.code}: ${result.error.message}`],
        verification: { checks: ["preconditions", "git-root"], passed: false },
        follow_up: ["confirm the id and path, then retry"],
      });
    }
    return envelope("project-admin", "completed", {
      result: {
        removed: args.id,
        hook: result.value.hook?.state ?? null,
        ...(result.value.hook?.state === "skipped" && typeof result.value.hook?.detail === "string"
          ? { hook_detail: result.value.hook.detail }
          : {}),
        fact_source_preserved: result.value.factSourcePreserved,
      },
      scope: {
        requested: target,
        completed: [
          result.value.hook?.state === "skipped" ? "hook-removal-skipped" : "hook-removal",
          "unregistration",
          "read-back",
        ],
        not_completed: [],
      },
      sources: sources({ kind: "registration", path: "ldvh/governed-projects.yaml", fingerprint: result.value.registration?.fingerprint ?? null }),
      gaps: [],
      verification: { checks: ["preconditions", "git-root", "atomic-write", "read-back"], passed: true },
      follow_up: [],
    });
  }

  const handlers = {
    "resolve-governance-scope": executeResolveGovernanceScope,
    "project-admin": executeProjectAdmin,
  };

  return { handlers, OPERATIONS };
}

export function toolDescriptor(operationKey, operation, handler) {
  return defineTool({
    name: operation.toolName,
    description: operation.summary,
    parameters: toParameterSpec(parameterSchemaFor(operationKey)),
    ...operation.awaitsHumanDecision === true ? {} : { timeoutMs: 30000 },
    async execute(args, exec) {
      try {
        const result = await handler(args, exec);
        return { envelope: result };
      } catch (error) {
        return {
          envelope: envelope(operationKey, "execution_error", {
            result: null,
            scope: { requested: null, completed: [], not_completed: [operationKey] },
            sources: [],
            gaps: [String(error?.message ?? error)],
            verification: { checks: [], passed: false },
            follow_up: [],
          }),
        };
      }
    },
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_args, value) => renderEnvelope(operationKey, value),
    },
  });
}

export function registerLdvhTools(ctx, deps) {
  const { handlers } = makeExecute({ ...deps, agentCtx: ctx });
  const disposers = [];
  for (const [operationKey, operation] of Object.entries(OPERATIONS)) {
    disposers.push(ctx.tools.register(toolDescriptor(operationKey, operation, handlers[operationKey])));
  }
  disposers.push(registerIntentTools(ctx, deps));
  disposers.push(registerPitfallTools(ctx, deps));
  disposers.push(registerNormTools(ctx, deps));
  disposers.push(registerGoalTools(ctx, deps));
  disposers.push(registerGitDiffTools(ctx, deps));
  return () => {
    for (const dispose of disposers) {
      try { dispose(); } catch { /* ignore */ }
    }
  };
}

const OUTPUT_SCHEMA = { type: "object", additionalProperties: true };

function parameterSchemaFor(operationKey) {
  switch (operationKey) {
    case "resolve-governance-scope":
      return { type: "object", properties: {}, additionalProperties: false };
    case "project-admin":
      return {
        type: "object",
        properties: {
          action: { type: "string", enum: ["register", "unregister"], description: "register or unregister a Git repository" },
          id: { type: "string", description: "Project id (required; unique among registered projects)" },
          path: { type: "string", description: "Absolute Git root; omit to use the session working directory" },
          name: { type: "string", description: "Optional display name (register only)" },
          description: { type: "string", description: "Optional purpose description (register only)" },
          next_default_project_id: { type: "string", description: "Required when unregistering the current default project and others remain" },
          human_confirmed: { type: "boolean", description: "可选：在侧边聊天或无交互弹窗的会话中，先在对话正文完整呈报依据并取得 Human 明确文字同意后传 true。" },
        },
        required: ["action", "id"],
        additionalProperties: false,
      };
    default:
      return { type: "object", properties: {}, additionalProperties: false };
  }
}

export function renderEnvelope(operationKey, value) {
  const env = value?.envelope ?? {};
  const lines = [`LDVH ${env.operation_key ?? operationKey}: ${env.outcome ?? "unknown"}`];
  if (env.result?.state !== undefined) lines.push(`state: ${env.result.state}`);
  if (env.result?.project?.id !== undefined) lines.push(`project: ${env.result.project.id} (${env.result.project.path ?? ""})`);
  if (env.result?.removed !== undefined) lines.push(`removed: ${env.result.removed}`);
  if (env.result?.registration?.path !== undefined) lines.push(`registration: ${env.result.registration.path}`);
  for (const gap of env.gaps ?? []) lines.push(`gap: ${typeof gap === "string" ? gap : JSON.stringify(gap)}`);
  for (const item of env.follow_up ?? []) lines.push(`follow_up: ${typeof item === "string" ? item : JSON.stringify(item)}`);
  return [{ type: "text", text: lines.join("\n") }];
}

export { OPERATIONS, makeExecute };
