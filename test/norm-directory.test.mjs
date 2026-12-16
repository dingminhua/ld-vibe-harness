import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildNormDirectory, NORM_DIRECTORY_SECTION_NAME, NORM_DIRECTORY_BUDGET_CHARS } from "../lib/norm-directory.js";

async function writeNorm(dir, uid, { title, directionKey, paths = [], bodyText = "规则正文。" }) {
  const pathsYaml = paths.length > 0
    ? ["paths:", ...paths.map((p) => `  - ${p}`)].join("\n")
    : null;
  await writeFile(
    join(dir, `norm-${uid}.md`),
    [
      "---",
      `title: ${title}`,
      "status: active",
      `direction_key: ${directionKey}`,
      `object_uid: ${uid}`,
      "fact_type_key: norm",
      ...(pathsYaml ? [pathsYaml] : []),
      "created_at: 2026-11-15T00:00:00.000Z",
      "---",
      "",
      `# ${title}`,
      "",
      bodyText,
      "",
    ].join("\n"),
    "utf8",
  );
}

test("目录：渲染极简全局单行目录（含 paths 摘要或全仓标记与文件定位）", async () => {
  const project = await mkdtemp(join(tmpdir(), "ldvh-normdir-"));
  try {
    const dir = join(project, "ldvh-base", "norms");
    await mkdir(dir, { recursive: true });
    await writeNorm(dir, "aaaaaaaa-0000-4000-8000-000000000001", {
      title: "全局红线规范",
      directionKey: "fixture-direction-alpha",
    });
    await writeNorm(dir, "bbbbbbbb-0000-4000-8000-000000000002", {
      title: "钩子边界规范",
      directionKey: "fixture-direction-beta",
      paths: ["hooks/*.js", "lib/hook-engine.js", "adapters/dsh/index.js"],
    });
    const { loadFacts } = await import("../lib/source-recall.js");
    const facts = await loadFacts(join(project, "ldvh-base"));
    const directory = buildNormDirectory(facts);
    assert.equal(NORM_DIRECTORY_BUDGET_CHARS, 1500);
    assert.equal(directory.total, 2);
    assert.equal(directory.shown, 2);
    assert.equal(directory.truncated, false);
    assert.ok(directory.text.startsWith("【项目规范目录】"));
    assert.match(directory.text, /· 全局红线规范 \[全仓\]（ldvh-base\/norms\/norm-aaaaaaaa-0000-4000-8000-000000000001\.md）/);
    assert.match(directory.text, /· 钩子边界规范 \[hooks\/\*\.js, lib\/hook-engine\.js 等3项\]（ldvh-base\/norms\/norm-bbbbbbbb-0000-4000-8000-000000000002\.md）/);
    assert.equal(NORM_DIRECTORY_SECTION_NAME, "事实规范目录");
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("目录：预算不足时按行截断并披露剩余条数与 ldvh_norm_list 入口", async () => {
  const project = await mkdtemp(join(tmpdir(), "ldvh-normdir-budget-"));
  try {
    const dir = join(project, "ldvh-base", "norms");
    await mkdir(dir, { recursive: true });
    for (let i = 1; i <= 6; i += 1) {
      await writeNorm(dir, `cccccccc-0000-4000-8000-00000000000${i}`, {
        title: `合成方向规范第${i}号`,
        directionKey: `fixture-direction-${String(i).padStart(2, "0")}`,
      });
    }
    const { loadFacts } = await import("../lib/source-recall.js");
    const facts = await loadFacts(join(project, "ldvh-base"));
    const directory = buildNormDirectory(facts, { budgetChars: 240 });
    assert.equal(directory.total, 6);
    assert.ok(directory.shown > 0 && directory.shown < 6);
    assert.equal(directory.truncated, true);
    assert.match(directory.text, /另有 \d+ 条（ldvh_norm_list）/);
    assert.ok(directory.text.length <= 240, `超出预算：${directory.text.length}`);

    const none = buildNormDirectory(facts, { budgetChars: 0 });
    assert.equal(none.text, "");
    assert.equal(none.shown, 0);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});
