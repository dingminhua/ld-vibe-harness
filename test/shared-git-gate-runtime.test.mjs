import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { createDataPathResolver } from "../lib/data-root.js";
import { ensureRegistrationCarrier, initializeFactSource, registerProject } from "../lib/governed-projects.js";
import { createGovernanceHandler } from "../lib/host-api.js";
import { installHook } from "../lib/hook-manager.js";
import { repairGovernedProjectHooks } from "../lib/hook-repair.js";
import { compareSemver, parseSemver } from "../lib/semver-util.js";
import {
  SHARED_RUNTIME_FILES,
  ensureSharedGitGateRuntime,
  inspectSharedGitGateRuntime,
  resolveSharedGitGateRuntimePaths,
} from "../lib/shared-git-gate-runtime.js";
import { handleCodexHook } from "../hooks/codex.mjs";
import { gateEnv, gitOk, initRepo, pluginRoot, signatureEnv, withTemp } from "./helpers.mjs";

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(dirname(dirname(fileURLToPath(import.meta.url))));

async function seedFakeSourcePlugin(targetRoot, { version, patchRunnerMarker = "" } = {}) {
  await mkdir(join(targetRoot, "lib"), { recursive: true });
  await writeFile(
    join(targetRoot, "package.json"),
    `${JSON.stringify({ name: "ld-vibe-harness", version, type: "module" }, null, 2)}\n`,
    "utf8",
  );
  for (const filename of SHARED_RUNTIME_FILES) {
    let content = await readFile(join(REPO_ROOT, "lib", filename), "utf8");
    if (filename === "git-gate-runner.js" && patchRunnerMarker) {
      content += `\n// ${patchRunnerMarker}\n`;
    }
    await writeFile(join(targetRoot, "lib", filename), content, "utf8");
  }
}

test("SemVer 工具支持预发布比较并拒绝非法版本号", () => {
  assert.equal(compareSemver("0.0.0-older", "1.0.0-dev.3"), -1);
  assert.equal(compareSemver("1.0.0-dev.3", "2.0.0"), -1);
  assert.equal(compareSemver("2.0.0", "2.1.0"), -1);
  assert.equal(compareSemver("2.2.0", "2.1.0"), 1);
  assert.equal(compareSemver("2.1.0", "2.1.0+build.1"), 0);
  assert.equal(parseSemver("01.2.3"), null);
  assert.equal(compareSemver("unknown", "2.1.0"), null);
});

test("静态扫描：共享 Git Gate 9 文件闭包严格零第三方外部依赖", async () => {
  const localImports = new Set();
  const externalImports = new Set();
  for (const filename of SHARED_RUNTIME_FILES) {
    const src = await readFile(join(REPO_ROOT, "lib", filename), "utf8");
    for (const match of src.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
      const spec = match[1];
      if (spec.startsWith("node:")) continue;
      if (spec.startsWith("./")) {
        const clean = spec.slice(2);
        assert.ok(SHARED_RUNTIME_FILES.includes(clean), `${filename} 导入的 ${spec} 不在 SHARED_RUNTIME_FILES 白名单中`);
        localImports.add(clean);
      } else {
        externalImports.add(spec);
      }
    }
  }
  assert.deepEqual([...externalImports], [], "共享 Git Gate 闭包不得依赖任何 node_modules 第三方包");
  assert.ok(localImports.size >= 5);
});

