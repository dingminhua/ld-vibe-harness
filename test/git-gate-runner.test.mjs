import assert from "node:assert/strict";
import test from "node:test";
import { cp, mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gateEnv, gitOk, initRepo, pluginRoot, runNode, runnerPath, signatureEnv, VALID_COMMIT_MESSAGE, withTemp } from "./helpers.mjs";

const GOVERNED_FIXTURE = "specs/99-fixture.md";
async function initGovernedRepo(base) {
	const root = await initRepo(base, { stage: false });
	await mkdir(join(root, "specs"), { recursive: true });
	await writeFile(join(root, GOVERNED_FIXTURE), "# fixture\n");
	await gitOk(root, ["add", GOVERNED_FIXTURE]);
	return root;
}

function runGate(args) {
	return runNode(args, { env: gateEnv(signatureEnv()) });
}

function runnerArgs({ workspaceRoot, worktree, messageFile }) {
	return [
		runnerPath,
		"git-commit-msg",
		"--workspace-root", workspaceRoot,
		"--worktree", worktree,
		"--message-file", messageFile,
	];
}

function preCommitArgs({ workspaceRoot, worktree }) {
	return [
		runnerPath,
		"git-pre-commit",
		"--workspace-root", workspaceRoot,
		"--worktree", worktree,
	];
}

function preCommitEnv(lintRoot) {
	return { ...process.env, LDVH_WORKSPACE_ROOT: lintRoot };
}

test("rejects an unsupported runner command", async () => {
	const result = await runNode([runnerPath, "git-precommit"]);
	assert.equal(result.code, 1);
	assert.match(result.stderr, /unsupported runner command/);
});

test("requires absolute workspace-root, worktree, and message-file", async () => {
	await withTemp("ldvh-ggr.", async (base) => {
		const result = await runNode([
			runnerPath, "git-commit-msg",
			"--workspace-root", "relative/workspace",
			"--worktree", join(base, "repo"),
			"--message-file", join(base, "msg.txt"),
		]);
		assert.equal(result.code, 1);
		assert.match(result.stderr, /must be absolute paths/);

		const missing = await runNode([runnerPath, "git-commit-msg", "--workspace-root", base]);
		assert.equal(missing.code, 1);
		assert.match(missing.stderr, /must be absolute paths/);
	});
});

test("accepts a workspace-root inside or equal to the governed Git root", async () => {
	await withTemp("ldvh-ggr.", async (base) => {
		const root = await initRepo(base);
		const messageFile = join(root, "msg.txt");
		await writeFile(messageFile, VALID_COMMIT_MESSAGE);

		let result = await runGate(runnerArgs({ workspaceRoot: root, worktree: root, messageFile }));
		assert.equal(result.code, 0, result.stderr);
		assert.match(result.stderr, /LDVH Git Gate \(commit-msg\) passed/);

		await mkdir(join(root, "inner"));
		result = await runGate(runnerArgs({ workspaceRoot: join(root, "inner"), worktree: root, messageFile }));
		assert.equal(result.code, 0, result.stderr);
		assert.match(result.stderr, /LDVH Git Gate \(commit-msg\) passed/);
	});
});

test("blocks an illegal message and reports every failing rule", async () => {
	await withTemp("ldvh-ggr.", async (base) => {
		const root = await initGovernedRepo(base);
		const messageFile = join(root, "msg.txt");
		await writeFile(messageFile, "not a conventional header\n");

		const result = await runGate(runnerArgs({ workspaceRoot: base, worktree: root, messageFile }));
		assert.equal(result.code, 1);
		assert.match(result.stderr, /LDVH Git Gate \(commit-msg\) failed/);
		assert.match(result.stderr, /validation\/header_invalid/);
		assert.match(result.stderr, /validation\/key_changes_required/);
		assert.match(result.stderr, /validation\/signature_trailer_missing/);
	});
});

