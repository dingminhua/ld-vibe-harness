import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createExperienceArming } from "../lib/experience-arming.js";
import { registerProject } from "../lib/governed-projects.js";
import { registerPitfallTools } from "../lib/pitfall-tools.js";
import { initRepo, withTemp } from "./helpers.mjs";

function pitfallRegistry(deps, surface) {
  const tools = new Map();
  registerPitfallTools({
    tools: {
      register(descriptor) {
        tools.set(descriptor.name, descriptor);
        return () => tools.delete(descriptor.name);
      },
    },
  }, deps, { surface });
  return tools;
}

function caller(cwd, id, parentSession = undefined) {
  return {
    agent: {
      session: {
        header: {
          cwd,
          id,
          parentSession,
          origin: parentSession === undefined ? "user" : "subagent",
          host: "codex",
          codexSession: { ok: true, value: { route: { provider: "openai", model: "fixture" } } },
        },
      },
    },
  };
}

const PURPOSE = "记录缓存目录切换失败的成因";
const EVIDENCE = {
  failure_output: "  Error: CACHE_SCOPE_EMPTY\r\n    at readConfig (fixture.js:24)\r\n",
  reproduction: {
    locator: "fixtures/cache-config.test.js:24",
    steps: ["移除缓存目录配置。", "运行 node --test fixtures/cache-config.test.js。"],
  },
  verification: {
    method: "node --test fixtures/cache-config.test.js",
    result: "缓存目录缺省时按项目目录回退，6 个断言全部通过。",
  },
};

const SCOPE = "适用于测试脚本中的缓存目录配置。";
const CREATE = {
  action: "create",
  frontmatter_draft: { title: "缓存目录缺省导致配置读取失败", scope: SCOPE, status: "active" },
  body_markdown: [
    "## 症状\n缓存目录缺省时读取失败。",
    "## 触发条件\n运行缓存配置检查且缓存目录未设置。",
    "## 根因\n读取配置前未处理缺省值。",
    "## 解决\n缺省时按项目目录回退。",
    "## 规避\n旧版本运行前显式设置目录。",
    "## 验证\n缓存配置测试六项通过。",
    `## 影响与适用范围\n${SCOPE}`,
  ].join("\n\n"),
};

