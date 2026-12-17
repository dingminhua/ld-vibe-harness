import assert from "node:assert/strict";
import test from "node:test";
import {
	SIGNATURES,
	SOURCE_FINGERPRINT,
	checkSignatureAgainstRoute,
	checkCommitMessageChinese,
	ROUTE_SOURCE_RULE,
	snapshotIdentity,
	GATE_RULES,
	newFinding,
	checkNormDirectionUniqueness,
	checkFactCarrierIdentity,
	factCarrierType,
	isNormCarrierPath,
	isGovernedCommitPath,
	touchesGovernedContent,
	extractDiffPaths,
} from "../lib/commit-validation.js";

const UID_A = "11111111-1111-4111-8111-111111111111";
const UID_B = "22222222-2222-4222-8222-222222222222";

function carrierText(uid) {
	return [
		"---",
		`object_uid: ${uid}`,
		"fact_type_key: norm",
		"title: 测试载体",
		"status: active",
		"direction_key: test-direction",
		"---",
		"",
		"# 测试载体",
		"",
	].join("\n");
}

test("GATE_RULES 与核心常量导出齐全", () => {
	assert.deepEqual(SIGNATURES, ["LDVH-Provider", "LDVH-Model"]);
	assert.ok(typeof SOURCE_FINGERPRINT === "string" && SOURCE_FINGERPRINT.length === 64);
	assert.throws(() => newFinding("unknown/rule", "x"), /unregistered gate rule/);
	for (const key of [
		"git/index_empty",
		"facts/norm_direction_collision",
		"facts/norm_carrier_unparseable",
		"facts/carrier_uid_filename_mismatch",
		"facts/carrier_uid_duplicate",
		"facts/carrier_uid_unverifiable",
		"validation/commit_message_empty",
		"validation/header_not_chinese",
		"validation/signature_provider_mismatch",
		"validation/signature_model_mismatch",
		"validation/lint_failed",
	]) {
		assert.ok(GATE_RULES[key], `missing GATE_RULES.${key}`);
	}
});

test("snapshotIdentity 归一化换行符与尾空行", () => {
	const a = snapshotIdentity("diff --git a/x b/x\n", "feat: 测试\n\n");
	const b = snapshotIdentity("diff --git a/x b/x\n", "feat: 测试\r\n");
	assert.equal(a, b);
});

test("isGovernedCommitPath / touchesGovernedContent 仅监管 ldvh-base/", () => {
	assert.equal(isGovernedCommitPath("ldvh-base/norms/norm-1.md"), true);
	assert.equal(isGovernedCommitPath("specs/01.md"), false);
	assert.equal(isGovernedCommitPath("plugin-specs/ldvh-root.yaml"), false);
	assert.equal(isGovernedCommitPath("docs/design.md"), false);
	assert.equal(touchesGovernedContent(["lib/a.js", "docs/b.md"]), false);
	assert.equal(touchesGovernedContent(["lib/a.js", "ldvh-base/goal.md"]), true);
});

test("extractDiffPaths 支持普通路径、带引号路径及八进制 UTF-8 转义中文路径", () => {
	const diff = [
		"diff --git a/lib/foo.js b/lib/foo.js",
		"--- a/lib/foo.js",
		"+++ b/lib/foo.js",
		'diff --git "a/docs/\\344\\270\\255\\346\\226\\207 \\350\\267\\257\\345\\276\\204.md" "b/docs/\\344\\270\\255\\346\\226\\207 \\350\\267\\257\\345\\276\\204.md"',
		'diff --git a/plain.txt "b/ldvh-base/intents/intent-\\346\\226\\260\\345\\242\\236.md"',
	].join("\n");
	assert.deepEqual(extractDiffPaths(diff), [
		"lib/foo.js",
		"docs/中文 路径.md",
		"plain.txt",
		"ldvh-base/intents/intent-新增.md",
	]);
});