test("blocks a message that misses or duplicates a signature trailer", async () => {
	await withTemp("ldvh-ggr.", async (base) => {
		const root = await initGovernedRepo(base);
		const messageFile = join(root, "msg.txt");

		const missing = [
			"chore(x): 合规标题",
			"",
			"关键变更:",
			"- specs/99-fixture.md item",
			"",
			"LDVH-Provider: deepseek-harness",
		].join("\n");
		await writeFile(messageFile, missing);
		let result = await runGate(runnerArgs({ workspaceRoot: base, worktree: root, messageFile }));
		assert.equal(result.code, 1);
		assert.match(result.stderr, /validation\/signature_trailer_missing/);
		assert.doesNotMatch(result.stderr, /header_invalid/);

		const duplicated = [
			"chore(x): 合规标题",
			"",
			"关键变更:",
			"- specs/99-fixture.md item",
			"",
			"LDVH-Provider: a",
			"LDVH-Provider: b",
			"LDVH-Model: c",
		].join("\n");
		await writeFile(messageFile, duplicated);
		result = await runGate(runnerArgs({ workspaceRoot: base, worktree: root, messageFile }));
		assert.equal(result.code, 1);
		assert.match(result.stderr, /validation\/signature_trailer_missing/);
	});
});

test("blocks a valid message when the candidate Index is empty", async () => {
	await withTemp("ldvh-ggr.", async (base) => {
		const root = await initRepo(base, { stage: false });
		const messageFile = join(root, "msg.txt");
		await writeFile(messageFile, VALID_COMMIT_MESSAGE);

		const result = await runGate(runnerArgs({ workspaceRoot: base, worktree: root, messageFile }));
		assert.equal(result.code, 1);
		assert.match(result.stderr, /git\/index_empty/);
		assert.doesNotMatch(result.stderr, /header_invalid|key_changes_required/);
	});
});

test("passes a legal message against a non-empty Index", async () => {
	await withTemp("ldvh-ggr.", async (base) => {
		const root = await initGovernedRepo(base);
		const messageFile = join(root, "msg.txt");
		await writeFile(messageFile, VALID_COMMIT_MESSAGE.replace("seed README.md test carrier", `seed ${GOVERNED_FIXTURE} test carrier`));

		const result = await runGate(runnerArgs({ workspaceRoot: base, worktree: root, messageFile }));
		assert.equal(result.code, 0, result.stderr);
		assert.match(result.stderr, /LDVH Git Gate \(commit-msg\) passed/);
		assert.match(result.stderr, /source_fingerprint=/);
		assert.match(result.stderr, /snapshot_identity=/);
	});
});

test("fails cleanly when the message file cannot be read", async () => {
	await withTemp("ldvh-ggr.", async (base) => {
		const root = await initRepo(base);
		const result = await runGate(runnerArgs({ workspaceRoot: base, worktree: root, messageFile: join(root, "missing-msg.txt") }));
		assert.equal(result.code, 1);
		assert.match(result.stderr, /LDVH Git Gate \(commit-msg\) unavailable/);
	});
});