test("the Pitfall receipt hands reproduction evidence to the recorder under the existing scoped create grant", async () => {
  await withTemp("ldvh-pitfall-evidence-", async (base) => {
    const project = await initRepo(base, { stage: false });
    const otherProject = await initRepo(base, { name: "other", stage: false });
    const dshHomePath = (...segments) => join(base, "data", ...segments);
    assert.ok((await registerProject(dshHomePath, { id: "fixture-pitfall", path: project })).ok);
    assert.ok((await registerProject(dshHomePath, { id: "fixture-other", path: otherProject })).ok);
    const ledger = () => createExperienceArming({ dshHomePath });
    const rootArming = ledger();
    const childArming = ledger();
    const rootTools = pitfallRegistry({ dshHomePath, experienceArming: rootArming }, "root");
    const childTools = pitfallRegistry({ dshHomePath, experienceArming: childArming }, "child");
    const arm = rootTools.get("ldvh_pitfall_arm_delegate");
    const write = childTools.get("ldvh_pitfall_write");
    assert.ok(!childTools.has("ldvh_pitfall_arm_delegate"));
    const root = caller(project, "fixture-parent");
    const child = caller(project, "fixture-child", "fixture-parent");

    const invalid = await arm.execute({ purpose: PURPOSE, evidence: { ...EVIDENCE, failure_output: " \r\n" } }, root);
    assert.equal(invalid.envelope.outcome, "invalid_request");
    const invalidSteps = await arm.execute({
      purpose: PURPOSE,
      evidence: { ...EVIDENCE, reproduction: { ...EVIDENCE.reproduction, steps: [] } },
    }, root);
    assert.equal(invalidSteps.envelope.outcome, "invalid_request");
    await assert.rejects(arm.execute({ purpose: PURPOSE, evidence: { ...EVIDENCE, verification: {} } }, root), /missing required property/);
    const selfArm = await arm.execute({ purpose: PURPOSE, evidence: EVIDENCE }, child);
    assert.equal(selfArm.envelope.outcome, "rejected");
    assert.equal(rootArming.list().length, 0);

    const args = { purpose: PURPOSE, evidence: EVIDENCE };
    const armed = await arm.execute(args, root);
    assert.equal(armed.envelope.outcome, "completed");
    assert.deepEqual(armed.envelope.result.evidence, EVIDENCE);
    const [, receipt] = arm.output.render(args, armed);
    assert.deepEqual(JSON.parse(receipt.text), armed.envelope.result);
    assert.match(armed.envelope.follow_up[0], /ldvh-experience-recorder/);

    const ledgerText = await readFile(rootArming.ledgerPath(), "utf8");
    const [entry] = JSON.parse(ledgerText).entries;
    assert.equal(entry.arming_id, armed.envelope.result.arming_id);
    assert.ok(!Object.hasOwn(entry, "evidence"));
    assert.ok(!ledgerText.includes("CACHE_SCOPE_EMPTY"));

    const unbound = await write.execute(CREATE, child);
    assert.equal(unbound.envelope.outcome, "rejected");
    assert.match(unbound.envelope.gaps[0], /child_not_armed/);
    const hookLedger = ledger();
    const wrongParent = await hookLedger.bindForChildAtomically({
      parentSessionId: "other-parent",
      childSessionId: "fixture-child",
      projectPath: entry.project_path,
    });
    assert.equal(wrongParent.reason, "no_arming_for_parent");
    const wrongProject = await hookLedger.bindForChildAtomically({
      parentSessionId: "fixture-parent",
      childSessionId: "fixture-child",
      projectPath: otherProject,
    });
    assert.equal(wrongProject.reason, "no_arming_for_parent");
    const binding = await hookLedger.bindForChildAtomically({
      parentSessionId: "fixture-parent",
      childSessionId: "fixture-child",
      projectPath: entry.project_path,
    });
    assert.ok(binding.ok, JSON.stringify(binding));
    assert.equal(binding.value.arming.arming_id, armed.envelope.result.arming_id);

    const sibling = await write.execute(CREATE, caller(project, "fixture-sibling", "fixture-parent"));
    assert.match(sibling.envelope.gaps[0], /child_not_armed/);
    const crossedProject = await write.execute(CREATE, caller(otherProject, "fixture-child", "fixture-parent"));
    assert.match(crossedProject.envelope.gaps[0], /project_mismatch/);
    const forbidDiscard = await write.execute({
      action: "update",
      object_uid: "11111111-1111-4111-8111-111111111111",
      expected_fingerprint: "fp",
      frontmatter_after: { status: "discarded", disposition: "尝试绕过废止" },
      change_summary: "试图废止",
    }, child);
    assert.match(forbidDiscard.envelope.gaps[0], /delegated_caller_may_not_discard/);
    const created = await write.execute(CREATE, child);
    assert.equal(created.envelope.outcome, "completed", JSON.stringify(created.envelope.gaps));
    assert.equal(created.envelope.result.read_back.ok, true);
    // 配额默认 max_writes=2：允许同子代理在一次任务中再做 1 次 update，第 3 次将被拒绝
    const updatedByChild = await write.execute({
      action: "update",
      target_uid: created.envelope.result.object_uid,
      before_fingerprint: created.envelope.result.fingerprint,
      frontmatter_after: { paths: ["fixtures/cache-config.test.js"] },
      body_markdown: CREATE.body_markdown,
      change_summary: "补全路径元数据",
    }, child);
    assert.equal(updatedByChild.envelope.outcome, "completed", JSON.stringify(updatedByChild.envelope.gaps));
    const thirdWrite = await write.execute(CREATE, child);
    assert.equal(thirdWrite.envelope.outcome, "rejected");
    assert.match(thirdWrite.envelope.gaps[0], /write_quota_exceeded/);

    const legacy = await arm.execute({ purpose: "旧式交接只传用途" }, root);
    assert.equal(legacy.envelope.outcome, "completed");
    assert.ok(!Object.hasOwn(legacy.envelope.result, "evidence"));
  });
});

