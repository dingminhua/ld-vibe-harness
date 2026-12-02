import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createDataPathResolver } from "../lib/data-paths.js";
import { readGateEvents } from "../lib/gate-events.js";
import { registerProject } from "../lib/governed-projects.js";
import { installHook } from "../lib/hook-manager.js";
import { registerLdvhTools } from "../lib/ldvh-tools.js";
import { execFileAsync, gateEnv, git, gitOk, initRepo, pluginRoot, runnerPath, sessionPersistenceWithRoutingLog, signatureEnv, withTemp } from "./helpers.mjs";

const FILE = "specs/99-fixture.md";
const MESSAGE = `fix(spec): 修正测试条目\n\n关键变更:\n- 修改 ${FILE}\n\nLDVH-Provider: test-provider\nLDVH-Model: test-model`;
const CLAIMS = ["修改第一条规则", "保持第二条规则不变"];
const CHECKS = [
  { claim_id: 1, verdict: "confirmed", evidence: `${FILE}:2 暂存 blob 中的首条规则`, conclusion: "暂存内容更新了第一条规则" },
  { claim_id: 2, verdict: "confirmed", evidence: `${FILE}:3 与基线树中对应行一致`, conclusion: "第二条规则保持原样" },
];

async function fixture(base, settings = () => ({ postWork: true }), beforeSignatureCheck) {
  const root = await initRepo(base, { stage: false });
  const dshHomePath = createDataPathResolver(join(base, "home"));
  const reg = await registerProject(dshHomePath, { id: "candidate", path: root });
  assert.equal(reg.ok, true, reg.error?.message);
  const tools = new Map();
  const sessionPersistence = sessionPersistenceWithRoutingLog(base);
  const dispose = registerLdvhTools({ get: () => undefined, tools: { register: (tool) => {
    tools.set(tool.name, tool);
    return () => tools.delete(tool.name);
  } } }, {
    workspaceRoot: root,
    dshHomePath,
    sessionPersistence: () => {
      beforeSignatureCheck?.();
      return sessionPersistence();
    },
    hostSeams: { requestReviewAsk: async () => ({ decision: "review", asked: true }) },
    getReviewAskSettings: settings,
  });
  async function run(name, args, cwd = root) {
    const tool = tools.get(name);
    assert.ok(tool, `${name} is registered`);
    const value = await tool.execute(args, { agent: { session: { header: { cwd } } } });
    return { ...value.envelope, rendered: tool.output.render(args, value)[0].text };
  }
  return { root, run, dispose };
}

async function stageRules(root, rule, { baseline = false } = {}) {
  await mkdir(join(root, "specs"), { recursive: true });
  await writeFile(join(root, FILE), `# 规则\n${rule}\n第二条\n`);
  await git(root, ["add", FILE]);
  if (baseline) await git(root, ["commit", "-qm", "baseline"]);
}

function capture(run, cwd) {
  return run("ldvh_review_receipt", { action: "snapshot", claims: CLAIMS }, cwd);
}

function record(run, handoff, extra = {}) {
  return run("ldvh_review_receipt", {
    action: "record", handoff, reviewed_content_identity: handoff.content_identity,
    checks: CHECKS, conclusion: "两条声明的暂存证据均已核对", ...extra,
  });
}

