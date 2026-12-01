import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const execFileAsync = promisify(execFile);
const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

async function initTempGitRepo(rootDir) {
  await execFileAsync("git", ["init", "-b", "main"], { cwd: rootDir });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: rootDir });
  await execFileAsync("git", ["config", "user.name", "Test User"], { cwd: rootDir });
  await writeFile(join(rootDir, "README.md"), "# temp\n", "utf8");
  await execFileAsync("git", ["add", "README.md"], { cwd: rootDir });
  await execFileAsync("git", ["commit", "-m", "chore: init"], { cwd: rootDir });
}

test("MCP Server 端到端闭环：30 工具列表、管辖判定、CLI 安装、Goal 读写与双模式 Human Gate", async () => {
  const sandbox = await mkdtemp(join(tmpdir(), "ldvh-mcp-e2e-"));
  const dataDir = join(sandbox, "plugin-data");
  const projectDir = join(sandbox, "demo-repo");
  await mkdir(dataDir, { recursive: true });
  await mkdir(projectDir, { recursive: true });
  await initTempGitRepo(projectDir);

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(REPO_ROOT, "server", "mcp-server.js")],
    env: {
      ...process.env,
      PLUGIN_ROOT: REPO_ROOT,
      LDVH_DATA_DIR: dataDir,
      LDVH_DEFAULT_CWD: projectDir,
    },
  });
  const client = new Client({ name: "ldvh-test-client", version: "1.0.0" });

  try {
    await client.connect(transport);

    const listRes = await client.listTools();
    const modelTools = listRes.tools.filter((t) => !(t._meta?.ui?.visibility?.length === 1 && t._meta.ui.visibility[0] === "app"));
    const appOnlyTools = listRes.tools.filter((t) => t._meta?.ui?.visibility?.length === 1 && t._meta.ui.visibility[0] === "app");
    assert.equal(modelTools.length, 30, `预期恰好 30 个模型可见工具，实际 ${modelTools.length}`);
    assert.deepEqual(appOnlyTools.map((t) => t.name), ["ldvh_app_api_proxy"]);
    const names = new Set(modelTools.map((tool) => tool.name));
    for (const removed of ["ldvh_probe_host_automation", "ldvh_inspect_loaded_modules", "ldvh_collect_subagent_results", "ldvh_read_specification_candidates", "ldvh_read_specification_content", "ldvh_friction_list", "ldvh_friction_read", "ldvh_friction_write", "ldvh_friction_record_observation"]) {
      assert.equal(names.has(removed), false, `${removed} 已被清理，不应再出现`);
    }
    assert.ok(names.has("ldvh_open_dashboard"), "缺少 ldvh_open_dashboard");
    assert.ok(names.has("ldvh_review_ask"), "缺少 ldvh_review_ask");
    assert.ok(names.has("ldvh_session_signature"), "缺少 ldvh_session_signature");

    const sigRes = await client.callTool({
      name: "ldvh_session_signature",
      arguments: {
        _ldvh_context: { cwd: projectDir, conversationId: "conv-1", modelName: "gemini-2.5-pro", providerName: "google" },
      },
    });
    assert.ok(!sigRes.isError, "ldvh_session_signature 不应报错");
    const sigText = sigRes.content?.map((c) => c.text).join("\n") ?? "";
    assert.match(sigText, /provider:/);
    assert.match(sigText, /model:/);
    for (const op of ["read", "list", "precheck_create", "write"]) {
      assert.ok(names.has(`ldvh_intent_${op}`), `缺少 ldvh_intent_${op}`);
      assert.ok(names.has(`ldvh_milestone_${op}`), `缺少 ldvh_milestone_${op}`);
      assert.equal(names.has(`ldvh_spark_${op}`), false, `ldvh_spark_${op} 已更名为 ldvh_intent_${op}`);
      assert.equal(names.has(`ldvh_subgoal_${op}`), false, `ldvh_subgoal_${op} 已更名为 ldvh_milestone_${op}`);
    }
    for (const tool of modelTools) {
      assert.equal(tool.inputSchema?.type, "object", `${tool.name} 缺少 object inputSchema`);
      assert.ok(tool.inputSchema?.properties?._ldvh_context, `${tool.name} 缺少 _ldvh_context 属性`);
    }

    // 1. 未登记前应返回 not_governed
    const beforeScope = await client.callTool({
      name: "ldvh_resolve_governance_scope",
      arguments: {
        _ldvh_context: { cwd: projectDir, conversationId: "conv-1", modelName: "gemini-2.5-pro" },
      },
    });
    const beforeText = beforeScope.content.map((c) => c.text).join("\n");
    assert.match(beforeText, /not_governed/);

    // 2. 通过 CLI 安装管辖项目（含 --human-confirmed）
    const cliResult = await execFileAsync(
      process.execPath,
      [
        join(REPO_ROOT, "cli", "ldvh.mjs"),
        "governed-project",
        "install",
        "--project",
        projectDir,
        "--id",
        "demo",
        "--human-confirmed",
      ],
      { env: { ...process.env, LDVH_DATA_DIR: dataDir } },
    );
    const parsedCli = JSON.parse(cliResult.stdout);
    assert.equal(parsedCli.ok, true);

    // 3. 登记后应返回 governed
    const afterScope = await client.callTool({
      name: "ldvh_resolve_governance_scope",
      arguments: {
        _ldvh_context: { cwd: projectDir, conversationId: "conv-1", modelName: "gemini-2.5-pro" },
      },
    });
    assert.match(afterScope.content.map((c) => c.text).join("\n"), /governed/);

    // 4. 能力发现正常（且已移除废弃的规范工具）
    const caps = await client.callTool({
      name: "ldvh_discover_capabilities",
      arguments: {
        _ldvh_context: { cwd: projectDir, conversationId: "conv-1", modelName: "gemini-2.5-pro" },
      },
    });
    const capsText = caps.content.map((c) => c.text).join("\n");
    assert.match(capsText, /completed/);
    assert.doesNotMatch(capsText, /ldvh_read_specification_candidates/);

    // 5. Goal 创建与回读闭环
    const goalCreate = await client.callTool({
      name: "ldvh_goal_write",
      arguments: {
        action: "create",
        frontmatter_draft: {
          title: "Stage 1 MCP 闭环目标",
          status: "active",
        },
        body_markdown: "## 目标陈述\n验证 Antigravity LDVH MCP 工具闭环。",
        _ldvh_context: { cwd: projectDir, conversationId: "conv-1", modelName: "gemini-2.5-pro" },
      },
    });
    assert.match(goalCreate.content.map((c) => c.text).join("\n"), /completed/);

    const goalRead = await client.callTool({
      name: "ldvh_goal_read",
      arguments: {
        _ldvh_context: { cwd: projectDir, conversationId: "conv-1", modelName: "gemini-2.5-pro" },
      },
    });
    const goalReadText = goalRead.content.map((c) => c.text).join("\n");
    assert.match(goalReadText, /Stage 1 MCP 闭环目标/);
    assert.match(goalReadText, /"goal_key": "project-goal"/);

    // 5.5 创建 Milestone（precheck -> create）作为 Intent 的 serves 目标
    const milestoneDraft = {
      title: "验证 Stage 1 里程碑",
      parent_goal: "project-goal",
      criterion: "MCP 端到端测试全部通过",
      criterion_kind: "closure-records",
      alignment: "验证 Antigravity LDVH MCP 工具闭环。",
    };
    const milestoneBody = [
      "## 达成条件",
      "",
      "MCP 端到端测试全部通过",
      "",
      "## 对齐说明",
      "",
      "验证 Antigravity LDVH MCP 工具闭环。",
      "",
    ].join("\n");
    const milestonePrecheck = await client.callTool({
      name: "ldvh_milestone_precheck_create",
      arguments: {
        frontmatter_draft: milestoneDraft,
        body_markdown: milestoneBody,
        _ldvh_context: { cwd: projectDir, conversationId: "conv-1", modelName: "gemini-2.5-pro" },
      },
    });
    const milestonePreText = milestonePrecheck.content.map((c) => c.text).join("\n");
    const milestoneFpMatch = /candidate_fingerprint:\s*([0-9a-f]+)/i.exec(milestonePreText)
      ?? /"candidate_fingerprint"\s*:\s*"([0-9a-f]+)"/i.exec(milestonePreText);
    assert.ok(milestoneFpMatch !== null, `未从 milestone precheck 取得 candidate_fingerprint:\n${milestonePreText}`);

    const milestoneCreate = await client.callTool({
      name: "ldvh_milestone_write",
      arguments: {
        action: "create",
        frontmatter_draft: milestoneDraft,
        body_markdown: milestoneBody,
        expected_candidate_fingerprint: milestoneFpMatch[1],
        _ldvh_context: { cwd: projectDir, conversationId: "conv-1", modelName: "gemini-2.5-pro" },
      },
    });
    const milestoneCreateText = milestoneCreate.content.map((c) => c.text).join("\n");
    assert.match(milestoneCreateText, /completed/);
    const milestoneUidMatch = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(milestoneCreateText);
    assert.ok(milestoneUidMatch !== null, `未从 milestone create 取得 object_uid:\n${milestoneCreateText}`);

    // 6. Human Gate fail-closed：Intent 先过 precheck 拿到 candidate_fingerprint，再验证 write 无审批必拒、有审批放行
    const intentDraft = {
      title: "验证 Intent Human Gate",
      summary: "验证 Intent 创建与 PreToolUse force_ask 门禁闭环。",
      status: "open",
      priority: "P2",
      serves: milestoneUidMatch[1],
      question: "是否验证 PreToolUse force_ask 门禁？",
      scope_boundary: "仅验证测试仓库",
      purpose: "验证 Intent Human Gate",
    };
    const intentBody = [
      "## 当前理解",
      "",
      "验证 Antigravity PreToolUse force_ask 对 Intent 创建的门禁拦截与放行。",
      "",
      "## 调查问题",
      "",
      "是否验证 PreToolUse force_ask 门禁？",
      "",
      "## 调查边界",
      "",
      "仅验证测试仓库",
      "",
    ].join("\n");
    const dedupResult = "已执行 ldvh_intent_list，当前无同类 Intent。";

    const intentPrecheck = await client.callTool({
      name: "ldvh_intent_precheck_create",
      arguments: {
        frontmatter_draft: intentDraft,
        body_markdown: intentBody,
        dedup_result: dedupResult,
        _ldvh_context: { cwd: projectDir, conversationId: "conv-1", modelName: "gemini-2.5-pro" },
      },
    });
    const precheckText = intentPrecheck.content.map((c) => c.text).join("\n");
    const fpMatch = /candidate_fingerprint:\s*([0-9a-f]+)/i.exec(precheckText)
      ?? /"candidate_fingerprint"\s*:\s*"([0-9a-f]+)"/i.exec(precheckText);
    assert.ok(fpMatch !== null, `未从 precheck 结果取得 candidate_fingerprint:\n${precheckText}`);

    const intentArgs = {
      action: "create",
      dedup_result: dedupResult,
      expected_candidate_fingerprint: fpMatch[1],
      frontmatter_draft: intentDraft,
      body_markdown: intentBody,
    };

    const intentDenied = await client.callTool({
      name: "ldvh_intent_write",
      arguments: {
        ...intentArgs,
        _ldvh_context: {
          cwd: projectDir,
          conversationId: "conv-1",
          modelName: "gemini-2.5-pro",
          humanApprovedViaHook: false,
        },
      },
    });
    assert.match(intentDenied.content.map((c) => c.text).join("\n"), /rejected/);

    const intentBypassBlocked = await client.callTool({
      name: "ldvh_intent_write",
      arguments: {
        ...intentArgs,
        human_confirmed: true,
        _ldvh_context: {
          cwd: projectDir,
          conversationId: "conv-1",
          modelName: "gemini-2.5-pro",
          humanApprovedViaHook: false,
        },
      },
    });
    assert.match(intentBypassBlocked.content.map((c) => c.text).join("\n"), /rejected/, "Antigravity Hook 环境下不得以 human_confirmed 绕过 force_ask");

    const nonHookDraft = { ...intentDraft, title: "无Hook宿主显式确认测试" };
    const nonHookPrecheck = await client.callTool({
      name: "ldvh_intent_precheck_create",
      arguments: {
        dedup_result: dedupResult,
        frontmatter_draft: nonHookDraft,
        body_markdown: intentBody,
      },
    });
    const nonHookPrecheckText = nonHookPrecheck.content.map((c) => c.text).join("\n");
    const nonHookFpMatch = /candidate_fingerprint:\s*([0-9a-f]+)/i.exec(nonHookPrecheckText)
      ?? /"candidate_fingerprint"\s*:\s*"([0-9a-f]+)"/i.exec(nonHookPrecheckText);
    assert.ok(nonHookFpMatch !== null, `未从 nonHook precheck 结果取得 candidate_fingerprint:\n${nonHookPrecheckText}`);
    const nonHookArgs = {
      action: "create",
      dedup_result: dedupResult,
      expected_candidate_fingerprint: nonHookFpMatch[1],
      frontmatter_draft: nonHookDraft,
      body_markdown: intentBody,
    };

    const nonHookDenied = await client.callTool({
      name: "ldvh_intent_write",
      arguments: nonHookArgs,
    });
    const nonHookDeniedText = nonHookDenied.content.map((c) => c.text).join("\n");
    assert.match(nonHookDeniedText, /rejected/);
    assert.doesNotMatch(nonHookDeniedText, /Antigravity PreToolUse/, "无 Hook 宿主报错不得误提 Antigravity");

    const nonHookConfirmed = await client.callTool({
      name: "ldvh_intent_write",
      arguments: {
        ...nonHookArgs,
        human_confirmed: true,
      },
    });
    assert.match(nonHookConfirmed.content.map((c) => c.text).join("\n"), /completed/);

    const intentAllowed = await client.callTool({
      name: "ldvh_intent_write",
      arguments: {
        ...intentArgs,
        _ldvh_context: {
          cwd: projectDir,
          conversationId: "conv-1",
          modelName: "gemini-2.5-pro",
          humanApprovedViaHook: true,
        },
      },
    });
    assert.match(intentAllowed.content.map((c) => c.text).join("\n"), /completed/);
  } finally {
    try { await client.close(); } catch { /* ignore */ }
    await rm(sandbox, { recursive: true, force: true });
  }
});
