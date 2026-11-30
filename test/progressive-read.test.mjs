import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

import {
  applyProgressiveRead,
  extractHeadingsFromFileOrBody,
  parseProgressiveReadOptions,
} from "../lib/progressive-read.js";
import { toParameterSpec } from "../lib/parameter-spec-adapter.js";
import { registerGoalTools } from "../lib/goal-tools.js";
import { registerMilestoneTools } from "../lib/milestone-tools.js";
import { registerIntentTools } from "../lib/intent-tools.js";
import { registerNormTools } from "../lib/norm-tools.js";
import { registerPitfallTools } from "../lib/pitfall-tools.js";
import { registerFrictionTools } from "../lib/friction-tools.js";
import { registerReportTools } from "../lib/report-tools.js";
import { registerProject } from "../lib/governed-projects.js";
import { createDataPathResolver } from "../lib/data-paths.js";

test("parseProgressiveReadOptions：校验互斥、空数组与可选前导 ## 归一化", () => {
  assert.deepEqual(parseProgressiveReadOptions({}), { ok: true, includeBody: true, sections: null });
  assert.deepEqual(parseProgressiveReadOptions({ include_body: false }), { ok: true, includeBody: false, sections: null });
  assert.deepEqual(
    parseProgressiveReadOptions({ sections: ["  ## 核心规则体系 ", "验证与遵从性检查", "核心规则体系"] }),
    { ok: true, includeBody: true, sections: ["核心规则体系", "验证与遵从性检查"] },
  );
  assert.equal(parseProgressiveReadOptions({ include_body: "false" }).ok, false);
  assert.equal(parseProgressiveReadOptions({ sections: [] }).ok, false);
  assert.equal(parseProgressiveReadOptions({ sections: ["  "] }).ok, false);
  assert.equal(parseProgressiveReadOptions({ include_body: false, sections: ["目标陈述"] }).ok, false);
});

