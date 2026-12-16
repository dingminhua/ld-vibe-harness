import assert from "node:assert/strict";
import test from "node:test";
import { chmod, lstat, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
	HOOK_BUNDLE_VERSION,
	INTERPRETER_UNAVAILABLE_MARKER,
	cleanGitEnvironment,
	defaultInterpreterCandidates,
	hasValidInterpreterOrder,
	inspectHook,
	installHook,
	parseHookInterpreters,
	parseHookPaths,
	parseManagedHook,
	renderHook,
	resolveIdentity,
	resolveShCommand,
	uninstallHook,
} from "../lib/hook-manager.js";
import { gateEnv, git, gitOk, initRepo, pluginRoot, runnerPath, signatureEnv, VALID_COMMIT_MESSAGE, withTemp } from "./helpers.mjs";

const execFileAsync = promisify(execFile);

async function runHookWithEnv(hookPath, messageFile, cwd, env) {
	const command = process.platform === "win32" ? await resolveShCommand() : hookPath;
	const args = process.platform === "win32" ? [hookPath, messageFile] : [messageFile];
	try {
		const result = await execFileAsync(command, args, { cwd, env: { ...cleanGitEnvironment(), ...env }, encoding: "utf8", timeout: 20000 });
		return { code: 0, stdout: result.stdout, stderr: result.stderr };
	} catch (error) {
		return { code: typeof error?.code === "number" ? error.code : 1, stdout: error?.stdout ?? "", stderr: error?.stderr ?? String(error?.message || error) };
	}
}


test("resolveIdentity requires a non-empty absolute path", async () => {
	await assert.rejects(resolveIdentity("relative/path"), /non-empty absolute path/);
	await assert.rejects(resolveIdentity(""), /non-empty absolute path/);
	await assert.rejects(resolveIdentity(undefined), /non-empty absolute path/);
});

test("resolveIdentity requires an existing regular directory", async () => {
	await withTemp("ldvh-hm.", async (base) => {
		await assert.rejects(resolveIdentity(join(base, "does-not-exist")), (error) => error?.code === "ENOENT");
		const file = join(base, "plain-file");
		await writeFile(file, "not a directory\n");
		await assert.rejects(resolveIdentity(file), /must be a directory/);
	});
});

test("resolveIdentity rejects a subdirectory of a repository (strict Git root)", async () => {
	await withTemp("ldvh-hm.", async (base) => {
		const root = await initRepo(base);
		await mkdir(join(root, "sub"));
		await assert.rejects(resolveIdentity(join(root, "sub")), /must be the Git root, not a subdirectory/);
		const identity = await resolveIdentity(root);
		assert.equal(identity.projectRoot, await realpath(root));
	});
});

test("resolveIdentity rejects a bare repository", async () => {
	await withTemp("ldvh-hm.", async (base) => {
		await git(base, ["init", "-q", "--bare", join(base, "bare.git")]);
		await assert.rejects(resolveIdentity(join(base, "bare.git")), /work tree/);
	});
});

test("resolveIdentity rejects a repo whose hooks path is not a regular directory", async () => {
	await withTemp("ldvh-hm.", async (base) => {
		const root = await initRepo(base);
		await rm(join(root, ".git", "hooks"), { recursive: true, force: true });
		await mkdir(join(base, "hooks-target"));
		await symlink(
			join(base, "hooks-target"),
			join(root, ".git", "hooks"),
			process.platform === "win32" ? "junction" : undefined,
		);
		await assert.rejects(resolveIdentity(root), /Git hooks path must be a regular directory/);
	});
});

test("resolveIdentity reports identity for a governed repository", async () => {
	await withTemp("ldvh-hm.", async (base) => {
		const root = await initRepo(base);
		const identity = await resolveIdentity(root);
		const canonicalRoot = await realpath(root);
		assert.equal(identity.projectRoot, canonicalRoot);
		assert.equal(identity.gitCommonDir, join(canonicalRoot, ".git"));
		assert.equal(identity.hookDirectory, join(canonicalRoot, ".git", "hooks"));
		assert.equal(identity.hookPath, join(canonicalRoot, ".git", "hooks", "commit-msg"));
	});
});

test("inspectHook reports unavailable for a directory that is not a Git repository", async () => {
	await withTemp("ldvh-hm.", async (base) => {
		await mkdir(join(base, "not-a-repo"));
		const status = await inspectHook(join(base, "not-a-repo"));
		assert.equal(status.state, "unavailable");
		assert.match(status.detail, /not a git repository/i);
	});
});

test("inspectHook tolerates a missing hooks directory and reports absent", async () => {
	await withTemp("ldvh-hm.", async (base) => {
		const root = await initRepo(base);
		await rm(join(root, ".git", "hooks"), { recursive: true, force: true });
		const status = await inspectHook(root);
		assert.equal(status.state, "absent");
	});
});


