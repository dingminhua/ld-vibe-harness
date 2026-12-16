import assert from "node:assert/strict";
import test from "node:test";
import { cp, mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gateEnv, gitOk, initRepo, pluginRoot, runNode, runnerPath, signatureEnv, VALID_COMMIT_MESSAGE, withTemp } from "./helpers.mjs";

const NORM_UID = "11111111-1111-4111-8111-111111111111";
const GOVERNED_FIXTURE = `ldvh-base/norms/norm-${NORM_UID}.md`;
async function initGovernedRepo(base) {
	const root = await initRepo(base, { stage: false });
	await mkdir(join(root, "ldvh-base", "norms"), { recursive: true });
	await writeFile(
		join(root, GOVERNED_FIXTURE),
		`---\nobject_uid: ${NORM_UID}\nfact_type_key: norm\ntitle: 测试规范\nstatus: active\ndirection_key: ggr-test-norm\n---\n\n# 测试规范\n`,
		"utf8",
	);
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

test("极简 commit-msg：不强制常规标题或关键变更，但校验 ldvh-base/ 载体完整性与 direction_key", async () => {
	await withTemp("ldvh-ggr.", async (base) => {
		const root = await initRepo(base, { stage: false });
		await mkdir(join(root, "ldvh-base", "norms"), { recursive: true });
		await writeFile(join(root, "ldvh-base", "norms", `norm-${NORM_UID}.md`), "# 缺少 frontmatter\n");
		await gitOk(root, ["add", `ldvh-base/norms/norm-${NORM_UID}.md`]);
		const messageFile = join(root, "msg.txt");
		await writeFile(messageFile, "随便写一段人类提交说明\n");

		const result = await runGate(runnerArgs({ workspaceRoot: base, worktree: root, messageFile }));
		assert.equal(result.code, 1);
		assert.match(result.stderr, /LDVH Git Gate \(commit-msg\) failed/);
		assert.match(result.stderr, /facts\/norm_carrier_unparseable/);
		assert.match(result.stderr, /facts\/carrier_uid_unverifiable/);
	});
});

test("存在活跃 AI 会话时，commit-msg 校验 LDVH-Provider / LDVH-Model 一致性", async () => {
	await withTemp("ldvh-ggr.", async (base) => {
		const root = await initGovernedRepo(base);
		const messageFile = join(root, "msg.txt");

		await writeFile(messageFile, "feat: 缺失模型 trailer\n\nLDVH-Provider: deepseek-harness\n");
		let result = await runGate(runnerArgs({ workspaceRoot: base, worktree: root, messageFile }));
		assert.equal(result.code, 1);
		assert.match(result.stderr, /validation\/signature_model_mismatch/);

		await writeFile(messageFile, "feat: 重复或不匹配\n\nLDVH-Provider: wrong\nLDVH-Model: wrong\n");
		result = await runGate(runnerArgs({ workspaceRoot: base, worktree: root, messageFile }));
		assert.equal(result.code, 1);
		assert.match(result.stderr, /validation\/signature_provider_mismatch/);
		assert.match(result.stderr, /validation\/signature_model_mismatch/);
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

test("passes a legal message against a non-empty Index without key-changes boilerplate", async () => {
	await withTemp("ldvh-ggr.", async (base) => {
		const root = await initGovernedRepo(base);
		const messageFile = join(root, "msg.txt");
		await writeFile(messageFile, "任意说明文字\n\nLDVH-Provider: deepseek-harness\nLDVH-Model: test\n");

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

test("rejects legacy Product-Name/Model-Name trailers when AI session is active", async () => {
	await withTemp("ldvh-ggr.", async (base) => {
		const root = await initGovernedRepo(base);
		const messageFile = join(root, "msg.txt");

		const legacy = "chore: 遗留格式\n\nLDVH-Product-Name: x\nLDVH-Model-Name: y\n";
		await writeFile(messageFile, legacy);
		const rejected = await runGate(runnerArgs({ workspaceRoot: base, worktree: root, messageFile }));
		assert.equal(rejected.code, 1);
		assert.match(rejected.stderr, /validation\/signature_provider_mismatch/);

		const forged = "chore: 伪造格式\n\nLDVH-Provider: x\nLDVH-Model: y\n";
		await writeFile(messageFile, forged);
		const rejectedForged = await runGate(runnerArgs({ workspaceRoot: base, worktree: root, messageFile }));
		assert.equal(rejectedForged.code, 1, rejectedForged.stderr);
		assert.match(rejectedForged.stderr, /validation\/signature_provider_mismatch/);
		assert.match(rejectedForged.stderr, /validation\/signature_model_mismatch/);

		const current = "chore: 正确签名\n\nLDVH-Provider: deepseek-harness\nLDVH-Model: test\n";
		await writeFile(messageFile, current);
		const accepted = await runGate(runnerArgs({ workspaceRoot: base, worktree: root, messageFile }));
		assert.equal(accepted.code, 0, accepted.stderr);
		assert.match(accepted.stderr, /LDVH Git Gate \(commit-msg\) passed/);
	});
});
test("passes an ordinary commit with Chinese summary without conventional header or key-changes", async () => {
	await withTemp("ldvh-ggr.", async (base) => {
		const root = await initRepo(base, { stage: false });
		await mkdir(join(root, "plugin", "lib"), { recursive: true });
		await writeFile(join(root, "plugin", "lib", "ordinary.js"), "export const x = 1;\n");
		await gitOk(root, ["add", "plugin/lib/ordinary.js"]);
		const messageFile = join(root, "msg.txt");
		await writeFile(messageFile, "普通中文代码修改说明\n");
		const result = await runGate(runnerArgs({ workspaceRoot: base, worktree: root, messageFile }));
		assert.equal(result.code, 0, result.stderr);
		assert.match(result.stderr, /ordinary commit/);
		assert.doesNotMatch(result.stderr, /validation\//);
	});
});

test("blocks an ordinary English-only commit message and allows Merge commit", async () => {
	await withTemp("ldvh-ggr.", async (base) => {
		const root = await initRepo(base, { stage: false });
		await mkdir(join(root, "plugin", "lib"), { recursive: true });
		await writeFile(join(root, "plugin", "lib", "ordinary.js"), "export const x = 1;\n");
		await gitOk(root, ["add", "plugin/lib/ordinary.js"]);
		const messageFile = join(root, "msg.txt");
		await writeFile(messageFile, "fix typo in util\n");
		const blocked = await runGate(runnerArgs({ workspaceRoot: base, worktree: root, messageFile }));
		assert.equal(blocked.code, 1, blocked.stderr);
		assert.match(blocked.stderr, /validation\/header_not_chinese/);

		await writeFile(messageFile, "Merge branch 'feat' into main\n");
		const merged = await runGate(runnerArgs({ workspaceRoot: base, worktree: root, messageFile }));
		assert.equal(merged.code, 0, merged.stderr);
		assert.match(merged.stderr, /ordinary commit/);
	});
});

test("a staged ldvh-base carrier triggers the controlled-commit integrity checks", async () => {
	await withTemp("ldvh-ggr.", async (base) => {
		const root = await initRepo(base, { stage: false });
		await mkdir(join(root, "ldvh-base", "intents"), { recursive: true });
		await writeFile(join(root, "ldvh-base", "intents", "intent-11111111-1111-4111-8111-111111111111.md"), "no frontmatter\n");
		await gitOk(root, ["add", "ldvh-base/intents/intent-11111111-1111-4111-8111-111111111111.md"]);
		const messageFile = join(root, "msg.txt");
		await writeFile(messageFile, "人类测试提交\n");
		const result = await runNode(runnerArgs({ workspaceRoot: base, worktree: root, messageFile }), { env: gateEnv() });
		assert.equal(result.code, 1, result.stderr);
		assert.match(result.stderr, /facts\/carrier_uid_unverifiable/);
	});
});

test("a staged repository-root README.md with Chinese summary is passed by the Gate (declared divergence)", async () => {
	await withTemp("ldvh-ggr.", async (base) => {
		const root = await initRepo(base);
		const messageFile = join(root, "msg.txt");
		await writeFile(messageFile, "更新项目说明文档\n");
		const result = await runGate(runnerArgs({ workspaceRoot: base, worktree: root, messageFile }));
		assert.equal(result.code, 0, result.stderr);
		assert.match(result.stderr, /ordinary commit/);
	});
});


test("human commit without active AI session passes valid ldvh-base/ changes directly", async () => {
	await withTemp("ldvh-ggr.", async (base) => {
		const root = await initGovernedRepo(base);
		const messageFile = join(root, "msg.txt");
		await writeFile(messageFile, "人类手工修订规范\n");
		const result = await runNode(runnerArgs({ workspaceRoot: base, worktree: root, messageFile }), { env: gateEnv() });
		assert.equal(result.code, 0, result.stderr);
		assert.match(result.stderr, /LDVH Git Gate \(commit-msg\) passed/);
	});
});

test("git-prepare-commit-msg: 幂等注入署名并在 commit-msg 通过后原子删除仓储分片", async () => {
	const { readFile: rf, access } = await import("node:fs/promises");
	const { gitSessionShardPath, resolveGitCommonDirSafe } = await import("../lib/session-signature.js");
	await withTemp("ldvh-ggr-prepare.", async (base) => {
		const root = await initRepo(base);
		await writeFile(join(root, "doc with space.md"), "测试\n", "utf8");
		await gitOk(root, ["add", "doc with space.md"]);
		const dataDir = join(base, "data");
		const commonDir = await resolveGitCommonDirSafe(root);
		const shard = gitSessionShardPath({ gitCommonDir: commonDir, dataRoot: dataDir });
		const { createHash } = await import("node:crypto");
		const repoHash = createHash("sha256").update((process.platform === "win32" ? commonDir.toLowerCase() : commonDir).replace(/[\\/]+$/, ""), "utf8").digest("hex").slice(0, 16);
		await mkdir(join(dataDir, "ldvh", "git-sessions"), { recursive: true });
		await writeFile(shard, JSON.stringify({
			provider: "antigravity",
			modelName: "gemini-4-hydrogen",
			repoHash,
			at: Date.now(),
		}), "utf8");

		const messageFile = join(root, "COMMIT_EDITMSG");
		await writeFile(messageFile, "feat: 自动注入署名测试\n", "utf8");
		const env = { ...gateEnv(), LDVH_DATA_DIR: dataDir };
		const res = await runNode([
			runnerPath, "git-prepare-commit-msg",
			"--workspace-root", base,
			"--worktree", root,
			"--message-file", messageFile,
			"--commit-source", "message",
		], { env });
		assert.equal(res.code, 0, res.stderr);
		const updated = await rf(messageFile, "utf8");
		assert.match(updated, /LDVH-Provider: antigravity/);
		assert.match(updated, /LDVH-Model: gemini-4-hydrogen/);
		await access(shard);

		const commitMsgRes = await runNode(runnerArgs({ workspaceRoot: base, worktree: root, messageFile }), { env });
		assert.equal(commitMsgRes.code, 0, commitMsgRes.stderr);
		await assert.rejects(access(shard), "分片文件在 commit-msg 通过后必须被原子删除");
	});
});

test("commit-msg 正确处理包含空格的暂存文件路径", async () => {
	await withTemp("ldvh-ggr-space.", async (base) => {
		const root = await initGovernedRepo(base);
		await mkdir(join(root, "src docs"), { recursive: true });
		await writeFile(join(root, "src docs", "my spec note.md"), "# 笔记\n", "utf8");
		await gitOk(root, ["add", "src docs/my spec note.md"]);
		const messageFile = join(root, "msg.txt");
		await writeFile(messageFile, "docs: 更新含空格路径文档\n", "utf8");
		const result = await runNode(runnerArgs({ workspaceRoot: base, worktree: root, messageFile }), { env: gateEnv() });
		assert.equal(result.code, 0, result.stderr);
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
		await writeFile(badMsg, "bad sig\n\nLDVH-Provider: wrong\nLDVH-Model: wrong\n");
		const goodMsg = join(root, "good-msg.txt");
		await writeFile(goodMsg, [
			"feat: 合法提交",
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
		assert.ok(events.some((e) => e.tool === "git-gate:commit-msg" && e.status === "rejected" && e.codes.includes("validation/signature_provider_mismatch")));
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

