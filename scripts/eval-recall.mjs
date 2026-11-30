import assert from "node:assert/strict";
import process from "node:process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { buildGoalAnchorForRoot } from "../lib/goal-anchor.js";
import { buildRecallInjection, classifyEntry } from "../lib/recall-injection.js";
import { matchRuntimeCarriers } from "../lib/runtime-carrier-reader.js";
import { recallByFilePaths, recallForAction } from "../lib/source-recall.js";

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

async function seedEvalRepo(root) {
  await mkdir(join(root, "ldvh-base", "milestones"), { recursive: true });
  await mkdir(join(root, "ldvh-base", "norms"), { recursive: true });
  await mkdir(join(root, "ldvh-base", "pitfalls"), { recursive: true });
  await mkdir(join(root, "ldvh-base", "frictions"), { recursive: true });
  await mkdir(join(root, "ldvh-base", "reports"), { recursive: true });

  await writeFile(join(root, "ldvh-base", "goal.md"), [
    "---",
    "object_uid: goal-00000001",
    "fact_type_key: goal",
    "title: 打造高可靠多宿主 AI 协作治理底座",
    "status: active",
    "created_at: 2026-11-01T00:00:00.000Z",
    "---",
    "",
    "## 目标陈述",
    "让多宿主 AI 编程过程可追溯、有防线、越用越稳。",
  ].join("\n"), "utf8");

  await writeFile(join(root, "ldvh-base", "milestones", "milestone-11111111.md"), [
    "---",
    "object_uid: milestone-11111111",
    "fact_type_key: milestone",
    "title: 发布 0.1.0 并保障双源召回高精度",
    "status: active",
    "parent_goal: goal-00000001",
    "criterion: 双平台 CI 全绿且召回基准测试全部通过",
    "criterion_kind: closure-records",
    "created_at: 2026-11-10T00:00:00.000Z",
    "---",
    "",
    "## 达成条件",
    "完成双源召回优先级重构并通过基准评测。",
  ].join("\n"), "utf8");

  await writeFile(join(root, "ldvh-base", "norms", "norm-22222222.md"), [
    "---",
    "object_uid: norm-22222222",
    "fact_type_key: norm",
    "title: 禁止直接修改支付网关签名逻辑",
    "status: active",
    "direction_key: payment-signature-guard",
    "created_at: 2026-11-02T00:00:00.000Z",
    "---",
    "",
    "# 禁止直接修改支付网关签名逻辑",
    "",
    "## 方向定位与适用范围",
    "管什么：所有支付网关签名变更均须经过安全校验。何时查阅：修改 src/payment/signature.ts 时查阅。",
  ].join("\n"), "utf8");

  await writeFile(join(root, "ldvh-base", "pitfalls", "pitfall-33333333.md"), [
    "---",
    "object_uid: pitfall-33333333",
    "fact_type_key: pitfall",
    "title: hookEngine 在 Windows 8.3 短路径下比对失败",
    "status: active",
    "trigger_signal: ADMINI~1 路径不匹配导致 PreToolUse 误放行",
    "scope: hooks/hook-engine.js 与支付回调验签路径",
    "created_at: 2026-11-05T00:00:00.000Z",
    "---",
    "",
    "## 失败机制",
    "Node.js realpathSync 在 Windows 不展开 8.3 短名，需使用 realpathSync.native。",
  ].join("\n"), "utf8");

  await writeFile(join(root, "ldvh-base", "frictions", "friction-44444444.md"), [
    "---",
    "object_uid: friction-44444444",
    "fact_type_key: friction",
    "title: 支付回调偶发超时需要重试",
    "status: open",
    "scope: src/payment/signature.ts 重试策略",
    "created_at: 2026-11-28T00:00:00.000Z",
    "---",
    "",
    "## 现象",
    "超时重试提示。",
  ].join("\n"), "utf8");

  await writeFile(join(root, "ldvh-base", "reports", "report-55555555.md"), [
    "---",
    "object_uid: report-55555555",
    "fact_type_key: report",
    "title: 支付网关第三方调研报告",
    "status: active",
    "scope: src/payment/signature.ts 调研对比",
    "created_at: 2026-11-29T00:00:00.000Z",
    "---",
    "",
    "## 结论",
    "仅作调研背景参考。",
  ].join("\n"), "utf8");
}