test("rejects legacy Product-Name/Model-Name trailers and accepts only LDVH-Provider/LDVH-Model", async () => {
	await withTemp("ldvh-ggr.", async (base) => {
		const root = await initGovernedRepo(base);
		const messageFile = join(root, "msg.txt");

		const legacy = [
			"chore(x): 合规标题",
			"",
			"关键变更:",
			"- specs/99-fixture.md item",
			"",
			"LDVH-Product-Name: x",
			"LDVH-Model-Name: y",
		].join("\n");
		await writeFile(messageFile, legacy);
		const rejected = await runGate(runnerArgs({ workspaceRoot: base, worktree: root, messageFile }));
		assert.equal(rejected.code, 1);
		assert.match(rejected.stderr, /validation\/signature_trailer_missing/);
		assert.doesNotMatch(rejected.stderr, /header_invalid|key_changes_required/);

		const forged = [
			"chore(x): 合规标题",
			"",
			"关键变更:",
			"- specs/99-fixture.md item",
			"",
			"LDVH-Provider: x",
			"LDVH-Model: y",
		].join("\n");
		await writeFile(messageFile, forged);
		const rejectedForged = await runGate(runnerArgs({ workspaceRoot: base, worktree: root, messageFile }));
		assert.equal(rejectedForged.code, 1, rejectedForged.stderr);
		assert.match(rejectedForged.stderr, /validation\/signature_provider_mismatch/);
		assert.match(rejectedForged.stderr, /validation\/signature_model_mismatch/);

		const current = [
			"chore(x): 合规标题",
			"",
			"关键变更:",
			"- specs/99-fixture.md item",
			"",
			"LDVH-Provider: deepseek-harness",
			"LDVH-Model: test",
		].join("\n");
		await writeFile(messageFile, current);
		const accepted = await runGate(runnerArgs({ workspaceRoot: base, worktree: root, messageFile }));
		assert.equal(accepted.code, 0, accepted.stderr);
		assert.match(accepted.stderr, /LDVH Git Gate \(commit-msg\) passed/);
	});
});
test("passes an ordinary commit without running the controlled-commit checks", async () => {
	await withTemp("ldvh-ggr.", async (base) => {
		const root = await initRepo(base, { stage: false });
		await mkdir(join(root, "plugin", "lib"), { recursive: true });
		await writeFile(join(root, "plugin", "lib", "ordinary.js"), "export const x = 1;\n");
		await gitOk(root, ["add", "plugin/lib/ordinary.js"]);
		const messageFile = join(root, "msg.txt");
		await writeFile(messageFile, "not a conventional header\n");
		const result = await runGate(runnerArgs({ workspaceRoot: base, worktree: root, messageFile }));
		assert.equal(result.code, 0, result.stderr);
		assert.match(result.stderr, /ordinary commit/);
		assert.doesNotMatch(result.stderr, /validation\//);
	});
});

test("a staged ldvh-base carrier triggers the controlled-commit checks", async () => {
	await withTemp("ldvh-ggr.", async (base) => {
		const root = await initRepo(base, { stage: false });
		await mkdir(join(root, "ldvh-base"), { recursive: true });
		await writeFile(join(root, "ldvh-base", "notes.md"), "notes\n");
		await gitOk(root, ["add", "ldvh-base/notes.md"]);
		const messageFile = join(root, "msg.txt");
		await writeFile(messageFile, "not a conventional header\n");
		const result = await runGate(runnerArgs({ workspaceRoot: base, worktree: root, messageFile }));
		assert.equal(result.code, 1, result.stderr);
		assert.match(result.stderr, /validation\/header_invalid/);
	});
});

test("a staged repository-root README.md is passed by the Gate (declared divergence, 09 §5.5)", async () => {
	await withTemp("ldvh-ggr.", async (base) => {
		const root = await initRepo(base);
		const messageFile = join(root, "msg.txt");
		await writeFile(messageFile, "not a conventional header\n");
		const result = await runGate(runnerArgs({ workspaceRoot: base, worktree: root, messageFile }));
		assert.equal(result.code, 0, result.stderr);
		assert.match(result.stderr, /ordinary commit/);
	});
});


test("blocks a governed commit when the authoritative route is unavailable", async () => {
	await withTemp("ldvh-ggr.", async (base) => {
		const root = await initGovernedRepo(base);
		const messageFile = join(root, "msg.txt");
		await writeFile(messageFile, VALID_COMMIT_MESSAGE.replace("seed README.md test carrier", `seed ${GOVERNED_FIXTURE} test carrier`));
		const result = await runNode(runnerArgs({ workspaceRoot: base, worktree: root, messageFile }), { env: gateEnv() });
		assert.equal(result.code, 1, result.stderr);
		assert.match(result.stderr, /validation\/signature_source_unverifiable/);
	});
});


test("暂存大二进制文件时去除 --binary 不触发 ENOBUFS", async () => {
	await withTemp("ldvh-ggr-bin.", async (base) => {
		const root = await initGovernedRepo(base);
		await mkdir(join(root, "assets"), { recursive: true });
		await writeFile(join(root, "assets", "blob.bin"), Buffer.alloc(2 * 1024 * 1024, 0xab));
		await gitOk(root, ["add", "assets/blob.bin"]);
		const messageFile = join(root, "msg.txt");
		await writeFile(
			messageFile,
			[
				"feat(core): 暂存大二进制文件测试",
				"",
				"关键变更:",
				"- specs/99-fixture.md: 新增测试载体",
				"- assets/blob.bin: 新增二进制资源",
				"",
				"LDVH-Provider: deepseek-harness",
				"LDVH-Model: test",
				"",
			].join("\n")
		);
		const result = await runGate(runnerArgs({ workspaceRoot: base, worktree: root, messageFile }));
		assert.equal(result.code, 0, result.stderr);
		assert.match(result.stderr, /LDVH Git Gate \(commit-msg\) passed/);
	});
});

test("pre-commit 在无 JS/TS 文件变更时不要求工作区存在 eslint", async () => {
	await withTemp("ldvh-ggr-nolint.", async (base) => {
		const root = await initGovernedRepo(base);
		const emptyWorkspace = join(base, "empty-workspace");
		await mkdir(emptyWorkspace, { recursive: true });
		const result = await runNode(
			preCommitArgs({ workspaceRoot: base, worktree: root }),
			{ env: preCommitEnv(emptyWorkspace) }
		);
		assert.equal(result.code, 0, result.stderr);
		assert.match(result.stderr, /LDVH Git Gate \(pre-commit\) passed/);
	});
});


async function repoWithLintWorkspace(base, { body = "export const ok = 1;\n", stage = true } = {}) {
	const root = await initRepo(base, { name: "lintrepo" });
	const lintRoot = join(root, "plugin");
	await mkdir(join(lintRoot, "lib"), { recursive: true });
	await mkdir(join(lintRoot, "node_modules"), { recursive: true });
	await writeFile(
		join(lintRoot, "eslint.config.js"),
		'export default [{ files: ["**/*.js"], rules: { "no-unused-vars": "error" } }];\n'
	);
	try {
		await symlink(
			join(pluginRoot, "node_modules", "eslint"),
			join(lintRoot, "node_modules", "eslint"),
			process.platform === "win32" ? "junction" : "dir"
		);
	} catch {
		return { root, lintRoot: pluginRoot };
	}
	await writeFile(join(lintRoot, "lib", "sample.js"), body);
	if (stage) await gitOk(root, ["add", "plugin/lib/sample.js"]);
	return { root, lintRoot };
}

test("pre-commit 拒绝本次提交里 lint 有错的文件（06 §5 / lint 面）", async () => {
	await withTemp("ldvh-ggr-lint-dirty.", async (base) => {
		const { root, lintRoot } = await repoWithLintWorkspace(base, {
			body: "const unusedVariable = 1;\nexport const ok = 2;\n",
		});

		const result = await runNode(
			preCommitArgs({ workspaceRoot: base, worktree: root }),
			{ env: preCommitEnv(lintRoot) }
		);
		assert.equal(result.code, 1, result.stderr);
		assert.match(result.stderr, /validation\/lint_failed/);
		assert.match(result.stderr, /no-unused-vars/);
	});
});

test("pre-commit 放行 lint 干净的提交（06 §5 / lint 面 / 正控制）", async () => {
	await withTemp("ldvh-ggr-lint-clean.", async (base) => {
		const { root, lintRoot } = await repoWithLintWorkspace(base);

		const result = await runNode(
			preCommitArgs({ workspaceRoot: base, worktree: root }),
			{ env: preCommitEnv(lintRoot) }
		);
		assert.equal(result.code, 0, result.stderr);
		assert.match(result.stderr, /LDVH Git Gate \(pre-commit\) passed/);
	});
});

test("本次提交不含 lint 面内文件时跳过，且不退化为全仓扫描（lint 面 / 空清单）", async () => {
	await withTemp("ldvh-ggr-lint-empty.", async (base) => {
		const { root, lintRoot } = await repoWithLintWorkspace(base, { stage: false });
		await writeFile(join(root, "notes.md"), "# 只是文档\n");
		await gitOk(root, ["add", "notes.md"]);
		await writeFile(join(lintRoot, "lib", "preExistingDirty.js"), "const alsoUnused = 1;\n");

		const result = await runNode(
			preCommitArgs({ workspaceRoot: base, worktree: root }),
			{ env: preCommitEnv(lintRoot) }
		);
		assert.equal(result.code, 0, result.stderr);
		assert.match(result.stderr, /LDVH Git Gate \(pre-commit\) passed/);
		assert.doesNotMatch(result.stderr, /validation\/lint_failed/);
	});
});

test("他人未提交的 lint 错误不再阻塞本次提交（lint 面 / 阻塞归属）", async () => {
	await withTemp("ldvh-ggr-lint-others.", async (base) => {
		const { root, lintRoot } = await repoWithLintWorkspace(base);
		await writeFile(join(lintRoot, "lib", "someoneElse.js"), "const theirUnused = 1;\n");

		const result = await runNode(
			preCommitArgs({ workspaceRoot: base, worktree: root }),
			{ env: preCommitEnv(lintRoot) }
		);
		assert.equal(result.code, 0, result.stderr);
		assert.match(result.stderr, /LDVH Git Gate \(pre-commit\) passed/);
	});
});

test("删除一个 lint 面内文件不得被读成 lint 工具故障（lint 面 / 已删除路径）", async () => {
	await withTemp("ldvh-ggr-lint-deleted.", async (base) => {
		const { root, lintRoot } = await repoWithLintWorkspace(base);
		await gitOk(root, ["commit", "-q", "-m", "seed"]);
		await gitOk(root, ["rm", "-q", "plugin/lib/sample.js"]);

		const result = await runNode(
			preCommitArgs({ workspaceRoot: base, worktree: root }),
			{ env: preCommitEnv(lintRoot) }
		);
		assert.equal(result.code, 0, result.stderr);
		assert.doesNotMatch(result.stderr, /No files matching the pattern/);
	});
});

test("Git Gate 写入 git-gate 事件账（含拦截与放行），预检索引不落账", async () => {
	const { createDataPathResolver } = await import("../lib/data-paths.js");
	const { readGateEvents } = await import("../lib/gate-events.js");
	await withTemp("ldvh-ggr-events.", async (base) => {
		const dataDir = join(base, "data");
		const root = await initGovernedRepo(base);
		const badMsg = join(root, "bad-msg.txt");
		await writeFile(badMsg, "bad header\n");
		const goodMsg = join(root, "good-msg.txt");
		await writeFile(goodMsg, [
			"feat: 合法提交",
			"",
			"关键变更:",
			`- ${GOVERNED_FIXTURE}: 测试载体`,
			"",
			"LDVH-Provider: deepseek-harness",
			"LDVH-Model: test",
		].join("\n"));

		const env = gateEnv({ ...signatureEnv(), LDVH_DATA_DIR: dataDir });

		// 1. commit-msg 拦截
		const badCommit = await runNode(runnerArgs({ workspaceRoot: base, worktree: root, messageFile: badMsg }), { env });
		assert.equal(badCommit.code, 1);

		// 2. commit-msg 放行
		const okCommit = await runNode(runnerArgs({ workspaceRoot: base, worktree: root, messageFile: goodMsg }), { env });
		assert.equal(okCommit.code, 0, okCommit.stderr);

		// 3. pre-commit 放行
		const okPre = await runNode(preCommitArgs({ workspaceRoot: base, worktree: root }), { env });
		assert.equal(okPre.code, 0, okPre.stderr);

		// 4. preflight 不落账
		const preflightRes = await runNode(
			runnerArgs({ workspaceRoot: base, worktree: root, messageFile: badMsg }),
			{ env: { ...env, LDVH_PREFLIGHT_INDEX: join(root, ".git", "index") } },
		);
		assert.equal(preflightRes.code, 1);

		const events = await readGateEvents(createDataPathResolver(dataDir));
		assert.equal(events.length, 3, `应仅记录 3 条非 preflight 事件，实际 ${events.length}`);
		assert.ok(events.every((e) => e.source === "git-gate"));
		assert.ok(events.some((e) => e.tool === "git-gate:commit-msg" && e.status === "rejected" && e.codes.includes("validation/header_invalid")));
		assert.ok(events.some((e) => e.tool === "git-gate:commit-msg" && e.status === "completed"));
		assert.ok(events.some((e) => e.tool === "git-gate:pre-commit" && e.status === "completed"));
	});
});

test("pre-commit 在外部共享 workspace-root 下对含 eslint.config.js 的仓库正常执行 ESLint", async () => {
	await withTemp("ldvh-ggr-extlint.", async (base) => {
		const root = await initRepo(base, { name: "app" });
		const externalWorkspace = join(base, "shared-runtime");
		await mkdir(externalWorkspace, { recursive: true });
		await mkdir(join(root, "node_modules"), { recursive: true });
		await writeFile(
			join(root, "eslint.config.js"),
			"export default [{ rules: { 'no-unused-vars': 'error' } }];\n",
		);
		try {
			await symlink(
				join(pluginRoot, "node_modules", "eslint"),
				join(root, "node_modules", "eslint"),
				process.platform === "win32" ? "junction" : "dir",
			);
		} catch {
			return;
		}
		await writeFile(join(root, "dirty.js"), "const unusedInRepo = 1;\n");
		await gitOk(root, ["add", "dirty.js"]);

		const envWithoutOverride = { ...process.env };
		delete envWithoutOverride.LDVH_WORKSPACE_ROOT;
		const blocked = await runNode(
			preCommitArgs({ workspaceRoot: externalWorkspace, worktree: root }),
			{ env: envWithoutOverride },
		);
		assert.notEqual(blocked.code, 0);
		assert.match(blocked.stderr, /validation\/lint_failed/);

		await writeFile(join(root, "dirty.js"), "export const cleanValue = 1;\n");
		await gitOk(root, ["add", "dirty.js"]);
		const passed = await runNode(
			preCommitArgs({ workspaceRoot: externalWorkspace, worktree: root }),
			{ env: envWithoutOverride },
		);
		assert.equal(passed.code, 0, passed.stderr);
	});
});

test("pre-commit 在外部共享 workspace-root 且仓库无 eslint.config 时安全跳过", async () => {
	await withTemp("ldvh-ggr-noeslint.", async (base) => {
		const root = await initRepo(base, { name: "pyproj" });
		const externalWorkspace = join(base, "shared-runtime");
		await mkdir(externalWorkspace, { recursive: true });
		await writeFile(join(root, "helper.js"), "export const x = 1;\n");
		await gitOk(root, ["add", "helper.js"]);

		const envWithoutOverride = { ...process.env };
		delete envWithoutOverride.LDVH_WORKSPACE_ROOT;
		const passed = await runNode(
			preCommitArgs({ workspaceRoot: externalWorkspace, worktree: root }),
			{ env: envWithoutOverride },
		);
		assert.equal(passed.code, 0, passed.stderr);
		assert.match(passed.stderr, /LDVH Git Gate \(pre-commit\) passed/);
	});
});

test("直接执行 git-gate-runner.js 在包含 # 与空格的路径中不静默放行", async () => {
	await withTemp("ldvh-ggr-special.", async (base) => {
		const specialDir = join(base, "dir #1 with spaces");
		await mkdir(join(specialDir, "lib"), { recursive: true });
		await writeFile(join(specialDir, "package.json"), JSON.stringify({ name: "tmp-gate", private: true, type: "module" }));
		await cp(join(pluginRoot, "lib"), join(specialDir, "lib"), { recursive: true });
		const copiedRunner = join(specialDir, "lib", "git-gate-runner.js");
		const result = await runNode([copiedRunner, "git-unknown-command"]);
		assert.equal(result.code, 1, "含 # 与空格的路径直接执行必须报错而非静默退出码 0");
	});
});

