import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withFileLock, writeFileAtomic } from "../lib/atomic-write.js";

test("writeFileAtomic 创建父目录并原子写入内容", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ldvh-atomic-"));
  try {
    const target = join(dir, "nested", "config.yaml");
    await writeFileAtomic(target, "version: 1\n");
    assert.equal(await readFile(target, "utf8"), "version: 1\n");

    await writeFileAtomic(target, "version: 2\n");
    assert.equal(await readFile(target, "utf8"), "version: 2\n");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("withFileLock 串行互斥多个并发写入并清理锁文件", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ldvh-lock-"));
  try {
    const target = join(dir, "counter.txt");
    await writeFile(target, "0", "utf8");

    const tasks = Array.from({ length: 6 }, () => withFileLock(target, async () => {
      const cur = Number(await readFile(target, "utf8"));
      await new Promise((resolve) => setTimeout(resolve, 15));
      await writeFileAtomic(target, String(cur + 1));
    }));
    await Promise.all(tasks);

    assert.equal(await readFile(target, "utf8"), "6");
    await assert.rejects(stat(`${target}.lock`), { code: "ENOENT" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("withFileLock 可自动清理过期锁文件", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ldvh-stale-lock-"));
  try {
    const target = join(dir, "data.json");
    const lockPath = `${target}.lock`;
    await writeFile(lockPath, "{\"pid\":999999}", "utf8");
    const oldTime = new Date(Date.now() - 60_000);
    await utimes(lockPath, oldTime, oldTime);

    let entered = false;
    await withFileLock(target, async () => {
      entered = true;
      await writeFileAtomic(target, "{\"ok\":true}\n");
    }, { staleMs: 500 });

    assert.equal(entered, true);
    assert.equal(await readFile(target, "utf8"), "{\"ok\":true}\n");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
