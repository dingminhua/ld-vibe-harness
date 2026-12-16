import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadFacts,
  l0EnumerationOf,
  recallByFilePaths,
  parseObjectFrontmatter,
} from "../lib/source-recall.js";
import { createDataPathResolver } from "../lib/data-paths.js";
import { readPitfallStats } from "../lib/pitfall-stats.js";

async function writeFact(dir, fileName, content) {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, fileName), content, "utf8");
}

test("source-recall：paths glob 匹配与通用裸文件名防误报", async () => {
  const project = await mkdtemp(join(tmpdir(), "ldvh-recall-paths-"));
  try {
    const base = join(project, "ldvh-base");
    await writeFact(
      join(base, "pitfalls"),
      "pitfall-11111111-1111-4111-8111-111111111111.md",
      [
        "---",
        "object_uid: 11111111-1111-4111-8111-111111111111",
        "fact_type_key: pitfall",
        "title: 网关重试须隔离单号",
        "status: active",
        "paths:",
        "  - gateway/**/*.py",
        "---",
        "",
        "# 网关重试须隔离单号",
        "",
        "## 根因\n复用旧单号导致竞态。",
        "",
      ].join("\n"),
    );
    await writeFact(
      join(base, "pitfalls"),
      "pitfall-22222222-2222-4222-8222-222222222222.md",
      [
        "---",
        "object_uid: 22222222-2222-4222-8222-222222222222",
        "fact_type_key: pitfall",
        "title: 仅通用裸文件名不应误命中",
        "status: active",
        "paths:",
        "  - index.js",
        "---",
        "",
        "# 仅通用裸文件名不应误命中",
        "",
      ].join("\n"),
    );

    const hit = await recallByFilePaths({ root: project, paths: ["gateway/sub/retry.py"] });
    assert.deepEqual(hit.pitfallUids, ["11111111-1111-4111-8111-111111111111"]);
    assert.match(hit.text, /网关重试须隔离单号/);

    const genericMiss = await recallByFilePaths({ root: project, paths: ["src/sub/index.js"] });
    assert.equal(genericMiss.pitfallUids.length, 0);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("source-recall：symbols 仅由写片段触发命中", async () => {
  const project = await mkdtemp(join(tmpdir(), "ldvh-recall-sym-"));
  try {
    const base = join(project, "ldvh-base");
    await writeFact(
      join(base, "pitfalls"),
      "pitfall-33333333-3333-4333-8333-333333333333.md",
      [
        "---",
        "object_uid: 33333333-3333-4333-8333-333333333333",
        "fact_type_key: pitfall",
        "title: reserve_ai_gas 需要轮换单号",
        "status: active",
        "paths:",
        "  - billing/never-touched.py",
        "symbols:",
        "  - reserve_ai_gas",
        "---",
        "",
        "# reserve_ai_gas 需要轮换单号",
        "",
      ].join("\n"),
    );

    // 仅路径未命中时不触发
    const pathOnly = await recallByFilePaths({ root: project, paths: ["api/other.py"] });
    assert.equal(pathOnly.pitfallUids.length, 0);

    // 写片段中包含精确符号时命中
    const withSnippet = await recallByFilePaths({
      root: project,
      paths: ["api/other.py"],
      contentSnippets: ["await reserve_ai_gas(userId, amount);"],
    });
    assert.deepEqual(withSnippet.pitfallUids, ["33333333-3333-4333-8333-333333333333"]);
    assert.match(withSnippet.text, /symbols 命中：reserve_ai_gas/);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("source-recall：无 paths 旧坑高熵路径兜底、Intent 软线索、statsCtx 计数与 excludeUids 去重", async () => {
  const project = await mkdtemp(join(tmpdir(), "ldvh-recall-combo-"));
  const dataDir = await mkdtemp(join(tmpdir(), "ldvh-recall-stats-"));
  try {
    const base = join(project, "ldvh-base");
    const dataPath = createDataPathResolver(dataDir);
    await writeFact(
      join(base, "pitfalls"),
      "pitfall-44444444-4444-4444-8444-444444444444.md",
      [
        "---",
        "object_uid: 44444444-4444-4444-8444-444444444444",
        "fact_type_key: pitfall",
        "title: 旧坑正文高熵路径兜底",
        "status: active",
        "scope: Only core/legacy_worker.js.",
        "---",
        "",
        "# 旧坑正文高熵路径兜底",
        "",
      ].join("\r\n"), // 同时覆盖 CRLF 换行兼容
    );
    await writeFact(
      join(base, "intents"),
      "intent-55555555-5555-4555-8555-555555555555.md",
      [
        "---",
        "object_uid: 55555555-5555-4555-8555-555555555555",
        "fact_type_key: intent",
        "title: 顺路提醒的搁置意图",
        "status: parked",
        "paths:",
        "  - core/legacy_worker.js",
        "---",
        "",
        "# 顺路提醒的搁置意图",
        "",
      ].join("\r\n"),
    );

    const facts = await loadFacts(base, { cache: false });
    const l0 = l0EnumerationOf(facts);
    assert.equal(l0.activePitfallCount, 1);
    assert.equal(l0.activeIntentCount, 1);

    const hit = await recallByFilePaths({
      root: project,
      paths: ["core/legacy_worker.js"],
      includeIntents: true,
      statsCtx: { dataPath, projectId: "proj-combo" },
    });
    assert.deepEqual(hit.pitfallUids, ["44444444-4444-4444-8444-444444444444"]);
    assert.deepEqual(hit.intentUids, ["55555555-5555-4555-8555-555555555555"]);
    assert.match(hit.text, /顺路软线索：core\/legacy_worker\.js/);

    // 异步记录统计稍等微任务落盘
    await new Promise((r) => setTimeout(r, 80));
    const stats = await readPitfallStats({ dataPath, projectId: "proj-combo" });
    assert.equal(stats.pits["44444444-4444-4444-8444-444444444444"]?.hit_count, 1);

    // excludeUids 去重生效
    const dedup = await recallByFilePaths({
      root: project,
      paths: ["core/legacy_worker.js"],
      excludeUids: hit.matchedUids,
    });
    assert.equal(dedup.matchedUids.length, 0);
    assert.equal(dedup.text, "");
  } finally {
    await rm(project, { recursive: true, force: true });
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("parseObjectFrontmatter：正确解析 Windows CRLF 并返回 YAML 错误详情", () => {
  const crlf = "---\r\ntitle: 换行兼容\r\nstatus: active\r\n---\r\n\r\n# 换行兼容\r\n";
  const ok = parseObjectFrontmatter(crlf);
  assert.equal(ok.yamlError, null);
  assert.equal(ok.data.title, "换行兼容");

  const bad = parseObjectFrontmatter("---\r\ntitle: [unclosed\r\n---\r\n");
  assert.ok(typeof bad.yamlError === "string" && bad.yamlError.length > 0);
});