test("checkSignatureAgainstRoute：无活跃会话直接放行，有活跃会话时严格核对 Provider/Model", () => {
	const noSession = checkSignatureAgainstRoute("人类手工提交说明\n", { ok: false, reason: "no session" });
	assert.equal(noSession.ok, true);
	assert.deepEqual(noSession.issues, []);

	const activeRoute = {
		ok: true,
		value: { provider: "google", model: "gemini-2.5-pro", eventType: "assistant_message", seq: 42 },
	};
	const missing = checkSignatureAgainstRoute("无 trailer 提交\n", activeRoute);
	assert.equal(missing.ok, false);
	assert.equal(missing.issues.length, 2);

	const mismatch = checkSignatureAgainstRoute("feat: x\n\nLDVH-Provider: other\nLDVH-Model: other\n", activeRoute);
	assert.equal(mismatch.ok, false);
	const providerIssue = mismatch.issues.find((f) => f.rule === "validation/signature_provider_mismatch");
	assert.ok(providerIssue);
	assert.match(providerIssue.message, /assistant_message/);
	assert.match(providerIssue.message, /seq 42/);
	assert.match(providerIssue.message, new RegExp(ROUTE_SOURCE_RULE.slice(0, 8)));

	const matched = checkSignatureAgainstRoute("feat: x\n\nLDVH-Provider: google\nLDVH-Model: gemini-2.5-pro\n", activeRoute);
	assert.equal(matched.ok, true, JSON.stringify(matched.issues));
});

test("Norm direction_key 唯一性与 CRLF frontmatter 兼容性检查", () => {
	assert.equal(isNormCarrierPath("ldvh-base/norms/norm-abc.md"), true);
	assert.equal(isNormCarrierPath("ldvh-base/goal.md"), false);

	const unique = checkNormDirectionUniqueness([
		{ path: `ldvh-base/norms/norm-${UID_A}.md`, content: carrierText(UID_A).replace(/\n/g, "\r\n") },
		{ path: `ldvh-base/norms/norm-${UID_B}.md`, content: carrierText(UID_B).replace("test-direction", "other-dir") },
	]);
	assert.equal(unique.ok, true, JSON.stringify(unique.issues));

	const collide = checkNormDirectionUniqueness([
		{ path: `ldvh-base/norms/norm-${UID_A}.md`, content: carrierText(UID_A) },
		{ path: `ldvh-base/norms/norm-${UID_B}.md`, content: carrierText(UID_B) },
	]);
	assert.equal(collide.ok, false);
	assert.deepEqual(collide.issues.map((i) => i.rule), ["facts/norm_direction_collision"]);
});

test("carrier identity：校验 object_uid 与文件名一致及重名查重", () => {
	const okRes = checkFactCarrierIdentity([
		{ path: `ldvh-base/norms/norm-${UID_A}.md`, content: carrierText(UID_A.toUpperCase()) },
	]);
	assert.equal(okRes.ok, true);

	const mismatch = checkFactCarrierIdentity([
		{ path: `ldvh-base/intents/intent-${UID_A}.md`, content: carrierText(UID_B) },
	]);
	assert.equal(mismatch.ok, false);
	assert.deepEqual(mismatch.issues.map((i) => i.rule), ["facts/carrier_uid_filename_mismatch"]);

	const dup = checkFactCarrierIdentity([
		{ path: `ldvh-base/intents/intent-${UID_A}.md`, content: carrierText(UID_A) },
		{ path: "ldvh-base/intents/custom.md", content: carrierText(UID_A) },
	]);
	assert.equal(dup.ok, false);
	assert.deepEqual(dup.issues.map((i) => i.rule), ["facts/carrier_uid_duplicate"]);

	assert.equal(factCarrierType("ldvh-base/README.md"), null);
	assert.equal(factCarrierType("ldvh-base/reports/report-legacy.md"), null);
	assert.deepEqual(factCarrierType(`ldvh-base/intents/intent-${UID_A}.md`), {
		directory: "ldvh-base/intents",
		prefix: "intent",
		base: `intent-${UID_A}.md`,
	});
});

test("checkCommitMessageChinese：强制首行中文且豁免自动合并提交", () => {
	assert.equal(checkCommitMessageChinese("修复登录态并发刷新问题\n").ok, true);
	assert.equal(checkCommitMessageChinese("feat(web): 恢复中文提交历史页面\n").ok, true);
	assert.equal(checkCommitMessageChinese("\n# comment only\nfeat(web): 跳过注释后的中文标题\n").ok, true);
	assert.equal(checkCommitMessageChinese("Merge branch 'feat' into main\n").ok, true);
	assert.equal(checkCommitMessageChinese("Revert \"feat: 测试\"\n").ok, true);
	assert.equal(checkCommitMessageChinese("fixup! old commit\n").ok, true);

	const emptyRes = checkCommitMessageChinese("   \n# git comment\n");
	assert.equal(emptyRes.ok, false);
	assert.deepEqual(emptyRes.issues.map((i) => i.rule), ["validation/commit_message_empty"]);

	const enRes = checkCommitMessageChinese("fix(web): update dashboard layout\n");
	assert.equal(enRes.ok, false);
	assert.deepEqual(enRes.issues.map((i) => i.rule), ["validation/header_not_chinese"]);
});