test("review receipt freshness tracks staged bytes independently of the candidate message and unstaged edits", async () => {
  await withTemp("ldvh-receipt.", async (base) => {
    const { root, run, dispose } = await fixture(base);
    try {
      await stageRules(root, "第一条原文", { baseline: true });
      await stageRules(root, "第一条修改");
      const indexFile = join(root, ".git", "index");
      const originalIndex = await readFile(indexFile);
      const first = await capture(run, join(root, "specs"));
      assert.equal(first.result.status, "captured", first.rendered);
      assert.equal(first.result.worktree, await realpath(root));
      assert.match(first.result.content_identity, /^[0-9a-f]{64}$/);
      assert.equal(first.result.handoff.content_identity, first.result.content_identity);
      assert.deepEqual(JSON.parse(first.rendered).result.handoff, first.result.handoff);

      const recorded = await record(run, first.result.handoff, { checks: [...CHECKS].reverse() });
      assert.equal(recorded.result.status, "current", recorded.rendered);
      assert.deepEqual(recorded.result.receipt.checks, CHECKS);
      const receipt = recorded.result.receipt;
      const existing = await run("ldvh_precheck_git_commit", { message: MESSAGE });
      assert.equal(existing.result.mechanical_outcome, "passed", existing.rendered);
      assert.equal(existing.result.review_receipt, undefined);
      const original = await run("ldvh_precheck_git_commit", { message: MESSAGE, review_receipt: receipt });
      const reworded = await run("ldvh_precheck_git_commit", {
        message: MESSAGE.replace("修正测试条目", "调整测试条目"), review_receipt: receipt,
      });
      assert.equal(original.result.snapshot_identity, existing.result.snapshot_identity);
      assert.notEqual(original.result.snapshot_identity, reworded.result.snapshot_identity);
      assert.equal(reworded.result.review_receipt.status, "current");
      assert.equal(reworded.result.review_receipt.current_content_identity, first.result.content_identity);

      await writeFile(join(root, FILE), "# 规则\n第一条有新修改但未暂存\n第二条\n");
      assert.equal((await capture(run)).result.content_identity, first.result.content_identity);
      assert.deepEqual(await readFile(indexFile), originalIndex);
      await git(root, ["add", FILE]);

      const stale = await run("ldvh_review_receipt", { action: "check", receipt });
      assert.equal(stale.result.status, "stale", stale.rendered);
      assert.equal(stale.result.reason, "staged_content_changed");
      assert.notEqual(stale.result.current_content_identity, stale.result.reviewed_content_identity);
      const recordedLate = await record(run, first.result.handoff);
      assert.equal(recordedLate.result.status, "stale");
      assert.equal(recordedLate.result.receipt.receipt_identity, receipt.receipt_identity);
      const precheck = await run("ldvh_precheck_git_commit", { message: MESSAGE, review_receipt: receipt });
      assert.equal(precheck.result.mechanical_outcome, "passed", precheck.rendered);
      assert.equal(precheck.result.review_receipt.status, "stale");
      assert.equal(precheck.verification.passed, false);
      assert.match(precheck.rendered, /暂存内容已变化/);
      assert.doesNotMatch(precheck.rendered, /commit; then verify/);

      const hook = await installHook({ projectRoot: root, runnerPath, workspaceRoot: pluginRoot });
      assert.equal(hook.ok, true, hook.error?.message);
      const messageFile = join(base, "message.txt");
      await writeFile(messageFile, MESSAGE);
      const dataDir = join(base, "home");
      const env = gateEnv({ ...signatureEnv({ provider: "test-provider", model: "test-model" }), CODEX_THREAD_ID: "", CODEX_SESSION_ID: "", LDVH_DATA_DIR: dataDir });
      const { stderr } = await execFileAsync("git", ["-C", root, "commit", "-q", "-F", messageFile], { env, encoding: "utf8" });
      const matched = /snapshot_identity=([0-9a-f]{64})/.exec(stderr);
      assert.equal(matched?.[1], precheck.result.snapshot_identity, stderr);
      const allow = (await readGateEvents(createDataPathResolver(dataDir))).find((event) => event.tool === "git-gate:commit-msg");
      assert.equal(allow?.status, "completed");
      assert.equal(allow?.snapshotIdentity, matched[1]);
    } finally {
      dispose();
    }
  });
});

test("precheck cannot confirm a receipt when another process replaces the staged content mid-check", async () => {
  await withTemp("ldvh-receipt-concurrency.", async (base) => {
    let replaceIndex;
    const { root, run, dispose } = await fixture(base, undefined, () => replaceIndex?.());
    try {
      await stageRules(root, "第一条基线内容", { baseline: true });
      await stageRules(root, "第一条已复核内容");
      const versionReviewed = await capture(run);
      const { receipt } = (await record(run, versionReviewed.result.handoff)).result;
      const indexFile = join(root, ".git", "index");
      const reviewedIndex = await readFile(indexFile);

      await stageRules(root, "第一条预检开始时的内容");
      replaceIndex = () => writeFileSync(indexFile, reviewedIndex);
      const precheck = await run("ldvh_precheck_git_commit", { message: MESSAGE, review_receipt: receipt });
      assert.equal(precheck.result.mechanical_outcome, "passed", precheck.rendered);
      assert.equal(precheck.result.review_receipt.status, "unverifiable");
      assert.equal(precheck.result.review_receipt.reason, "staged_content_changed_during_precheck");
      assert.equal(precheck.verification.passed, false);
      assert.match(precheck.rendered, /预检期间 Git 暂存内容已变化/);
      assert.doesNotMatch(precheck.rendered, /commit; then verify/);

      replaceIndex = undefined;
      const stable = await run("ldvh_precheck_git_commit", { message: MESSAGE, review_receipt: receipt });
      assert.equal(stable.result.review_receipt.status, "current");
      assert.equal(stable.verification.passed, true, stable.rendered);
      assert.notEqual(stable.result.snapshot_identity, precheck.result.snapshot_identity);
    } finally {
      dispose();
    }
  });
});

