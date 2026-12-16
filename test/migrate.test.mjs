import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { createDataPathResolver } from "../lib/data-paths.js";
import { HOOK_BUNDLE_VERSION, inspectHook, renderHook } from "../lib/hook-manager.js";
import { resolveSharedGitGateRuntimePaths } from "../lib/shared-git-gate-runtime.js";
import { runProjectMigration } from "../lib/migrate.js";
import { initRepo, withTemp } from "./helpers.mjs";

const execFileAsync = promisify(execFile);

test("migrate：默认干跑不写盘，--apply 幂等规范化旧 Intent、补全路径、检测死路径、归档报告并升级 Hook", async () => {
  await withTemp("ldvh-migrate-", async (base) => {
    const repo = await initRepo(base, { stage: false });
    const dataPath = createDataPathResolver(join(base, "data"));

    // 创建真实源码文件与旧版 ldvh-base 对象
    await mkdir(join(repo, "src"), { recursive: true });
    await writeFile(join(repo, "src", "engine.js"), "export const x = 1;\n", "utf8");
    await mkdir(join(repo, "ldvh-base", "intents"), { recursive: true });
    await mkdir(join(repo, "ldvh-base", "pitfalls"), { recursive: true });
    await mkdir(join(repo, "ldvh-base", "reports"), { recursive: true });

    const intentPath = join(repo, "ldvh-base", "intents", "intent-11111111-1111-4111-8111-111111111111.md");
    await writeFile(
      intentPath,
      "---\r\nobject_uid: 11111111-1111-4111-8111-111111111111\r\nfact_type_key: intent\r\ntitle: 旧版开放意图\r\nstatus: open\r\ncreated_at: 2026-10-01T00:00:00Z\r\n---\r\n\r\n# 旧版开放意图\r\n\r\n正文。\r\n",
      "utf8",
    );

    const suggestPitPath = join(repo, "ldvh-base", "pitfalls", "pitfall-22222222-2222-4222-8222-222222222222.md");
    await writeFile(
      suggestPitPath,
      "---\r\nobject_uid: 22222222-2222-4222-8222-222222222222\r\nfact_type_key: pitfall\r\ntitle: 缺少 paths 字段的旧坑\r\nstatus: active\r\nscope: 适用于 src/engine.js。\r\ncreated_at: 2026-10-01T00:00:00Z\r\n---\r\n\r\n# 缺少 paths 字段的旧坑\r\n\r\n正文。\r\n",
      "utf8",
    );

    const deadPitPath = join(repo, "ldvh-base", "pitfalls", "pitfall-33333333-3333-4333-8333-333333333333.md");
    await writeFile(
      deadPitPath,
      "---\nobject_uid: 33333333-3333-4333-8333-333333333333\nfact_type_key: pitfall\ntitle: 死路径旧坑\nstatus: active\npaths:\n  - removed/dead-file.js\ncreated_at: 2026-10-01T00:00:00Z\n---\n\n# 死路径旧坑\n\n正文。\n",
      "utf8",
    );

    const oldReportPath = join(repo, "ldvh-base", "reports", "report-44444444-4444-4444-8444-444444444444.md");
    await writeFile(oldReportPath, "---\ntitle: 旧调研\n---\n\n# 旧调研\n", "utf8");

    // 预置一个旧版本托管 hook（缺少 prepare-commit-msg 且版本 2.1.0）
    const hooksDir = join(repo, ".git", "hooks");
    const sharedPaths = resolveSharedGitGateRuntimePaths({ dataPath });
    await writeFile(
      join(hooksDir, "commit-msg"),
      renderHook({
        runnerPath: sharedPaths.runnerPath,
        workspaceRoot: sharedPaths.workspaceRoot,
        bundleVersion: "2.1.0",
        hookName: "commit-msg",
      }),
      { encoding: "utf8", mode: 0o755 },
    );

    // 1) 干跑：预测所有变更，但不修改任何文件
    const dry = await runProjectMigration({ projectRoot: repo, dataPath, apply: false, archiveReports: false });
    assert.equal(dry.ok, true);
    assert.equal(dry.applied, false);
    assert.equal(dry.intentsNormalized.length, 1);
    assert.equal(dry.intentsNormalized[0].to, "active");
    assert.equal(dry.pathsSuggested.length, 1);
    assert.deepEqual(dry.pathsSuggested[0].paths, ["src/engine.js"]);
    assert.equal(dry.deadPathPitfalls.length, 1);
    assert.equal(dry.reportsPendingCount, 1);
    assert.equal(dry.hookUpgrade.needed, true);
    assert.match(await readFile(intentPath, "utf8"), /status: open/);

    // 2) 实际迁移（含 --archive-reports）
    const applied = await runProjectMigration({ projectRoot: repo, dataPath, apply: true, archiveReports: true });
    assert.equal(applied.ok, true);
    assert.equal(applied.applied, true);
    assert.equal(applied.reportsArchived.length, 1);
    assert.equal(applied.hookUpgrade.upgraded, true);

    assert.match(await readFile(intentPath, "utf8"), /status: active/);
    assert.match(await readFile(suggestPitPath, "utf8"), /src\/engine\.js/);
    await stat(join(repo, "docs", "archived-reports", "report-44444444-4444-4444-8444-444444444444.md"));
    const deadStillExists = await stat(deadPitPath).then(() => true, () => false);
    assert.equal(deadStillExists, true, "死路径坑只报告不自动删除");

    const inspected = await inspectHook(repo);
    assert.equal(inspected.expectedHookBundleVersion, HOOK_BUNDLE_VERSION);
    assert.equal(inspected.hooks.find((h) => h.name === "prepare-commit-msg")?.state, "managed");

    // 3) 幂等性：再次执行迁移 changedCount === 0
    const rerun = await runProjectMigration({ projectRoot: repo, dataPath, apply: true, archiveReports: true });
    assert.equal(rerun.changedCount, 0);
    assert.equal(rerun.deadPathPitfalls.length, 1);

    // 4) CLI 端到端冒烟
    const { stdout } = await execFileAsync(
      process.execPath,
      ["cli/ldvh.mjs", "migrate", "--project", repo, "--json"],
      { env: { ...process.env, LDVH_DATA_DIR: join(base, "data") } },
    );
    const cliJson = JSON.parse(stdout);
    assert.equal(cliJson.ok, true);
    assert.equal(cliJson.changedCount, 0);
  });
});