test("extractHeadingsFromFileOrBody：CRLF、fenced 伪标题隔离与磁盘 1-based 行号精确对齐", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ldvh-prog-headings-"));
  try {
    const file = join(dir, "sample.md");
    const raw = [
      "---",
      "title: 测试标题",
      "status: active",
      "---",
      "",
      "# 测试标题",
      "",
      "## 第一段",
      "第一段内容",
      "```markdown",
      "## 伪标题不应切分",
      "```",
      "",
      "## 第二段",
      "第二段第一行",
      "第二段末行",
      "",
    ].join("\r\n");
    await writeFile(file, raw, "utf8");

    const extracted = await extractHeadingsFromFileOrBody({ filePath: file, body: "" });
    assert.equal(extracted.line_basis, "file");
    assert.equal(extracted.sections.length, 2);
    const lines = raw.split(/\r?\n/);

    const [s1, s2] = extracted.sections;
    assert.equal(s1.title, "第一段");
    assert.equal(lines[s1.start_line - 1], "## 第一段");
    assert.equal(lines[s1.end_line - 1], "```");

    assert.equal(s2.title, "第二段");
    assert.equal(lines[s2.start_line - 1], "## 第二段");
    assert.equal(lines[s2.end_line - 1], "第二段末行");

    const partial = await applyProgressiveRead({
      filePath: file,
      body: "# 测试标题\n\n## 第一段\n第一段内容\n\n## 第二段\n第二段第一行\n第二段末行",
      sections: ["第二段", "不存在段落"],
    });
    assert.equal(partial.outcome, "partial");
    assert.equal(partial.body_partial, true);
    assert.deepEqual(partial.matched_sections, ["第二段"]);
    assert.deepEqual(partial.missing_sections, ["不存在段落"]);
    assert.match(partial.body, /^# 测试标题\n\n## 第二段/);
    assert.doesNotMatch(partial.body, /第一段内容/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("applyProgressiveRead：无 H1 的 Report 节选不强造假 H1，且全未命中返回空 body", async () => {
  const reportBody = [
    "## 研究问题",
    "问题内容",
    "",
    "## 关键发现",
    "### 发现一",
    "细节",
  ].join("\n");
  const partial = await applyProgressiveRead({ body: reportBody, sections: ["关键发现"] });
  assert.equal(partial.outcome, "partial");
  assert.ok(partial.body.startsWith("## 关键发现"), `Report 无 H1 时不应强加 # ：${partial.body}`);

  const missed = await applyProgressiveRead({ body: reportBody, sections: ["未知章节"] });
  assert.equal(missed.outcome, "partial");
  assert.equal(missed.body, "");
  assert.deepEqual(missed.missing_sections, ["未知章节"]);
});

test("七类 ldvh_*_read 工具端到端：Schema 无被丢弃关键字、默认兼容、include_body=false 与 sections 渐进精读", async () => {
  const sandbox = await mkdtemp(join(tmpdir(), "ldvh-prog-tools-"));
  const dataDir = join(sandbox, "data");
  const projectDir = join(sandbox, "proj");
  const base = join(projectDir, "ldvh-base");
  try {
    await mkdir(dataDir, { recursive: true });
    for (const sub of ["milestones", "intents", "norms", "pitfalls", "frictions", "reports"]) {
      await mkdir(join(base, sub), { recursive: true });
    }
    const uids = {
      milestone: "11111111-1111-4111-8111-111111111111",
      intent: "22222222-2222-4222-8222-222222222222",
      norm: "33333333-3333-4333-8333-333333333333",
      pitfall: "44444444-4444-4444-8444-444444444444",
      friction: "55555555-5555-4555-8555-555555555555",
      report: "66666666-6666-4666-8666-666666666666",
    };

    await writeFile(join(base, "goal.md"), [
      "---",
      "goal_key: project-goal",
      "title: 测试目标",
      "status: active",
      "created_at: 2026-11-30T00:00:00.000Z",
      "change_log:",
      "  - at: 2026-11-30T00:00:00.000Z",
      "    provider: test",
      "    model: test",
      "    summary: init",
      "---",
      "",
      "# 测试目标",
      "",
      "## 目标陈述",
      "测试目标正文。",
      "",
      "## 约束",
      "不可破坏既有行为。",
      "",
    ].join("\n"), "utf8");

    await writeFile(join(base, "milestones", `milestone-${uids.milestone}.md`), [
      "---",
      `object_uid: ${uids.milestone}`,
      "fact_type_key: milestone",
      "title: 测试里程碑",
      "parent_goal: project-goal",
      "status: active",
      "criterion: 单测全部通过",
      "criterion_kind: executable-check",
      "alignment: 服务测试目标正文",
      "created_at: 2026-11-30T00:00:00.000Z",
      "change_log:",
      "  - at: 2026-11-30T00:00:00.000Z",
      "    provider: test",
      "    model: test",
      "    summary: init",
      "---",
      "",
      "# 测试里程碑",
      "",
      "## 达成条件",
      "单测全部通过",
      "",
      "## 对齐说明",
      "服务测试目标正文",
      "",
    ].join("\n"), "utf8");

    await writeFile(join(base, "intents", `intent-${uids.intent}.md`), [
      "---",
      `object_uid: ${uids.intent}`,
      "fact_type_key: intent",
      "title: 测试意图",
      "status: open",
      "question: 是否需要渐进读取？",
      "scope_boundary: 仅限读取工具",
      "purpose: 降低上下文开销",
      "summary: 测试意图摘要",
      `serves: ${uids.milestone}`,
      "priority: P2",
      "created_at: 2026-11-30T00:00:00.000Z",
      "change_log:",
      "  - at: 2026-11-30T00:00:00.000Z",
      "    provider: test",
      "    model: test",
      "    summary: init",
      "---",
      "",
      "# 测试意图",
      "",
      "## 当前理解",
      "测试意图摘要",
      "",
      "## 调查问题",
      "是否需要渐进读取？",
      "",
      "## 调查边界",
      "仅限读取工具",
      "",
    ].join("\n"), "utf8");

    await writeFile(join(base, "norms", `norm-${uids.norm}.md`), [
      "---",
      `object_uid: ${uids.norm}`,
      "fact_type_key: norm",
      "title: 测试规范",
      "status: active",
      "direction_key: test-norm",
      "created_at: 2026-11-30T00:00:00.000Z",
      "change_log:",
      "  - at: 2026-11-30T00:00:00.000Z",
      "    provider: test",
      "    model: test",
      "    summary: init",
      "---",
      "",
      "# 测试规范",
      "",
      "## 方向定位与适用范围",
      "管什么：测试定位。何时查阅：测试时查阅。",
      "",
      "## 核心规则体系",
      "规则核心内容。",
      "",
      "## 约束与反模式",
      "禁止绕过。",
      "",
      "## 验证与遵从性检查",
      "跑单测。",
      "",
    ].join("\n"), "utf8");

    await writeFile(join(base, "pitfalls", `pitfall-${uids.pitfall}.md`), [
      "---",
      `object_uid: ${uids.pitfall}`,
      "fact_type_key: pitfall",
      "title: 测试经验",
      "status: active",
      "scope: 测试模块",
      "created_at: 2026-11-30T00:00:00.000Z",
      "change_log:",
      "  - at: 2026-11-30T00:00:00.000Z",
      "    provider: test",
      "    model: test",
      "    summary: init",
      "---",
      "",
      "# 测试经验",
      "",
      "## 症状",
      "症状说明",
      "",
      "## 触发条件",
      "触发条件",
      "",
      "## 根因",
      "根因说明",
      "",
      "## 解决",
      "解决步骤",
      "",
      "## 规避",
      "规避方法",
      "",
      "## 验证",
      "验证结果",
      "",
      "## 影响与适用范围",
      "测试模块",
      "",
    ].join("\n"), "utf8");

    await writeFile(join(base, "frictions", `friction-${uids.friction}.md`), [
      "---",
      `object_uid: ${uids.friction}`,
      "fact_type_key: friction",
      "title: 测试摩擦",
      "status: open",
      "phenomenon: 测试偶发超时",
      "occurrence:",
      "  count: 3",
      "  first_at: 2026-11-30T00:00:00.000Z",
      "  last_at: 2026-11-30T00:00:00.000Z",
      "created_at: 2026-11-30T00:00:00.000Z",
      "change_log:",
      "  - at: 2026-11-30T00:00:00.000Z",
      "    provider: test",
      "    model: test",
      "    summary: init",
      "---",
      "",
      "# 测试摩擦",
      "",
      "## 现象",
      "测试偶发超时",
      "",
      "## 入账依据",
      "三次日志。",
      "",
    ].join("\n"), "utf8");

    await writeFile(join(base, "reports", `report-${uids.report}.md`), [
      "---",
      `object_uid: ${uids.report}`,
      "fact_type_key: report",
      "title: 测试报告",
      "status: active",
      "report_form: summary",
      "research_question: 报告渐进读取是否成立？",
      "research_purpose: 核对按节读取",
      "stopping_reason: sufficient",
      "confirmed_statements:",
      "  - 结论一",
      "created_at: 2026-11-30T00:00:00.000Z",
      "change_log:",
      "  - at: 2026-11-30T00:00:00.000Z",
      "    provider: test",
      "    model: test",
      "    summary: init",
      "---",
      "",
      "## 研究问题",
      "报告渐进读取是否成立？",
      "",
      "## 关键发现",
      "### 结论一",
      "成立。",
      "",
    ].join("\n"), "utf8");

    const dataPath = createDataPathResolver(dataDir);
    await execFileAsync("git", ["init", "-b", "main"], { cwd: projectDir });
    await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: projectDir });
    await execFileAsync("git", ["config", "user.name", "Test User"], { cwd: projectDir });
    await execFileAsync("git", ["add", "."], { cwd: projectDir });
    await execFileAsync("git", ["commit", "-m", "init"], { cwd: projectDir });
    await registerProject(dataPath, { id: "proj", path: projectDir });

    const tools = new Map();
    const ctx = {
      tools: {
        register(desc) {
          tools.set(desc.name, desc);
          return () => tools.delete(desc.name);
        },
      },
    };
    const deps = { dshHomePath: dataPath };
    registerGoalTools(ctx, deps);
    registerMilestoneTools(ctx, deps);
    registerIntentTools(ctx, deps);
    registerNormTools(ctx, deps);
    registerPitfallTools(ctx, deps);
    registerFrictionTools(ctx, deps);
    registerReportTools(ctx, deps);

    const exec = { agent: { session: { header: { cwd: projectDir } } } };

    const cases = [
      { tool: "ldvh_goal_read", baseArgs: {}, section: "目标陈述" },
      { tool: "ldvh_milestone_read", baseArgs: { object_uid: uids.milestone }, section: "达成条件" },
      { tool: "ldvh_intent_read", baseArgs: { object_uid: uids.intent }, section: "当前理解" },
      { tool: "ldvh_norm_read", baseArgs: { object_uid: uids.norm }, section: "核心规则体系" },
      { tool: "ldvh_pitfall_read", baseArgs: { object_uid: uids.pitfall }, section: "根因" },
      { tool: "ldvh_friction_read", baseArgs: { object_uid: uids.friction }, section: "现象" },
      { tool: "ldvh_report_read", baseArgs: { object_uid: uids.report }, section: "关键发现" },
    ];

    for (const c of cases) {
      const desc = tools.get(c.tool);
      assert.ok(desc, `${c.tool} 必须已注册`);
      const adapted = toParameterSpec(desc.inputJsonSchema ?? desc.parameters ?? {});
      assert.deepEqual(
        adapted?.droppedDuringAdaptation ?? [],
        [],
        `${c.tool} schema 不得包含会被 parameter-spec-adapter 静默丢弃的关键字`,
      );

      // 1) 默认读取保持 completed
      const fullRes = await desc.execute({ ...c.baseArgs }, exec);
      assert.equal(fullRes.envelope.outcome, "completed", `${c.tool} 默认读取应为 completed`);
      assert.ok(typeof fullRes.envelope.result.body === "string" && fullRes.envelope.result.body.length > 0);
      assert.ok(Array.isArray(fullRes.envelope.result.headings) && fullRes.envelope.result.headings.length >= 2);
      assert.equal(fullRes.envelope.result.line_basis, "file");

      // 2) include_body: false -> partial + 省略正文 + 渲染可见目录
      const metaRes = await desc.execute({ ...c.baseArgs, include_body: false }, exec);
      assert.equal(metaRes.envelope.outcome, "partial", `${c.tool} include_body=false 应为 partial`);
      assert.equal("body" in metaRes.envelope.result, false, `${c.tool} include_body=false 不得返回 body`);
      assert.equal(metaRes.envelope.result.body_omitted, true);
      const metaRendered = desc.output.render(c.baseArgs, metaRes)[0].text;
      assert.match(metaRendered, /headings/);
      assert.match(metaRendered, /body_omitted/);

      // 3) sections 按节读取 + 缺失节披露
      const secRes = await desc.execute({ ...c.baseArgs, sections: [c.section, "不存在章节"] }, exec);
      assert.equal(secRes.envelope.outcome, "partial", `${c.tool} sections 应为 partial`);
      assert.equal(secRes.envelope.result.body_partial, true);
      assert.deepEqual(secRes.envelope.result.matched_sections, [c.section]);
      assert.deepEqual(secRes.envelope.result.missing_sections, ["不存在章节"]);
      assert.match(secRes.envelope.result.body, new RegExp(`## ${c.section}`));
      const secRendered = desc.output.render(c.baseArgs, secRes)[0].text;
      assert.match(secRendered, /body_partial/);

      // 4) 互斥参数 fail-closed
      const badRes = await desc.execute({ ...c.baseArgs, include_body: false, sections: [c.section] }, exec);
      assert.equal(badRes.envelope.outcome, "invalid_request");
    }
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});
