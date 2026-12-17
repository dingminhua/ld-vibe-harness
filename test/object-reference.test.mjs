import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as intentToolsModule from "../lib/intent-tools.js";
import * as pitfallToolsModule from "../lib/pitfall-tools.js";
import { objectRef, objectRefOf, promptObjectRef } from "../lib/object-reference.js";
import { registerProject } from "../lib/governed-projects.js";
import { initRepo, sessionPersistenceWithRoutingLog, withTemp } from "./helpers.mjs";

const dshHome = (home) => (...segments) => join(home, ...segments);
const exec = (cwd) => ({ agent: { session: { header: { cwd } } } });

const GOAL_MD_FIXTURE = `---
goal_key: project-goal
title: 测试目标
status: active
created_at: 2026-09-09T12:00:00+08:00
---

# 项目目标

## 目标陈述

测试。
`;

function consentingSeam() {
  return { requestIntentConsent: async () => ({ granted: true, answer: "确认" }) };
}

function makeDescriptors(register, deps) {
  const registered = [];
  const ctx = { tools: { register: (descriptor) => { registered.push(descriptor); return () => {}; } } };
  register(ctx, deps);
  const byName = {};
  for (const descriptor of registered) byName[descriptor.name] = descriptor;
  return byName;
}

async function run(descriptors, toolName, args, cwd) {
  const out = await descriptors[toolName].execute(args, exec(cwd));
  return out.envelope ?? out;
}

function renderText(descriptor, args, envelope) {
  return descriptor.output.render(args, { envelope }).map((block) => block.text).join("\n");
}

const INTENT_UID_RE = /intent-([0-9a-f]{8})/;


test("objectRef: minimum form is type + 8-hex short id", () => {
  assert.equal(objectRef({ object_uid: "996e207a-3ca2-494b-bcbe-3f00d7c0c3b7", fact_type_key: "intent" }), "intent-996e207a");
});

test("objectRef: title is appended only when asked (02 §9.3 第 2 条 is the writer's reader judgement)", () => {
  const item = { object_uid: "996e207a-3ca2-494b-bcbe-3f00d7c0c3b7", fact_type_key: "intent", title: "事实对象指称须带类型与标题" };
  assert.equal(objectRef(item), "intent-996e207a");
  assert.equal(objectRef(item, { withTitle: true }), "intent-996e207a 事实对象指称须带类型与标题");
});

test("objectRef: an unknown type degrades to the bare short id instead of fabricating a type", () => {
  assert.equal(objectRef({ object_uid: "996e207a-3ca2-494b-bcbe-3f00d7c0c3b7", fact_type_key: "unknown-type" }), "996e207a");
  assert.equal(objectRef({ object_uid: "996e207a-3ca2-494b-bcbe-3f00d7c0c3b7" }), "996e207a");
});

test("objectRef: retired report type degrades to the bare short id", () => {
  assert.equal(objectRef({ object_uid: "996e207a-3ca2-494b-bcbe-3f00d7c0c3b7", fact_type_key: "report" }), "996e207a");
});

test("objectRef: a missing uid renders as empty, never as a partial reference", () => {
  assert.equal(objectRef({ fact_type_key: "intent", title: "t" }), "");
  assert.equal(objectRef(undefined), "");
  assert.equal(objectRefOf("", "intent"), "");
});

test("promptObjectRef keeps the FULL uid for executors that must echo it back", () => {
  const item = { object_uid: "996e207a-3ca2-494b-bcbe-3f00d7c0c3b7", fact_type_key: "pitfall", title: "CI 平均 8 分钟" };
  assert.equal(promptObjectRef(item), "pitfall-996e207a CI 平均 8 分钟 (996e207a-3ca2-494b-bcbe-3f00d7c0c3b7)");
});


async function governedFixture(base) {
  const home = join(base, "home");
  const repo = await initRepo(base);
  await mkdir(join(repo, "ldvh-base", "intents"), { recursive: true });
  await writeFile(join(repo, "ldvh-base", "goal.md"), GOAL_MD_FIXTURE, "utf8");
  await registerProject(dshHome(home), { id: "demo", path: repo });
  return { home, repo };
}

function intentDeps(home, base) {
  return {
    dshHomePath: dshHome(home),
    workspaceRoot: base,
    sessionPersistence: sessionPersistenceWithRoutingLog(base),
    hostSeams: consentingSeam(),
  };
}

async function createIntent(descriptors, args, cwd) {
  return run(descriptors, "ldvh_intent_write", args, cwd);
}