test("record checks the reviewer's observed identity, every claim and the receipt's integrity", async () => {
  await withTemp("ldvh-receipt-validation.", async (base) => {
    const { root, run, dispose } = await fixture(base);
    try {
      await stageRules(root, "首个暂存版本");
      const snapshot = await capture(run);
      assert.equal(snapshot.result.baseline_tree, null, snapshot.rendered);
      const { handoff } = snapshot.result;
      const wrongIdentity = await record(run, handoff, { reviewed_content_identity: "0".repeat(64) });
      assert.equal(wrongIdentity.outcome, "invalid_request");
      assert.match(wrongIdentity.rendered, /实际核对的内容身份与原交接不同/);
      const missingEvidence = await record(run, handoff, { checks: [{ ...CHECKS[0], evidence: "  " }, CHECKS[1]] });
      assert.equal(missingEvidence.outcome, "invalid_request");
      assert.match(missingEvidence.rendered, /填写 verdict、有效 evidence 和结论 conclusion/);
      const duplicate = await record(run, handoff, { checks: [CHECKS[0], CHECKS[0]] });
      assert.equal(duplicate.outcome, "invalid_request");
      const changedClaim = await record(run, { ...handoff, claims: ["更换声明", CLAIMS[1]] });
      assert.equal(changedClaim.outcome, "invalid_request");
      assert.match(changedClaim.rendered, /原始交接身份不一致/);
      const recorded = await record(run, handoff);
      const altered = { ...recorded.result.receipt, conclusion: "结论被替换" };
      assert.equal((await run("ldvh_review_receipt", { action: "check", receipt: altered })).result.status, "invalid");
      await git(root, ["commit", "-qm", "first commit"]);
      const stale = await run("ldvh_review_receipt", { action: "check", receipt: recorded.result.receipt });
      assert.equal(stale.result.reason, "baseline_changed");
    } finally {
      dispose();
    }
  });
});

test("staged manifest identifies binary objects, renamed paths, mode changes and ignores intent to add", async () => {
  await withTemp("ldvh-receipt-manifest.", async (base) => {
    const { root, run, dispose } = await fixture(base);
    try {
      const newName = "新 名称.txt";
      await writeFile(join(root, "binary.dat"), Buffer.from([0, 1, 2, 10]));
      await writeFile(join(root, "old.txt"), "rename content\n");
      await writeFile(join(root, "run.txt"), "mode only\n");
      await git(root, ["add", "--all"]);
      await git(root, ["commit", "-qm", "baseline"]);
      await git(root, ["mv", "old.txt", newName]);
      await git(root, ["update-index", "--chmod=+x", "run.txt"]);
      await writeFile(join(root, "binary.dat"), Buffer.from([0, 255, 2, 10]));
      await git(root, ["add", "binary.dat"]);
      const first = (await capture(run)).result;
      assert.equal(first.status, "captured");
      const byPath = new Map(first.changes.map((change) => [change.path, change]));
      assert.match(byPath.get("binary.dat").new_oid, /^[0-9a-f]{40,64}$/);
      assert.notEqual(byPath.get("binary.dat").old_oid, byPath.get("binary.dat").new_oid);
      assert.equal(byPath.get("old.txt").status, "D");
      assert.equal(byPath.get(newName).status, "A");
      assert.equal(byPath.get("old.txt").old_oid, byPath.get(newName).new_oid);
      assert.equal(byPath.get("run.txt").old_mode, "100644");
      assert.equal(byPath.get("run.txt").new_mode, "100755");
      assert.equal(byPath.get("run.txt").old_oid, byPath.get("run.txt").new_oid);

      await git(root, ["config", "diff.renames", "true"]);
      await writeFile(join(root, "order"), "run.txt\nbinary.dat\n");
      await git(root, ["config", "diff.orderFile", "order"]);
      await writeFile(join(root, "intent.txt"), "not staged\n");
      await git(root, ["add", "-N", "intent.txt"]);
      assert.equal((await capture(run)).result.content_identity, first.content_identity);
      await git(root, ["config", "diff.orderFile", "missing-order"]);
      assert.equal((await capture(run)).result.content_identity, first.content_identity);
      await git(root, ["add", "intent.txt"]);
      assert.notEqual((await capture(run)).result.content_identity, first.content_identity);
    } finally {
      dispose();
    }
  });
});