test("Antigravity hasHookChannel 下跨进程绑定经验授权后自动重载并放行创建", async () => {
  await withTemp("ldvh-pitfall-ag-reload-", async (base) => {
    const project = await initRepo(base, { stage: false });
    const dshHomePath = (...segments) => join(base, "data", ...segments);
    assert.ok((await registerProject(dshHomePath, { id: "fixture-ag-pitfall", path: project })).ok);
    const rootArming = createExperienceArming({ dshHomePath });
    const hookLedger = createExperienceArming({ dshHomePath });
    const tools = pitfallRegistry({ dshHomePath, experienceArming: rootArming });
    const arm = tools.get("ldvh_pitfall_arm_delegate");
    const write = tools.get("ldvh_pitfall_write");

    const rootCaller = {
      agent: {
        session: {
          header: {
            cwd: project,
            id: "ag-parent",
            origin: "root",
            hasHookChannel: true,
            modelName: "fixture-model",
          },
        },
      },
    };
    const childCaller = {
      agent: {
        session: {
          header: {
            cwd: project,
            id: "ag-child",
            parentSession: "ag-parent",
            origin: "subagent",
            hasHookChannel: true,
            modelName: "fixture-model",
          },
        },
      },
    };

    const armed = await arm.execute({ purpose: "验证 Antigravity 跨进程重载" }, rootCaller);
    assert.equal(armed.envelope.outcome, "completed");

    // 模拟另一个 Hook 进程在磁盘上完成子会话绑定并持久化，而不直接刷新当前 MCP 内存实例
    const [entry] = JSON.parse(await readFile(rootArming.ledgerPath(), "utf8")).entries;
    await hookLedger.load({ reload: true });
    const bound = hookLedger.bindForChild({
      parentSessionId: "ag-parent",
      childSessionId: "ag-child",
      projectPath: entry.project_path,
    });
    assert.equal(bound.ok, true, JSON.stringify(bound));
    await hookLedger.flush();

    const created = await write.execute(CREATE, childCaller);
    assert.equal(created.envelope.outcome, "completed", JSON.stringify(created.envelope.gaps));
    assert.equal(created.envelope.result.read_back.ok, true);
  });
});

test("Pitfall UPDATE/RETIRE 接受 recorder 的 target_uid/before_fingerprint/body_markdown 别名，retired 不要求 disposition", async () => {
  await withTemp("ldvh-pitfall-retire-alias-", async (base) => {
    const project = await initRepo(base, { stage: false });
    const dshHomePath = (...segments) => join(base, "data", ...segments);
    assert.ok((await registerProject(dshHomePath, { id: "fixture-retire-alias", path: project })).ok);
    const tools = pitfallRegistry({ dshHomePath });
    const write = tools.get("ldvh_pitfall_write");
    const root = caller(project, "fixture-retire-root");

    const created = await write.execute(CREATE, root);
    assert.equal(created.envelope.outcome, "completed", JSON.stringify(created.envelope.gaps));
    const retired = await write.execute({
      action: "update",
      target_uid: created.envelope.result.object_uid,
      before_fingerprint: created.envelope.result.fingerprint,
      frontmatter_after: { status: "retired" },
      body_markdown: CREATE.body_markdown,
      change_summary: "路径已成为死路径，软退役旧经验",
    }, root);
    assert.equal(retired.envelope.outcome, "completed", JSON.stringify(retired.envelope.gaps));

    const { readPitfallObject } = await import("../lib/pitfall-writer.js");
    const readBack = await readPitfallObject({ factSourceRoot: join(project, "ldvh-base"), objectUid: created.envelope.result.object_uid });
    assert.equal(readBack.ok, true);
    assert.equal(readBack.value.frontmatter.status, "retired");
    assert.equal(readBack.value.frontmatter.disposition, undefined);
  });
});