test("脱离仓库且无 node_modules 下共享运行时能实际拦截与放行，且删除源插件目录后仍可提交", async () => {
  await withTemp("ldvh-shared-e2e.", async (base) => {
    const fakeSource = join(base, "ephemeral-host-plugin");
    const dataDir = join(base, "isolated #data with spaces");
    const dataPath = createDataPathResolver(dataDir);
    await seedFakeSourcePlugin(fakeSource, { version: "0.4.1" });

    const synced = await ensureSharedGitGateRuntime({
      dataPath,
      sourceRoot: fakeSource,
      hookBundleVersion: "3.0.0",
    });
    assert.equal(synced.synced, true);
    assert.equal((await inspectSharedGitGateRuntime({ dataPath })).valid, true);

    // 删除“源插件目录”，模拟卸载了其中一个宿主
    await rm(fakeSource, { recursive: true, force: true });

    // 验证同步后的目录树内完全不存在任何 node_modules
    const treeEntries = await readdir(synced.runtimeRoot, { recursive: true });
    assert.equal(treeEntries.some((entry) => entry.includes("node_modules")), false);

    const repo = await initRepo(base, { stage: false });
    const installed = await installHook({
      projectRoot: repo,
      runnerPath: synced.runnerPath,
      workspaceRoot: synced.workspaceRoot,
    });
    assert.equal(installed.ok, true, installed.error?.message);

    await mkdir(join(repo, "ldvh-base", "norms"), { recursive: true });
    await writeFile(join(repo, "ldvh-base", "norms", "norm-bad.md"), "# missing frontmatter\n");
    await gitOk(repo, ["add", "ldvh-base/norms/norm-bad.md"]);

    const commitEnv = { ...gateEnv(signatureEnv()), LDVH_DATA_DIR: dataDir };
    delete commitEnv.LDVH_WORKSPACE_ROOT;

    // 坏 frontmatter 的 ldvh-base carrier 必须被 pre-commit/commit-msg 拦截
    const blocked = await gitOk(repo, ["commit", "-m", "bad carrier"], { env: commitEnv });
    assert.equal(blocked.ok, false);
    assert.match(blocked.stderr, /LDVH Git Gate \((?:pre-commit|commit-msg)\) failed/);
    assert.match(blocked.stderr, /norm_carrier_unparseable/);

    const uid = "11111111-1111-4111-8111-111111111111";
    await rm(join(repo, "ldvh-base", "norms", "norm-bad.md"), { force: true });
    await gitOk(repo, ["reset", "-q", "HEAD", "--", "ldvh-base/norms/norm-bad.md"]);
    await mkdir(join(repo, "ldvh-base", "norms"), { recursive: true });
    await writeFile(
      join(repo, "ldvh-base", "norms", `norm-${uid}.md`),
      `---\nobject_uid: ${uid}\nfact_type_key: norm\ntitle: 测试规范\nstatus: active\ndirection_key: test-shared-norm\n---\n\n# 测试规范\n`,
      "utf8",
    );
    await gitOk(repo, ["add", `ldvh-base/norms/norm-${uid}.md`]);

    // 有活跃 AI 会话时 prepare-commit-msg 自动注入署名并通过 commit-msg（无需手填 trailers 与 关键变更:）
    const passed = await gitOk(repo, ["commit", "-m", "feat: 验证共享运行时独立提交与自动署名"], { env: commitEnv });
    assert.equal(passed.ok, true, passed.stderr);
    const show = await gitOk(repo, ["log", "-1", "--format=%B"], { env: commitEnv });
    assert.match(show.out, /LDVH-Provider:\s*deepseek-harness/);
    assert.match(show.out, /LDVH-Model:\s*test/);
  });
});

test("共享运行时严格单调不降级：高版本不被低版本覆盖，同版本异指纹默认保留并支持 force 切换快照", async () => {
  await withTemp("ldvh-shared-mono.", async (base) => {
    const dataPath = createDataPathResolver(join(base, "data"));
    const v041A = join(base, "src-041-a");
    const v041B = join(base, "src-041-b");
    const v050 = join(base, "src-050");
    await seedFakeSourcePlugin(v041A, { version: "0.4.1" });
    await seedFakeSourcePlugin(v041B, { version: "0.4.1", patchRunnerMarker: "variant-b" });
    await seedFakeSourcePlugin(v050, { version: "0.5.0", patchRunnerMarker: "variant-050" });

    const first = await ensureSharedGitGateRuntime({ dataPath, sourceRoot: v041A, hookBundleVersion: "2.1.0" });
    assert.equal(first.synced, true);
    assert.equal(first.manifest.package_version, "0.4.1");

    // 1. 同版本异指纹默认保持不动
    const samePreserved = await ensureSharedGitGateRuntime({ dataPath, sourceRoot: v041B, hookBundleVersion: "2.1.0" });
    assert.equal(samePreserved.synced, false);
    assert.equal(samePreserved.skippedReason, "same_version_preserved");
    assert.equal(samePreserved.manifest.active_release, first.manifest.active_release);

    // 2. 同版本 force=true 强制切换并保留 previous_release
    const forced = await ensureSharedGitGateRuntime({ dataPath, sourceRoot: v041B, hookBundleVersion: "2.1.0", force: true });
    assert.equal(forced.synced, true);
    assert.equal(forced.manifest.previous_release, first.manifest.active_release);
    assert.notEqual(forced.manifest.active_release, first.manifest.active_release);

    // 3. 高版本 0.5.0 覆盖升级
    const upgraded = await ensureSharedGitGateRuntime({ dataPath, sourceRoot: v050, hookBundleVersion: "2.2.0" });
    assert.equal(upgraded.synced, true);
    assert.equal(upgraded.manifest.package_version, "0.5.0");
    assert.equal(upgraded.manifest.hook_bundle_version, "2.2.0");

    // 4. 低版本 0.4.1 启动不得降级覆写 0.5.0
    const blockedDowngrade = await ensureSharedGitGateRuntime({ dataPath, sourceRoot: v041A, hookBundleVersion: "2.1.0" });
    assert.equal(blockedDowngrade.synced, false);
    assert.equal(blockedDowngrade.skippedReason, "newer_installed");
    assert.equal(blockedDowngrade.manifest.package_version, "0.5.0");
    assert.equal(blockedDowngrade.manifest.active_release, upgraded.manifest.active_release);
  });
});