test("intent list: every item line carries a type-prefixed reference, and the projection carries fact_type_key", async () => {
  await withTemp("object-reference.", async (base) => {
    const { home, repo } = await governedFixture(base);
    const descriptors = makeDescriptors(intentToolsModule.registerIntentTools, intentDeps(home, base));

    const created = await createIntent(descriptors, {
      action: "create",
      frontmatter_draft: {
        title: "指称形态（测试夹具）",
        status: "active",
        priority: "P2",
        change_summary: "受控创建（测试夹具）",
      },
      body_markdown: "工具响应已按形态渲染。",
    }, repo);
    assert.equal(created.outcome, "completed", JSON.stringify(created));

    const listed = await run(descriptors, "ldvh_intent_list", {}, repo);
    assert.equal(listed.outcome, "completed", JSON.stringify(listed));
    assert.equal(listed.result.items[0].fact_type_key, "intent", "F1 projection must carry fact_type_key");

    const listText = renderText(descriptors["ldvh_intent_list"], {}, listed);
    const itemLine = listText.split("\n").find((line) => line.startsWith("- ")) ?? "";
    const match = INTENT_UID_RE.exec(itemLine);
    assert.ok(match, `list line must carry a type-prefixed reference:\n${listText}`);
    assert.equal(match[1], created.result.object_uid.slice(0, 8), "the short id must be the uid prefix");
    assert.ok(listed.result.items[0].file, "list item must expose file for direct read_file");
    assert.ok(listed.result.items[0].fingerprint, "list item must expose fingerprint for CAS update");

    const writeText = renderText(descriptors["ldvh_intent_write"], { action: "create" }, created);
    assert.ok(
      writeText.split("\n").includes(`change: created intent-${created.result.object_uid.slice(0, 8)}`),
      `change line must carry the reference:\n${writeText}`,
    );
  });
});

test("pitfall list: the projection carries fact_type_key and the rendered line is type-prefixed", () => {
  const descriptor = makeDescriptors(pitfallToolsModule.registerPitfallTools, {
    dshHomePath: () => "/nope",
    workspaceRoot: "/nope",
  })["ldvh_pitfall_list"];
  const envelope = {
    operation_key: "pitfall-list-objects",
    outcome: "completed",
    result: {
      count: 1,
      items: [{ object_uid: "bb0fe837-2a8f-4f4e-b17a-a0200abc116b", fact_type_key: "pitfall", title: "裸标识指称（测试夹具）", status: "active" }],
      invalid: [],
    },
    gaps: [],
  };
  const text = renderText(descriptor, {}, envelope);
  assert.ok(text.includes("- pitfall-bb0fe837 [active] 裸标识指称（测试夹具）"), `pitfall list line must be type-prefixed:\n${text}`);
});

test("intent list & write: short id prefix resolution and paths projection", async () => {
  await withTemp("object-reference.paths.", async (base) => {
    const { home, repo } = await governedFixture(base);
    const descriptors = makeDescriptors(intentToolsModule.registerIntentTools, intentDeps(home, base));

    const created = await createIntent(descriptors, {
      action: "create",
      frontmatter_draft: {
        title: "路径软线索指称（测试夹具）",
        status: "parked",
        priority: "P1",
        paths: ["lib/intent-writer.js", "web/src/App.tsx"],
        change_summary: "受控创建（测试夹具）",
      },
      body_markdown: "暂搁置的原因说明与恢复入口。",
    }, repo);
    assert.equal(created.outcome, "completed", JSON.stringify(created));

    const shortRef = `intent-${created.result.object_uid.slice(0, 8)}`;
    const listed = await run(descriptors, "ldvh_intent_list", {}, repo);
    assert.equal(listed.outcome, "completed", JSON.stringify(listed));
    assert.equal(listed.result.items[0].status, "parked");
    assert.deepEqual(listed.result.items[0].paths, ["lib/intent-writer.js", "web/src/App.tsx"]);

    const updated = await run(descriptors, "ldvh_intent_write", {
      action: "update",
      object_uid: shortRef,
      expected_fingerprint: listed.result.items[0].fingerprint,
      frontmatter_after: { status: "active" },
      change_summary: "按短标识唤醒进入推进中",
    }, repo);
    assert.equal(updated.outcome, "completed", JSON.stringify(updated));
    assert.equal(updated.result.object_uid, created.result.object_uid);
    const writeText = renderText(descriptors["ldvh_intent_write"], { action: "update" }, updated);
    assert.ok(writeText.includes(`updated ${shortRef}`), `update line must carry prefix:\n${writeText}`);
  });
});