test("post-work dispatch binds only an explicitly requested Git review and hands off in a linked worktree", async () => {
  await withTemp("ldvh-receipt-dispatch.", async (base) => {
    let settings = { postWork: true };
    const { root, run, dispose } = await fixture(base, () => settings);
    try {
      await stageRules(root, "第一条原文", { baseline: true });
      const linked = join(base, "linked");
      await git(root, ["worktree", "add", "-qb", "review", linked]);
      const args = { point: "post-work", conclusion_summary: "第一条已有暂存修改", claims: CLAIMS };
      const empty = await run("ldvh_review_ask", { ...args, bind_staged_content: true }, linked);
      assert.equal(empty.result.decision, "review");
      assert.equal(empty.result.review_handoff_status, "empty");
      assert.equal(empty.result.review_template, undefined);
      await stageRules(linked, "第一条修改");
      const ordinary = await run("ldvh_review_ask", args, linked);
      assert.ok(ordinary.result.review_template);
      assert.equal(ordinary.result.review_handoff, undefined);
      const dispatch = await run("ldvh_review_ask", { ...args, bind_staged_content: true }, linked);
      assert.equal(dispatch.outcome, "completed", dispatch.rendered);
      const { review_handoff } = dispatch.result;
      assert.equal(review_handoff.worktree, await realpath(linked));
      assert.ok(dispatch.result.review_template.prompt.includes(review_handoff.content_identity));
      assert.match(dispatch.rendered, /reviewed_content_identity/);
      const receipt = (await run("ldvh_review_receipt", {
        action: "record", handoff: review_handoff, reviewed_content_identity: review_handoff.content_identity, checks: CHECKS, conclusion: "核对通过",
      }, linked)).result.receipt;
      const matching = await run("ldvh_precheck_git_commit", { message: MESSAGE, review_receipt: receipt }, linked);
      assert.equal(matching.result.mechanical_outcome, "passed", matching.rendered);
      assert.equal(matching.result.review_receipt.status, "current");
      const other = await run("ldvh_review_receipt", { action: "check", receipt }, root);
      assert.equal(other.result.reason, "worktree_changed");
      settings = { postWork: true, silentRun: true };
      const silent = await run("ldvh_review_ask", { ...args, bind_staged_content: true }, linked);
      assert.equal(silent.result.decision, "silent");
      assert.deepEqual(silent.result.review_handoff, review_handoff);
    } finally {
      dispose();
    }
  });
});

test("read-only receipt refuses detached scope and an index with unresolved merge entries", async () => {
  await withTemp("ldvh-receipt-conflict.", async (base) => {
    const { root, run, dispose } = await fixture(base);
    try {
      const nested = await initRepo(root, { name: "other" });
      const unrelated = await capture(run, nested);
      assert.equal(unrelated.result.status, "unverifiable");
      assert.match(unrelated.rendered, /不属于登记的受管项目/);

      await stageRules(root, "第一条原文", { baseline: true });
      const branch = await git(root, ["branch", "--show-current"]);
      await git(root, ["checkout", "-qb", "side"]);
      await stageRules(root, "另一支修改", { baseline: true });
      await git(root, ["checkout", "-q", branch]);
      await stageRules(root, "本支修改", { baseline: true });
      assert.equal((await gitOk(root, ["merge", "side"])).ok, false);
      const unresolved = await capture(run);
      assert.equal(unresolved.result.status, "unverifiable", unresolved.rendered);
      assert.match(unresolved.rendered, /暂存区存在未解决的合并冲突/);
    } finally {
      dispose();
    }
  });
});