test("parseManagedHook round-trips a rendered Hook and detects body tampering", () => {
	const rendered = renderHook({ runnerPath, workspaceRoot: "/tmp/example" });
	const parsed = parseManagedHook(rendered);
	assert.equal(parsed.owned, true);
	assert.equal(parsed.valid, true);
	assert.equal(parsed.version, HOOK_BUNDLE_VERSION);
	assert.ok(parsed.body.includes("ldvh-hook-bundle-version"));

	const tampered = rendered.replace("set -eu", "set -eu #tampered");
	const parsedTampered = parseManagedHook(tampered);
	assert.equal(parsedTampered.owned, true);
	assert.equal(parsedTampered.valid, false);
	assert.equal(parsedTampered.version, HOOK_BUNDLE_VERSION);
});

test("parseManagedHook rejects content that is not an LDVH-managed Hook", () => {
	assert.equal(parseManagedHook("#!/bin/sh\necho third-party\nexit 0\n").owned, false);
	assert.equal(parseManagedHook("no shebang at all").owned, false);
	assert.deepEqual(parseManagedHook("#!/bin/sh\n# some other marker\nbody\n"), { owned: false, valid: false, version: null });
});

test("inspectHook reports digest tampering as a conflict and never deletes it", async () => {
	await withTemp("ldvh-hm.", async (base) => {
		const root = await initRepo(base);
		const install = await installHook({ projectRoot: root, runnerPath, workspaceRoot: base });
		assert.equal(install.ok, true);

		const hookPath = join(root, ".git", "hooks", "commit-msg");
		const original = await readFile(hookPath, "utf8");
		const tampered = original.replace("set -eu", "set -eu #tampered");
		await writeFile(hookPath, tampered, { mode: 0o755 });

		const status = await inspectHook(root);
		assert.equal(status.state, "conflict");
		assert.match(status.detail, /digest does not match/);
		assert.equal(status.hookBundleVersion, HOOK_BUNDLE_VERSION);

		const removed = await uninstallHook(root);
		assert.equal(removed.ok, false);
		assert.equal(removed.error.code, "hook_conflict");
		assert.equal(await readFile(hookPath, "utf8"), tampered, "tampered Hook must be preserved");
	});
});