async function runEval() {
  const sandbox = await mkdtemp(join(tmpdir(), "ldvh-recall-eval-"));
  try {
    await seedEvalRepo(sandbox);

    // 场景 1：泛词普通业务指令下，plugin-specs/ 不得泛滥命中
    const genericCarrier = await matchRuntimeCarriers({
      root: REPO_ROOT,
      query: "帮我看一下这个系统机制问题怎么处理建议推进",
      limit: 19,
    });
    assert.equal(genericCarrier.counts.hits, 0, `全泛词询问不应命中任何 plugin-specs，实际命中 ${genericCarrier.counts.hits}`);

    // 场景 2：真实机制词仍能精准命中对应 plugin-specs
    const targetedCarrier = await matchRuntimeCarriers({
      root: REPO_ROOT,
      query: "受控提交 git commit 署名规范",
      limit: 5,
    });
    assert.ok(targetedCarrier.counts.hits >= 1 && targetedCarrier.counts.hits < 12, `精准查询应明显收敛（<12），实际 ${targetedCarrier.counts.hits}`);
    assert.equal(targetedCarrier.carriers[0]?.specKey, "controlled-commit");

    // 场景 3：Goal + active Milestone 锚点稳定输出
    const anchor = await buildGoalAnchorForRoot({ root: sandbox });
    assert.equal(anchor.goalPresent, true);
    assert.equal(anchor.milestoneCount, 1);
    assert.match(anchor.text, /打造高可靠多宿主 AI 协作治理底座/);
    assert.match(anchor.text, /发布 0\.1\.0 并保障双源召回高精度/);

    // 场景 4：同路径/同线索下，Norm / Pitfall 严格排在更晚创建的 Friction / Report 之前
    const priorityRecall = await recallForAction({
      action: "修改 signature 逻辑",
      root: sandbox,
      contextPaths: ["src/payment/signature.ts"],
      includeCarriers: false,
      limit: 10,
    });
    assert.equal(priorityRecall.ok, true);
    const rankedTypes = priorityRecall.facts.map((f) => f.type);
    const normIdx = rankedTypes.indexOf("norm");
    const reportIdx = rankedTypes.indexOf("report");
    const frictionIdx = rankedTypes.indexOf("friction");
    assert.ok(normIdx !== -1, "应命中 norm");
    assert.ok(reportIdx === -1 || normIdx < reportIdx, "Norm 必须排在 Report 之前");
    assert.ok(frictionIdx === -1 || normIdx < frictionIdx, "Norm 必须排在 Friction 之前");

    // 场景 5：驼峰拆词 + 纯路径上下文（只说“修一下这个报错”）
    const contextOnly = await buildRecallInjection({
      userText: "看看 hookEngine 为什么报错",
      projectRoot: sandbox,
      contextPaths: ["hooks/hook-engine.js"],
    });
    assert.equal(classifyEntry("看看 hookEngine 为什么报错"), "enter");
    assert.equal(contextOnly.inject, true);
    assert.match(contextOnly.text, /pitfall-33333333/);

    // 场景 6：同义词补漏（用“署名”命中“签名”规则，且标注原词→扩展词）
    const synEval = await recallForAction({
      action: "检查 支付 署名 逻辑",
      root: sandbox,
      includeCarriers: false,
      limit: 5,
    });
    assert.ok(synEval.facts.some((f) => f.objectUid === "norm-22222222" && f.synonymHit === true));

    // 场景 7：载体条款行号定位 + 合规 Norm 正文路径增量提醒
    assert.ok((targetedCarrier.carriers[0]?.entries ?? []).every((e) => Number.isInteger(e.startLine) && Number.isInteger(e.endLine)));
    const pathEval = await recallByFilePaths({
      root: sandbox,
      paths: ["src/payment/signature.ts"],
    });
    assert.match(pathEval.text, /norm-22222222/);

    process.stdout.write(`${JSON.stringify({
      ok: true,
      scenarios: 7,
      genericCarrierHits: genericCarrier.counts.hits,
      targetedCarrierTop: targetedCarrier.carriers[0]?.specKey,
      targetedCarrierHits: targetedCarrier.counts.hits,
      rankedTypes,
      anchorChars: anchor.text.length,
    }, null, 2)}\n`);
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
}

await runEval();
