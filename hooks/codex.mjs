import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createDataPathResolver } from "../lib/data-paths.js";
import { CODEX_EXPERIENCE_AGENT, CODEX_LDVH_AGENTS } from "../lib/codex-agent-roles.js";
import { createExperienceArming } from "../lib/experience-arming.js";
import { appendGateEvent } from "../lib/gate-events.js";
import { resolveGovernanceScope } from "../lib/governance-scope.js";
import { guidanceTextFor, noticeTextFor } from "../lib/guidance-text.js";
import { buildGoalAnchorForRoot, GOAL_ANCHOR_BUDGET_CHARS } from "../lib/goal-anchor.js";
import { repairGovernedProjectHooks } from "../lib/hook-repair.js";
import { createHookEngine } from "./hook-engine.js";

const REPO_ROOT = resolve(dirname(dirname(fileURLToPath(import.meta.url))));

function context(hookEventName, additionalContext) {
  return additionalContext ? { hookSpecificOutput: { hookEventName, additionalContext } } : {};
}

const EXTENSIONLESS_FILENAMES = new Set([
  "Dockerfile", "Makefile", "Jenkinsfile", "Procfile", "Rakefile",
  "Gemfile", "BUILD", "WORKSPACE", "Caddyfile", "Vagrantfile", "Containerfile",
]);

function isCandidateFilePath(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith("-") || /^https?:\/\//i.test(trimmed)) return false;
  if (/\.[a-z0-9]{1,12}$/i.test(trimmed)) return true;
  if (/[\\/]/.test(trimmed) && !/^\s*$/.test(trimmed)) return true;
  return EXTENSIONLESS_FILENAMES.has(trimmed);
}

function toolPaths(payload) {
  const command = payload.tool_input?.command ?? payload.tool_input?.patch ?? "";
  if (typeof command !== "string") return [];
  if (payload.tool_name === "apply_patch") {
    return [...command.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)]
      .map((match) => match[1].trim()).slice(0, 20);
  }
  const tokens = command.matchAll(/"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s"';|&<>()]+)/gu);
  const paths = [];
  for (const match of tokens) {
    const value = match[1] ?? match[2] ?? match[3];
    if (isCandidateFilePath(value)) paths.push(value.trim());
    if (paths.length >= 20) break;
  }
  return paths;
}

function toolSnippets(payload) {
  if (payload.tool_name !== "apply_patch") return [];
  const patch = payload.tool_input?.patch;
  if (typeof patch !== "string" || patch.trim().length === 0) return [];
  const added = patch
    .split(/\r?\n/)
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
    .map((line) => line.slice(1))
    .join("\n")
    .trim();
  return added ? [added.slice(0, 4000)] : [];
}

export async function handleCodexHook(payload, { dataPath = createDataPathResolver() } = {}) {
  const { hook_event_name: event, session_id: conversationId, turn_id: turnId, cwd } = payload;
  if (!conversationId || !cwd) return {};
  if (event === "UserPromptSubmit") {
    const result = await createHookEngine({ dataPath }).handlePreInvocation({
      cwd, conversationId, turnId, lastUserInput: payload.prompt,
    });
    return context(event, result.injectSteps?.map((step) => step.systemMessage.systemMessage).join("\n\n"));
  }
  if (event === "PostToolUse") {
    if (payload.agent_id || !["apply_patch", "Bash"].includes(payload.tool_name)) return {};
    return context(event, await createHookEngine({ dataPath }).handlePathRecall({
      cwd,
      conversationId,
      turnId,
      paths: toolPaths(payload),
      contentSnippets: toolSnippets(payload),
      includeGitChanges: payload.tool_name === "Bash",
    }));
  }
  if (event === "PreToolUse") {
    const input = payload.tool_input ?? {};
    const noFork = input.fork_turns === "none" || (input.fork_turns === undefined && input.fork_context === false);
    if (!payload.tool_name?.endsWith("spawn_agent") || !CODEX_LDVH_AGENTS.includes(input.agent_type) || noFork) return {};
    return {
      hookSpecificOutput: {
        hookEventName: event, permissionDecision: "deny",
        permissionDecisionReason: "LDVH 独立代理须使用 fork_turns=\"none\"，仅传入这次明确交接的材料。",
      },
    };
  }

  const scope = await resolveGovernanceScope(dataPath, cwd);
  const log = (tool, status, codes, detail) => appendGateEvent(dataPath, {
    tool, status, codes, detail, sessionId: conversationId, turnId, cwd, source: "hook",
    ...(payload.agent_id ? { parentSessionId: conversationId, agentId: payload.agent_id } : {}),
  }).catch(() => {});
  if (event === "SessionStart") {
    if (scope.state === "not_governed") return {};
    if (scope.state === "governed" && typeof scope.project?.path === "string" && scope.project.path.length > 0) {
      try {
        await repairGovernedProjectHooks({
          dshHomePath: dataPath,
          sourceRoot: REPO_ROOT,
          projectRoot: scope.project.path,
        });
      } catch {
        // 启动自修失败不阻断 Codex 会话启动
      }
    }
    await log("hook:session_start", "completed", [scope.state], "Codex");
    const guidance = guidanceTextFor(scope.state);
    let anchorText = "";
    if (scope.state === "governed" && typeof scope.project?.path === "string" && scope.project.path.length > 0) {
      try {
        const anchor = await buildGoalAnchorForRoot({
          root: scope.project.path,
          budgetChars: GOAL_ANCHOR_BUDGET_CHARS,
        });
        if (anchor?.text) {
          anchorText = anchor.text;
          await createHookEngine({ dataPath }).markSessionGoalInjected(conversationId);
        }
      } catch {
        // 目标锚点构建失败不阻断 Codex 会话启动
      }
    }
    return context(event, [
      noticeTextFor(scope),
      guidance,
      anchorText,
      scope.state === "governed" ? "Codex 接入：高风险写入按工具提示完成人员确认；坑点记录使用 ldvh-experience-recorder（fork_turns=\"none\"）。" : "",
    ].filter(Boolean).join("\n\n"));
  }
  if (scope.state !== "governed" || !CODEX_LDVH_AGENTS.includes(payload.agent_type)) return {};
  if (event === "SubagentStart") {
    if (payload.agent_type === CODEX_EXPERIENCE_AGENT) {
      const arming = createExperienceArming({ dshHomePath: dataPath });
      const result = await arming.bindForChildAtomically({
        parentSessionId: conversationId, childSessionId: payload.agent_id, projectPath: scope.project.path,
      });
      await log("hook:subagent_start", result.ok ? "completed" : "rejected",
        [payload.agent_type, result.ok ? "arming_bound" : result.reason], payload.agent_id);
      return context(event, result.ok
        ? "LDVH 已将主会话的经验记录授权绑定到当前子会话。只允许创建交接材料对应的 Pitfall。"
        : "当前子会话没有有效的 LDVH 经验记录授权。请把未能记录的原因交回主控。");
    }
    await log("hook:subagent_start", "completed", [payload.agent_type], payload.agent_id);
  }
  if (event === "SubagentStop") {
    await log("hook:subagent_stop", "completed", [payload.agent_type], payload.agent_id);
  }
  return {};
}

export async function runCodexHook() {
  try {
    let input = "";
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) input += chunk;
    process.stdout.write(JSON.stringify(await handleCodexHook(JSON.parse(input))));
  } catch (error) {
    process.stderr.write("[LDVH Codex Hook] " + String(error?.message ?? error) + "\n");
    process.exitCode = 1;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await runCodexHook();
}