test("host-api 只读路由零写盘；Codex SessionStart 仅修复当前受管辖仓库且不碰未同步其他仓库", async () => {
  await withTemp("ldvh-shared-hosts.", async (base) => {
    const dataPath = createDataPathResolver(join(base, "data"));
    const repoCurrent = await initRepo(join(base, "repo-current"));
    const repoOther = await initRepo(join(base, "repo-other"));
    await initializeFactSource(repoCurrent);
    await initializeFactSource(repoOther);
    await ensureRegistrationCarrier(dataPath);
    await registerProject(dataPath, { id: "current", path: repoCurrent });
    await registerProject(dataPath, { id: "other", path: repoOther });

    // 1. 验证只读 inspect 路由不会把共享运行时写入磁盘
    const handler = createGovernanceHandler({ dshHomePath: dataPath, sourceRoot: REPO_ROOT });
    const req = {
      method: "GET",
      url: "/ldvh/api/governed-projects",
      [Symbol.asyncIterator]: async function* () {},
    };
    let statusCode = 0;
    let body = "";
    const res = {
      statusCode: 0,
      setHeader() {},
      end(chunk) {
        statusCode = this.statusCode;
        body += String(chunk ?? "");
      },
    };
    await handler(req, res);
    assert.equal(statusCode, 200);
    assert.equal(JSON.parse(body).ok, true);
    assert.equal((await inspectSharedGitGateRuntime({ dataPath })).exists, false);

    // 2. Codex SessionStart 自动同步共享运行时并仅修复当前 repoCurrent
    await handleCodexHook(
      { hook_event_name: "SessionStart", session_id: "codex-s1", cwd: repoCurrent },
      { dataPath },
    );
    const sharedState = await inspectSharedGitGateRuntime({ dataPath });
    assert.equal(sharedState.valid, true);
    assert.equal((await lstat(join(repoCurrent, ".git", "hooks", "commit-msg"))).isFile(), true);
    await assert.rejects(lstat(join(repoOther, ".git", "hooks", "commit-msg")), (err) => err?.code === "ENOENT");

    // 3. repairGovernedProjectHooks 不传 projectRoot 时修复剩余仓库并保持幂等
    const repairedAll = await repairGovernedProjectHooks({ dshHomePath: dataPath, sourceRoot: REPO_ROOT });
    assert.equal(repairedAll.ok, true);
    assert.equal(repairedAll.value.repaired.length, 1);
    assert.equal((await lstat(join(repoOther, ".git", "hooks", "commit-msg"))).isFile(), true);
  });
});

test("真实 CLI host doctor 在三宿主无配置场景下仅做只读校验且不写盘", async () => {
  const sandbox = await mkdtemp(join(tmpdir(), "ldvh-cli-ro-"));
  const repo = join(sandbox, "repo");
  const dataDir = join(sandbox, "data");
  try {
    await execFileAsync("git", ["init", "-q", repo]);
    const runtimeRoot = resolveSharedGitGateRuntimePaths({ dataPath: createDataPathResolver(dataDir) }).runtimeRoot;
    await execFileAsync(
      process.execPath,
      [join(pluginRoot, "cli", "ldvh.mjs"), "host", "doctor", "--host", "dsh", "--project", repo],
      { env: { ...process.env, LDVH_DATA_DIR: dataDir } },
    ).catch(() => {});
    await assert.rejects(lstat(runtimeRoot), (err) => err?.code === "ENOENT");
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});
