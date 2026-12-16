import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDataPathResolver } from "../lib/data-paths.js";
import { readPitfallStats, recordPitfallHits } from "../lib/pitfall-stats.js";

test("pitfall-stats：本机原子累加命中计数且不写入项目工作目录", async () => {
  const sandbox = await mkdtemp(join(tmpdir(), "ldvh-pit-stats-"));
  const dataDir = join(sandbox, "data");
  const projectDir = join(sandbox, "repo");
  const dataPath = createDataPathResolver(dataDir);

  try {
    const empty = await readPitfallStats({ dataPath, projectId: "demo" });
    assert.deepEqual(empty, { version: 1, pits: {} });

    const r1 = await recordPitfallHits({
      dataPath,
      projectId: "demo",
      uids: ["uid-1", "uid-2", "uid-1"],
      now: "2026-12-17T01:00:00Z",
    });
    assert.equal(r1.ok, true);
    assert.equal(r1.updated, 2);

    const r2 = await recordPitfallHits({
      dataPath,
      projectId: "demo",
      uids: ["uid-1"],
      now: "2026-12-17T02:00:00Z",
    });
    assert.equal(r2.ok, true);

    const stats = await readPitfallStats({ dataPath, projectId: "demo" });
    assert.deepEqual(stats.pits["uid-1"], { hit_count: 2, last_hit_at: "2026-12-17T02:00:00Z" });
    assert.deepEqual(stats.pits["uid-2"], { hit_count: 1, last_hit_at: "2026-12-17T01:00:00Z" });

    // 确认项目目录未被创建或污染
    const entries = await readdir(projectDir).catch(() => []);
    assert.equal(entries.length, 0);
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("pitfall-stats：并发写入通过文件锁安全累加不丢失计数", async () => {
  const sandbox = await mkdtemp(join(tmpdir(), "ldvh-pit-stats-lock-"));
  const dataPath = createDataPathResolver(sandbox);

  try {
    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        recordPitfallHits({
          dataPath,
          projectId: "concurrent-proj",
          uids: ["uid-hot"],
          now: `2026-12-17T00:00:0${i}Z`,
        }),
      ),
    );
    const stats = await readPitfallStats({ dataPath, projectId: "concurrent-proj" });
    assert.equal(stats.pits["uid-hot"]?.hit_count, 6);
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});