test("cleanGitEnvironment strips ambient Git override variables", () => {
	const keys = ["GIT_DIR", "GIT_WORK_TREE", "MY_VAR"];
	const snapshot = new Map(keys.map((key) => [key, Object.prototype.hasOwnProperty.call(process.env, key) ? process.env[key] : undefined]));
	try {
		process.env.GIT_DIR = "/ambient-git-dir";
		process.env.GIT_WORK_TREE = "/ambient-work-tree";
		process.env.MY_VAR = "keep-me";
		const plain = cleanGitEnvironment({});
		assert.equal(plain.GIT_DIR, undefined, "ambient GIT_DIR must be stripped");
		assert.equal(plain.GIT_WORK_TREE, undefined, "ambient GIT_WORK_TREE must be stripped");
		assert.equal(plain.MY_VAR, "keep-me", "unrelated ambient vars must survive");
		assert.equal(plain.GIT_TERMINAL_PROMPT, "0");
		const explicit = cleanGitEnvironment({ GIT_INDEX_FILE: "/explicit/preflight-index", GIT_DIR: "/explicit-dir" });
		assert.equal(explicit.GIT_INDEX_FILE, "/explicit/preflight-index", "explicit GIT_INDEX_FILE must survive");
		assert.equal(explicit.GIT_DIR, "/explicit-dir", "explicit GIT_DIR must survive");
		assert.equal(explicit.MY_VAR, "keep-me", "unrelated ambient vars survive alongside explicit extras");
	} finally {
		for (const [key, value] of snapshot) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
});


test("hook lifecycle: absent -> install -> managed -> uninstall -> absent", async () => {
	await withTemp("ldvh-hm.", async (base) => {
		const root = await initRepo(base);
		const absent = await inspectHook(root);
		assert.equal(absent.state, "absent");
		assert.equal(absent.hookBundleVersion, null);

		const install = await installHook({ projectRoot: root, runnerPath, workspaceRoot: base });
		assert.equal(install.ok, true, install.error?.message);
		assert.equal(install.value.state, "managed");
		assert.equal(install.value.hookBundleVersion, HOOK_BUNDLE_VERSION);
		const content = await readFile(join(root, ".git", "hooks", "commit-msg"), "utf8");
		assert.match(content, /^#!\/bin\/sh\n# ldvh-native-commit-msg-hook: v1 sha256:/);
		assert.doesNotMatch(content, /exec node /);
		assert.match(content, /for candidate in/);
		assert.match(content, /node_bin=\$candidate/);
		assert.match(content, /ELECTRON_RUN_AS_NODE=1 exec "\$node_bin"/);

		const managed = await inspectHook(root);
		assert.equal(managed.state, "managed");
		assert.equal(managed.detail, "LDVH Git Hook is current");

		const removed = await uninstallHook(root);
		assert.equal(removed.ok, true);
		assert.equal(removed.value.state, "absent");
		assert.equal((await inspectHook(root)).state, "absent");
	});
});

test("installHook recreates the hooks directory when it is missing", async () => {
	await withTemp("ldvh-hm.", async (base) => {
		const root = await initRepo(base);
		await rm(join(root, ".git", "hooks"), { recursive: true, force: true });
		const install = await installHook({ projectRoot: root, runnerPath, workspaceRoot: base });
		assert.equal(install.ok, true, install.error?.message);
		assert.equal(install.value.state, "managed");
		assert.ok((await lstat(join(root, ".git", "hooks"))).isDirectory());
	});
});

test("installHook succeeds on a clean tree via the synthetic preflight index", async () => {
	await withTemp("ldvh-hm.", async (base) => {
		const root = await initRepo(base, { stage: false });
		const install = await installHook({ projectRoot: root, runnerPath, workspaceRoot: base });
		assert.equal(install.ok, true, install.error?.message);
		assert.equal(install.value.state, "managed");
		assert.equal(await git(root, ["diff", "--cached"]), "", "the real Index must stay empty");
	});
});

test("real prepare-commit-msg & commit-msg: ldvh-base/ 错签名或坏载体被拦，合法载体自动注入署名并放行", async () => {
	await withTemp("ldvh-hm.", async (base) => {
		const root = await initRepo(base);
		const install = await installHook({ projectRoot: root, runnerPath, workspaceRoot: base });
		assert.equal(install.ok, true, install.error?.message);

		const uid = "11111111-1111-4111-8111-111111111111";
		await mkdir(join(root, "ldvh-base", "norms"), { recursive: true });
		await writeFile(
			join(root, "ldvh-base", "norms", `norm-${uid}.md`),
			`---\nobject_uid: ${uid}\nfact_type_key: norm\ntitle: 测试规范\nstatus: active\ndirection_key: hm-real-test\n---\n\n# 测试规范\n`,
			"utf8",
		);
		await gitOk(root, ["add", `ldvh-base/norms/norm-${uid}.md`]);

		const commitEnv = { ...gateEnv(signatureEnv()), LDVH_WORKSPACE_ROOT: pluginRoot };
		// 显式写错的 LDVH-Model 应被 commit-msg 拦截（prepare-commit-msg --if-exists doNothing 不会覆盖已存在的错误值）
		const blocked = await gitOk(root, ["commit", "-m", "feat: 错模型签名\n\nLDVH-Provider: deepseek-harness\nLDVH-Model: wrong-model\n"], { env: commitEnv });
		assert.equal(blocked.ok, false, "错署名提交 ldvh-base/ 必须被拦截");
		assert.match(blocked.stderr, /LDVH Git Gate \(commit-msg\) failed/);
		assert.match(blocked.stderr, /validation\/signature_model_mismatch/);

		// 普通提交消息由 prepare-commit-msg 自动注入署名并经 commit-msg 放行
		const passed = await gitOk(root, ["commit", "-m", "feat: 接入 ldvh 自动署名提交"], { env: commitEnv });
		assert.equal(passed.ok, true, `auto-signed commit must pass: ${passed.stderr}`);
		const msgBody = await git(root, ["log", "-1", "--format=%B"]);
		assert.match(msgBody, /接入 ldvh 自动署名提交/);
		assert.match(msgBody, /LDVH-Provider:\s*deepseek-harness/);
		assert.match(msgBody, /LDVH-Model:\s*test/);
	});
});

test("preflight synthetic index stays tiny on a repository with commit history", async () => {
	await withTemp("ldvh-hm.", async (base) => {
		const root = await initRepo(base);
		await git(root, ["commit", "-m", "initial"]);
		const chunk = "y".repeat(1024);
		for (let i = 0; i < 6; i++) {
			const name = `bulk-${i}.txt`;
			await writeFile(join(root, name), chunk.repeat(1200));
			await git(root, ["add", name]);
		}
		await git(root, ["commit", "-m", "chore(code): 批量添加文件"]);

		const install = await installHook({ projectRoot: root, runnerPath, workspaceRoot: base });
		assert.equal(install.ok, true, install.error?.message);
		assert.equal(install.value.state, "managed");
	});
});

test("preflight still succeeds on a repository without any commit", async () => {
	await withTemp("ldvh-hm.", async (base) => {
		const root = await initRepo(base);
		const install = await installHook({ projectRoot: root, runnerPath, workspaceRoot: base });
		assert.equal(install.ok, true, install.error?.message);
		assert.equal(install.value.state, "managed");
	});
});


test("third-party Hook: install and uninstall refuse and leave zero bytes changed", async () => {
	await withTemp("ldvh-hm.", async (base) => {
		const root = await initRepo(base);
		const hookPath = join(root, ".git", "hooks", "commit-msg");
		const thirdParty = "#!/bin/sh\necho 'third-party gate'\nexit 0\n";
		await writeFile(hookPath, thirdParty, { mode: 0o755 });
		const before = await readFile(hookPath, "utf8");

		assert.equal((await inspectHook(root)).state, "conflict");

		const install = await installHook({ projectRoot: root, runnerPath, workspaceRoot: base });
		assert.equal(install.ok, false);
		assert.equal(install.error.code, "hook_conflict");
		assert.match(install.error.message, /unmanaged commit-msg Hook already exists/);

		const removed = await uninstallHook(root);
		assert.equal(removed.ok, false);
		assert.equal(removed.error.code, "hook_conflict");

		assert.equal(await readFile(hookPath, "utf8"), before, "third-party Hook must stay byte-identical");
	});
});


test("uninstallHook is a no-op success on an absent Hook", async () => {
	await withTemp("ldvh-hm.", async (base) => {
		const root = await initRepo(base);
		const first = await uninstallHook(root);
		assert.equal(first.ok, true);
		assert.equal(first.value.state, "absent");
		const second = await uninstallHook(root);
		assert.equal(second.ok, true);
	});
});

test("uninstallHook removes the surviving managed Hook in a mixed managed/absent state", async () => {
	await withTemp("ldvh-hm.", async (base) => {
		const root = await initRepo(base);
		await installHook({ projectRoot: root, runnerPath, workspaceRoot: base });
		const hooksDir = join(root, ".git", "hooks");
		await rm(join(hooksDir, "pre-commit"), { force: true });

		const status = await inspectHook(root);
		assert.equal(status.state, "absent", "aggregated state collapses to absent when one Hook is missing");
		const removed = await uninstallHook(root);
		assert.equal(removed.ok, true);
		await assert.rejects(readFile(join(hooksDir, "commit-msg")), (error) => error?.code === "ENOENT", "surviving managed Hook must be removed");
	});
});

test("uninstallHook removes only commit-msg and keeps the hooks directory", async () => {
	await withTemp("ldvh-hm.", async (base) => {
		const root = await initRepo(base);
		await installHook({ projectRoot: root, runnerPath, workspaceRoot: base });
		await writeFile(join(root, ".git", "hooks", "post-commit.sample"), "#!/bin/sh\n", { mode: 0o755 });

		const removed = await uninstallHook(root);
		assert.equal(removed.ok, true);
		assert.equal(removed.value.state, "absent");
		await assert.rejects(readFile(join(root, ".git", "hooks", "commit-msg")), (error) => error?.code === "ENOENT");
		assert.ok((await lstat(join(root, ".git", "hooks"))).isDirectory(), "hooks directory must remain");
		assert.equal(await readFile(join(root, ".git", "hooks", "post-commit.sample"), "utf8"), "#!/bin/sh\n");
	});
});


const PATH_WITHOUT_NODE = "/usr/bin:/bin";

test("Hook runs under a PATH without node (friction 6cb53179 regression)", async (t) => {
	if (process.platform === "win32") {
		t.skip("PATH=/usr/bin:/bin 与 shell 退出码 127 是 POSIX 语义；Windows Hook 载体差异按红线4 登记为未覆盖");
	}
	await withTemp("ldvh-hm.", async (base) => {
		const root = await initRepo(base);
		const rendered = renderHook({ runnerPath, workspaceRoot: base, interpreterCandidates: ["node", "nodejs"] });
		const hook = join(base, "commit-msg");
		await writeFile(hook, rendered, { mode: 0o755 });

		const invalid = join(base, "invalid-message");
		await writeFile(invalid, "bad\n", "utf8");
		const result = await runHookWithEnv(hook, invalid, root, { PATH: PATH_WITHOUT_NODE });

		assert.equal(result.code, 127, `expected 127, got ${result.code}: ${result.stderr}`);
		assert.ok(
			result.stderr.includes(INTERPRETER_UNAVAILABLE_MARKER),
			`stderr must carry the marker so it is distinguishable from a validation failure; got: ${result.stderr}`,
		);
		assert.doesNotMatch(result.stderr, /exec: node: not found/);
	});
});

test("Hook still validates when node is baked as an absolute path and PATH lacks node", async (t) => {
	if (process.platform === "win32") {
		t.skip("构造无 node 的 POSIX PATH 在 Windows 上不可复现；按红线4 登记为未覆盖");
		return;
	}
	await withTemp("ldvh-hm.", async (base) => {
		const root = await initRepo(base);
		await mkdir(join(root, "ldvh-base", "norms"), { recursive: true });
		await writeFile(join(root, "ldvh-base", "norms", "norm-bad.md"), "# bad fixture\n");
		await gitOk(root, ["add", "ldvh-base/norms/norm-bad.md"]);
		const rendered = renderHook({ runnerPath, workspaceRoot: base, interpreterCandidates: [process.execPath, "node"] });
		const hook = join(base, "commit-msg");
		await writeFile(hook, rendered, { mode: 0o755 });

		const msg = join(base, "message");
		await writeFile(msg, "feat: 测试\n", "utf8");
		const blocked = await runHookWithEnv(hook, msg, root, { PATH: PATH_WITHOUT_NODE });
		assert.notEqual(blocked.code, 0, "invalid carrier must still be blocked");
		assert.doesNotMatch(blocked.stderr, /exec: node: not found/);
		assert.doesNotMatch(blocked.stderr, new RegExp(INTERPRETER_UNAVAILABLE_MARKER.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
		assert.match(blocked.stderr, /LDVH Git Gate \(commit-msg\) failed/);
	});
});

test("preflight refuses a Hook that cannot start the validator (no silent pass)", async (t) => {
	if (process.platform === "win32") {
		t.skip("依赖 sh 的 127 退出码语义；Windows 上按红线4 登记为未覆盖（gate 其它用例仍验证 fail-closed）");
	}
	await withTemp("ldvh-hm.", async (base) => {
		const root = await initRepo(base);
		const broken = renderHook({ runnerPath, workspaceRoot: base, interpreterCandidates: ["ldvh-definitely-not-an-interpreter"] });
		const hook = join(base, "commit-msg");
		await writeFile(hook, broken, { mode: 0o755 });
		const invalid = join(base, "invalid-message");
		await writeFile(invalid, "bad\n", "utf8");
		const result = await runHookWithEnv(hook, invalid, root, { PATH: PATH_WITHOUT_NODE });
		assert.equal(result.code, 127);
		assert.ok(result.stderr.includes(INTERPRETER_UNAVAILABLE_MARKER));
	});
});

test("installed Hook reports outdated once HOOK_BUNDLE_VERSION moves (propagation)", async () => {
	await withTemp("ldvh-hm.", async (base) => {
		const root = await initRepo(base);
		const stale = renderHook({ runnerPath, workspaceRoot: base, bundleVersion: "0.0.0-older" });
		await writeFile(join(root, ".git", "hooks", "prepare-commit-msg"), renderHook({ runnerPath, workspaceRoot: base, bundleVersion: "0.0.0-older", hookName: "prepare-commit-msg" }), { mode: 0o755 });
		await writeFile(join(root, ".git", "hooks", "commit-msg"), stale, { mode: 0o755 });
		await writeFile(join(root, ".git", "hooks", "pre-commit"), renderHook({ runnerPath, workspaceRoot: base, bundleVersion: "0.0.0-older", hookName: "pre-commit" }), { mode: 0o755 });

		const staleInspect = await inspectHook(root);
		assert.equal(staleInspect.state, "outdated");
		assert.equal(staleInspect.hookBundleVersion, "0.0.0-older");
		assert.equal(staleInspect.expectedHookBundleVersion, HOOK_BUNDLE_VERSION);

		const install = await installHook({ projectRoot: root, runnerPath, workspaceRoot: base });
		assert.equal(install.ok, true, install.error?.message);
		assert.equal(install.value.state, "managed");
		assert.equal(install.value.hookBundleVersion, HOOK_BUNDLE_VERSION);
		const refreshed = await readFile(join(root, ".git", "hooks", "commit-msg"), "utf8");
		assert.doesNotMatch(refreshed, /exec node /);
	});
});
test("a content-matching Hook without the executable bit is outdated, not managed", async () => {
	if (process.platform === "win32") return;
	await withTemp("ldvh-hm.", async (base) => {
		const root = await initRepo(base);
		assert.equal((await installHook({ projectRoot: root, runnerPath, workspaceRoot: base })).value.state, "managed");
		const hookPath = join(root, ".git", "hooks", "commit-msg");
		await chmod(hookPath, 0o644);
		const after = await inspectHook(root);
		assert.equal(after.state, "outdated");
		assert.match(after.detail, /not executable/);
		assert.equal((await installHook({ projectRoot: root, runnerPath, workspaceRoot: base })).value.state, "managed");
	});
});

test("parseHookPaths 能提取 runnerPath 与 workspaceRoot，路径失效时 inspectHook 判为 outdated", async () => {
	await withTemp("ldvh-hm-paths.", async (base) => {
		const root = await initRepo(base);
		assert.equal((await installHook({ projectRoot: root, runnerPath, workspaceRoot: base })).value.state, "managed");
		const hookPath = join(root, ".git", "hooks", "commit-msg");
		const body = await readFile(hookPath, "utf8");
		const parsed = parseHookPaths(body);
		assert.equal(parsed.runnerPath, runnerPath, "应解析出 runnerPath");
		assert.equal(parsed.workspaceRoot, base, "应解析出 workspaceRoot");

		const missingRunner = join(base, "missing-runner.mjs");
		const renderedBroken = renderHook({
			hookName: "commit-msg",
			runnerPath: missingRunner,
			workspaceRoot: base,
		});
		await writeFile(hookPath, renderedBroken, { mode: 0o755 });
		const inspected = await inspectHook(root);
		assert.equal(inspected.state, "outdated");
		assert.match(inspected.detail, /runner no longer exists/);
	});
});

test("旧版 1.0.0-dev.3 与 2.1.1 钩子即使 runnerPath 仍存在也应判为 outdated 并升级至 3.0.0", async () => {
	assert.equal(HOOK_BUNDLE_VERSION, "3.0.0");
	await withTemp("ldvh-hm-legacy.", async (base) => {
		const root = await initRepo(base);
		const legacyCommitMsg = renderHook({ runnerPath, workspaceRoot: base, bundleVersion: "1.0.0-dev.3", hookName: "commit-msg" });
		const legacyPreCommit = renderHook({ runnerPath, workspaceRoot: base, bundleVersion: "1.0.0-dev.3", hookName: "pre-commit" });
		await writeFile(join(root, ".git", "hooks", "commit-msg"), legacyCommitMsg, { mode: 0o755 });
		await writeFile(join(root, ".git", "hooks", "pre-commit"), legacyPreCommit, { mode: 0o755 });

		const inspected = await inspectHook(root);
		assert.equal(inspected.state, "absent");
		assert.equal(inspected.expectedHookBundleVersion, "3.0.0");

		const install = await installHook({ projectRoot: root, runnerPath, workspaceRoot: base });
		assert.equal(install.ok, true, install.error?.message);
		assert.equal(install.value.state, "managed");
		assert.equal(install.value.hookBundleVersion, "3.0.0");
		assert.equal(install.value.rewritten, 3);
	});
});

test("renderHook 兼容 Windows Git worktree 正斜杠绝对路径参数而不重复拼接 worktree 前缀", async () => {
	await withTemp("ldvh-hm-worktree-path.", async (base) => {
		const root = await initRepo(base);
		const fakeRunner = join(base, "runner.js");
		await writeFile(
			fakeRunner,
			"const idx = process.argv.indexOf('--message-file'); process.stdout.write(process.argv[idx + 1] ?? '');\n",
			"utf8",
		);
		const rendered = renderHook({
			runnerPath: fakeRunner,
			workspaceRoot: base,
			interpreterCandidates: [process.execPath],
			hookName: "commit-msg",
		});
		const hookFile = join(root, ".git", "hooks", "commit-msg");
		await writeFile(hookFile, rendered, { mode: 0o755 });
		assert.match(rendered, /\|\s*\[A-Za-z\]:\[\\\\\/\]\*\s*\|/);
		const arg = "C:/work/repo/.git/worktrees/stage/COMMIT_EDITMSG";
		const shExe = await resolveShCommand();
		if (shExe) {
			const execAsync = promisify(execFile);
			const out = await execAsync(shExe, [hookFile, arg], { cwd: root });
			assert.equal(out.stdout, arg);
		}
	});
});

test("同版本钩子指向其它仍存在的插件路径时，传入目标路径应判为 outdated 并重写", async () => {
	await withTemp("ldvh-hm-relocate.", async (base) => {
		const root = await initRepo(base);
		const oldWorkspace = join(base, "old-plugin");
		await mkdir(join(oldWorkspace, "lib"), { recursive: true });
		const oldRunner = join(oldWorkspace, "lib", "git-gate-runner.js");
		await writeFile(oldRunner, "// old runner\n", "utf8");

		await writeFile(
			join(root, ".git", "hooks", "prepare-commit-msg"),
			renderHook({ runnerPath: oldRunner, workspaceRoot: oldWorkspace, hookName: "prepare-commit-msg" }),
			{ mode: 0o755 },
		);
		await writeFile(
			join(root, ".git", "hooks", "commit-msg"),
			renderHook({ runnerPath: oldRunner, workspaceRoot: oldWorkspace, hookName: "commit-msg" }),
			{ mode: 0o755 },
		);
		await writeFile(
			join(root, ".git", "hooks", "pre-commit"),
			renderHook({ runnerPath: oldRunner, workspaceRoot: oldWorkspace, hookName: "pre-commit" }),
			{ mode: 0o755 },
		);

		const compatInspect = await inspectHook(root);
		assert.equal(compatInspect.state, "managed", "未传 expectedRunnerPath 时应保持向后兼容");

		const strictInspect = await inspectHook(root, { expectedRunnerPath: runnerPath, expectedWorkspaceRoot: pluginRoot });
		assert.equal(strictInspect.state, "outdated");
		assert.match(strictInspect.detail, /different installation/);

		const install = await installHook({ projectRoot: root, runnerPath, workspaceRoot: pluginRoot });
		assert.equal(install.ok, true, install.error?.message);
		assert.equal(install.value.rewritten, 3);
		assert.equal(install.value.state, "managed");

		const parsed = parseHookPaths(await readFile(join(root, ".git", "hooks", "commit-msg"), "utf8"));
		assert.equal(parsed.runnerPath, runnerPath);
		assert.equal(parsed.workspaceRoot, pluginRoot);

		const idempotent = await installHook({ projectRoot: root, runnerPath, workspaceRoot: pluginRoot });
		assert.equal(idempotent.ok, true, idempotent.error?.message);
		assert.equal(idempotent.value.rewritten, 0);
	});
});

test("defaultInterpreterCandidates 在 Electron 下优先通用 node 且始终满足顺序不变量", async () => {
	await withTemp("ldvh-hm-interp.", async (base) => {
		const fakeBin = join(base, "bin");
		await mkdir(fakeBin, { recursive: true });
		const standaloneName = process.platform === "win32" ? "node.exe" : "node";
		const standaloneNode = join(fakeBin, standaloneName);
		await writeFile(standaloneNode, "stub\n", { mode: 0o755 });

		const electronCandidates = defaultInterpreterCandidates({
			isElectron: true,
			execPath: "C:\\Program Files\\DeepSeek Harness\\DeepSeek Harness.exe",
			envPath: fakeBin,
			disableCache: true,
		});
		assert.equal(electronCandidates[0], "node");
		assert.equal(electronCandidates[1], "nodejs");
		assert.ok(electronCandidates.includes(standaloneNode));
		assert.equal(electronCandidates[electronCandidates.length - 1], "C:\\Program Files\\DeepSeek Harness\\DeepSeek Harness.exe");
		assert.equal(hasValidInterpreterOrder(electronCandidates), true);

		const nodeCandidates = defaultInterpreterCandidates({
			isElectron: false,
			execPath: process.execPath,
			disableCache: true,
		});
		assert.equal(nodeCandidates[0], "node");
		assert.equal(hasValidInterpreterOrder(nodeCandidates), true);
		assert.equal(hasValidInterpreterOrder(["C:\\App\\DeepSeek Harness.exe", "node"]), false);
	});
});

test("同版本钩子若非标准二进制排在 node 之前判为 outdated，更高版本钩子不被降级", async () => {
	await withTemp("ldvh-hm-semver.", async (base) => {
		const root = await initRepo(base);
		const badOrder = renderHook({
			runnerPath,
			workspaceRoot: pluginRoot,
			bundleVersion: HOOK_BUNDLE_VERSION,
			interpreterCandidates: ["C:\\Program Files\\DeepSeek Harness\\DeepSeek Harness.exe", "node", "nodejs"],
			hookName: "commit-msg",
		});
		assert.deepEqual(parseHookInterpreters(badOrder), [
			"C:\\Program Files\\DeepSeek Harness\\DeepSeek Harness.exe",
			"node",
			"nodejs",
		]);
		await writeFile(
			join(root, ".git", "hooks", "prepare-commit-msg"),
			renderHook({ runnerPath, workspaceRoot: pluginRoot, bundleVersion: HOOK_BUNDLE_VERSION, hookName: "prepare-commit-msg" }),
			{ mode: 0o755 },
		);
		await writeFile(join(root, ".git", "hooks", "commit-msg"), badOrder, { mode: 0o755 });
		await writeFile(
			join(root, ".git", "hooks", "pre-commit"),
			renderHook({ runnerPath, workspaceRoot: pluginRoot, bundleVersion: HOOK_BUNDLE_VERSION, hookName: "pre-commit" }),
			{ mode: 0o755 },
		);

		const inspected = await inspectHook(root, { expectedRunnerPath: runnerPath, expectedWorkspaceRoot: pluginRoot });
		assert.equal(inspected.state, "outdated");
		assert.match(inspected.detail, /interpreter order/i);

		const fixed = await installHook({ projectRoot: root, runnerPath, workspaceRoot: pluginRoot });
		assert.equal(fixed.ok, true, fixed.error?.message);
		assert.equal(fixed.value.rewritten, 1);

		// 更高版本（3.1.0）且路径存活时，低版本宿主绝不降级覆写
		const futureDir = join(base, "future-runtime");
		await mkdir(join(futureDir, "lib"), { recursive: true });
		const futureRunner = join(futureDir, "lib", "git-gate-runner.js");
		await writeFile(futureRunner, "// future runner\n", "utf8");
		const futureHookPrepare = renderHook({ runnerPath: futureRunner, workspaceRoot: futureDir, bundleVersion: "3.1.0", hookName: "prepare-commit-msg" });
		const futureHookMsg = renderHook({ runnerPath: futureRunner, workspaceRoot: futureDir, bundleVersion: "3.1.0", hookName: "commit-msg" });
		const futureHookPre = renderHook({ runnerPath: futureRunner, workspaceRoot: futureDir, bundleVersion: "3.1.0", hookName: "pre-commit" });
		await writeFile(join(root, ".git", "hooks", "prepare-commit-msg"), futureHookPrepare, { mode: 0o755 });
		await writeFile(join(root, ".git", "hooks", "commit-msg"), futureHookMsg, { mode: 0o755 });
		await writeFile(join(root, ".git", "hooks", "pre-commit"), futureHookPre, { mode: 0o755 });

		const newerInspect = await inspectHook(root, { expectedRunnerPath: runnerPath, expectedWorkspaceRoot: pluginRoot });
		assert.equal(newerInspect.state, "managed");
		assert.equal(newerInspect.hookBundleVersion, "3.1.0");

		const noDowngrade = await installHook({ projectRoot: root, runnerPath, workspaceRoot: pluginRoot });
		assert.equal(noDowngrade.ok, true, noDowngrade.error?.message);
		assert.equal(noDowngrade.value.rewritten, 0);
		assert.equal(await readFile(join(root, ".git", "hooks", "commit-msg"), "utf8"), futureHookMsg);
	});
});

test("能力探活能跳过权限拒绝、缺哨兵及假阳性候选并回落到真实 node", async () => {
	await withTemp("ldvh-hm-probe.", async (base) => {
		const root = await initRepo(base);
		const uid = "22222222-2222-4222-8222-222222222222";
		await mkdir(join(root, "ldvh-base", "norms"), { recursive: true });
		await writeFile(
			join(root, "ldvh-base", "norms", `norm-${uid}.md`),
			`---\nobject_uid: ${uid}\nfact_type_key: norm\ntitle: 测试规范\nstatus: active\ndirection_key: probe-norm\n---\n\n# 测试规范\n`,
			"utf8",
		);
		await gitOk(root, ["add", `ldvh-base/norms/norm-${uid}.md`]);

		const binDir = join(base, "fake-bins");
		await mkdir(binDir, { recursive: true });
		const silentZero = join(binDir, "silent-zero.sh");
		const noZstd = join(binDir, "no-zstd.sh");
		const nonExec = join(binDir, "non-exec.sh");
		await writeFile(silentZero, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
		await writeFile(noZstd, "#!/bin/sh\nprintf 'other-output'\nexit 0\n", { mode: 0o755 });
		await writeFile(nonExec, "#!/bin/sh\nexit 126\n", { mode: 0o644 });

		const hook = join(base, "commit-msg");
		const rendered = renderHook({
			runnerPath,
			workspaceRoot: pluginRoot,
			interpreterCandidates: [
				join(binDir, "missing-bin"),
				nonExec,
				silentZero,
				noZstd,
				process.execPath,
			],
		});
		await writeFile(hook, rendered, { mode: 0o755 });

		const invalid = join(base, "invalid-message");
		await writeFile(invalid, "feat: wrong sig\n\nLDVH-Provider: deepseek-harness\nLDVH-Model: wrong\n", "utf8");
		const blocked = await runHookWithEnv(hook, invalid, root, { ...gateEnv(signatureEnv()), LDVH_WORKSPACE_ROOT: pluginRoot });
		assert.notEqual(blocked.code, 0);
		assert.match(blocked.stderr, /LDVH Git Gate \(commit-msg\) failed/);

		const valid = join(base, "valid-message");
		await writeFile(valid, "feat: pass sig\n\nLDVH-Provider: deepseek-harness\nLDVH-Model: test\n", "utf8");
		const passed = await runHookWithEnv(hook, valid, root, { ...gateEnv(signatureEnv()), LDVH_WORKSPACE_ROOT: pluginRoot });
		assert.equal(passed.code, 0, passed.stderr);
	});
});

test("prepare-commit-msg Shell 快速路径：无 AI 会话零子进程直接放行，merge/squash 跳过，支持 1-3 参", async () => {
	await withTemp("ldvh-hm-prepare-fast.", async (base) => {
		const root = await initRepo(base);
		const emptyDataDir = join(base, "empty-ldvh-data");
		const hook = join(base, "prepare-commit-msg");
		// 即使给一个绝对不存在的解释器，无活跃 AI 会话也应在 Shell 快速路径直接 exit 0
		const rendered = renderHook({
			hookName: "prepare-commit-msg",
			runnerPath,
			workspaceRoot: pluginRoot,
			interpreterCandidates: ["ldvh-no-node-needed"],
		});
		await writeFile(hook, rendered, { mode: 0o755 });
		const msgFile = join(base, "PREPARE_MSG");
		await writeFile(msgFile, "human manual commit\n", "utf8");
		const cleanEnv = {
			...gateEnv(),
			LDVH_DATA_DIR: emptyDataDir,
			HOME: emptyDataDir,
			USERPROFILE: emptyDataDir,
		};
		const shExe = await resolveShCommand();
		const execAsync = promisify(execFile);
		const run = async (args) => execAsync(
			process.platform === "win32" ? shExe : hook,
			process.platform === "win32" ? [hook, ...args] : args,
			{ cwd: root, env: cleanEnv, encoding: "utf8" },
		);
		await run([msgFile]);
		await run([msgFile, "commit", "HEAD"]);
		await run([msgFile, "merge", "HEAD"]);
		assert.equal(await readFile(msgFile, "utf8"), "human manual commit\n", "无 AI 会话时不得改写人类提交消息");
	});
});

test("installHook 的 preflight 在 LDVH_HOST=codex / antigravity 及非空 DSH_SESSION_JSONL 环境下仍通过", async () => {
	const envKeys = ["LDVH_HOST", "DSH_SESSION_JSONL"];
	const snapshot = new Map(envKeys.map((k) => [k, Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : undefined]));
	try {
		for (const envPatch of [
			{ LDVH_HOST: "codex", DSH_SESSION_JSONL: "" },
			{ LDVH_HOST: "antigravity", DSH_SESSION_JSONL: "" },
			{ LDVH_HOST: "dsh", DSH_SESSION_JSONL: join(process.cwd(), "nonexistent-session.jsonl") },
		]) {
			Object.assign(process.env, envPatch);
			await withTemp("ldvh-hm-hostenv.", async (base) => {
				const root = await initRepo(base);
				const res = await installHook({ projectRoot: root, runnerPath, workspaceRoot: pluginRoot });
				assert.equal(res.ok, true, `${JSON.stringify(envPatch)} failed: ${res.error?.message}`);
				assert.equal(res.value.state, "managed");
			});
		}
	} finally {
		for (const [k, v] of snapshot) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
	}
});
