import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { handleCodexHook } from "../hooks/codex.mjs";
import { createCodexHostSeams } from "../lib/codex-host-seams.js";
import { createDataPathResolver } from "../lib/data-paths.js";
import { createExperienceArming } from "../lib/experience-arming.js";
import { createGoalObject } from "../lib/goal-writer.js";
import { ensureRegistrationCarrier, registerProject } from "../lib/governed-projects.js";
import { createPitfallObject } from "../lib/pitfall-writer.js";
import { testSignature, withTemp } from "./helpers.mjs";

const run = promisify(execFile);

test("Codex reuses governed recall across new turns, and suppresses it outside the project", async () => {
  await withTemp("ldvh-codex-recall-", async (root) => {
    const project = join(root, "project");
    const dataPath = createDataPathResolver(join(root, "data"));
    await mkdir(project);
    await run("git", ["init", "-q", project]);
    await ensureRegistrationCarrier(dataPath);
    const registration = await registerProject(dataPath, { id: "codex-recall", path: project });
    assert.ok(registration.ok, JSON.stringify(registration));
    assert.ok((await createGoalObject({
      factSourceRoot: join(project, "ldvh-base"),
      frontmatterDraft: { title: "回合召回测试", status: "active" },
      bodyMarkdown: "## 目标陈述\n\n逐轮验证所用目标 rcl-vine-82。",
      sessionSignature: testSignature(),
    })).ok);
    const hook = {
      hook_event_name: "UserPromptSubmit", session_id: "test-codex",
      cwd: project, prompt: "修改保存逻辑并检验暂态错误处理。",
    };
    const a = await handleCodexHook({ ...hook, turn_id: "a" }, { dataPath });
    const b = await handleCodexHook({ ...hook, turn_id: "b" }, { dataPath });
    assert.match(a.hookSpecificOutput.additionalContext, /rcl-vine-82/);
    assert.match(b.hookSpecificOutput.additionalContext, /rcl-vine-82/);
    assert.deepEqual(await handleCodexHook({ ...hook, cwd: root, turn_id: "c" }, { dataPath }), {});
  });
});

test("Codex review agents must start without the parent conversation", async () => {
  const event = {
    hook_event_name: "PreToolUse", session_id: "host", cwd: process.cwd(),
    tool_name: "collaborationspawn_agent",
    tool_input: { agent_type: "ldvh-post-work-reviewer", fork_turns: "all" },
  };
  assert.equal((await handleCodexHook(event)).hookSpecificOutput.permissionDecision, "deny");
  assert.deepEqual(await handleCodexHook({ ...event, tool_input: { ...event.tool_input, fork_turns: "none" } }), {});
});

test("Codex recalls a new path once after a shell tool touches it", async () => {
  await withTemp("ldvh-codex-path-", async (root) => {
    const project = join(root, "project");
    const dataPath = createDataPathResolver(join(root, "data"));
    await mkdir(join(project, "src"), { recursive: true });
    await run("git", ["init", "-q", project]);
    await ensureRegistrationCarrier(dataPath);
    assert.ok((await registerProject(dataPath, { id: "codex-path", path: project })).ok);
    const title = "copperfold-5913";
    const scope = "Only src/copperfold.txt.";
    assert.ok((await createPitfallObject({
      factSourceRoot: join(project, "ldvh-base"),
      frontmatterDraft: { title, scope, status: "active", trigger_signal: scope },
      bodyMarkdown: [
        "## 症状", "Output disappears.", "## 触发条件", "Repeated writes.", "## 根因", "Reused destination.",
        "## 解决", "Allocate unique paths.", "## 规避", "Check ownership.", "## 验证", "Count outputs.",
        "## 影响与适用范围", scope,
      ].join("\n\n"),
      sessionSignature: testSignature(),
    })).ok);

    const turn = { session_id: "test-codex-path", cwd: project, turn_id: "change" };
    const opening = await handleCodexHook({ ...turn, hook_event_name: "UserPromptSubmit", prompt: "新增内容" }, { dataPath });
    assert.doesNotMatch(opening.hookSpecificOutput.additionalContext, /copperfold-5913/);
    await writeFile(join(project, "src", "copperfold.txt"), "isolated output");
    const shell = { ...turn, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "node local-fixture.cjs" } };
    const first = await handleCodexHook(shell, { dataPath });
    assert.match(first.hookSpecificOutput.additionalContext, /copperfold-5913/);
    assert.deepEqual(await handleCodexHook(shell, { dataPath }), {});
  });
});

test("a Codex recorder authorization has only one winner even across hook processes", async () => {
  await withTemp("ldvh-codex-arming-", async (root) => {
    const dshHomePath = createDataPathResolver(root);
    const parentSessionId = "parent";
    const projectPath = join(root, "project");
    const ledger = () => createExperienceArming({ dshHomePath });
    await ledger().arm({ parentSessionId, projectPath, purpose: "QA fixture" });
    const attempts = await Promise.all(["child-a", "child-b"].map((childSessionId) =>
      ledger().bindForChildAtomically({ parentSessionId, projectPath, childSessionId })));
    assert.equal(attempts.filter((result) => result.ok).length, 1);
    const readBack = ledger();
    await readBack.load();
    assert.equal(["child-a", "child-b"].filter((childSessionId) =>
      readBack.verifyWrite({ childSessionId, projectPath }).ok).length, 1);
  });
});

test("Codex records an elicited choice and reuses it without asking again", async () => {
  await withTemp("ldvh-codex-ask-", async (root) => {
    const seams = createCodexHostSeams(createDataPathResolver(root));
    let asked = 0;
    const agent = {
      session: { header: { id: "native", cwd: root } },
      async elicitLdvhChoice(_question, choices) {
        asked += 1;
        return { action: "accept", content: { choice: choices[0] } };
      },
    };
    const request = {
      task: "验收保存逻辑", point: "post-work", conclusion_summary: "已完成保存失败重试一次实现并通过验证。", enabled: true, agent,
    };
    const result = await seams.requestReviewAsk(request);
    assert.equal(result.decision, "review");
    assert.equal(result.asked, true);
    assert.equal((await seams.requestReviewAsk(request)).reused, true);
    assert.equal(asked, 1);
  });
});
