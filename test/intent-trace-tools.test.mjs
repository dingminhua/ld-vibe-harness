import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { stringify } from "yaml";
import { cleanGitEnvironment } from "../lib/commit-validation.js";
import { registerProject } from "../lib/governed-projects.js";
import { registerIntentTraceTools, renderIntentTrace, traceIntent } from "../lib/intent-trace-tools.js";

const INTENT = "11111111-1111-4111-8111-111111111111";
const NORM = "22222222-2222-4222-8222-222222222222";
const REVERSE_NORM = "33333333-3333-4333-8333-333333333333";
const REPORT = "44444444-4444-4444-8444-444444444444";
const RELATION_REPORT = "55555555-5555-4555-8555-555555555555";
const UNRELATED = "66666666-6666-4666-8666-666666666666";
const MISSING = "88888888-8888-4888-8888-888888888888";
const PROJECT = "intent-trace-fixture";
const TITLE = "回调签名向前兼容";
const CREATED = "2026-01-01T00:00:00.000Z";

async function fixture(t) {
  const sandbox = await mkdtemp(join(tmpdir(), "ldvh-intent-trace-test-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const root = join(sandbox, "project");
  await mkdir(root);
  const data = (...segments) => join(sandbox, "data", ...segments);
  const git = (...argv) => execFileSync("git", ["-C", root, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
    "-c", "commit.gpgSign=false", "-c", "core.autocrlf=false", "-c", `core.hooksPath=${join(sandbox, "empty-hooks")}`, ...argv], {
    env: cleanGitEnvironment(), encoding: "utf8", windowsHide: true,
  }).trim();
  git("init", "-q");
  return {
    root, git,
    async commit(message) {
      git("add", "--all");
      git("commit", "-q", "-m", message);
      return git("rev-parse", "HEAD");
    },
    async register() {
      const registration = await registerProject(data, { path: root, id: PROJECT });
      assert.equal(registration.ok, true, JSON.stringify(registration.error));
    },
    deps: { dshHomePath: data, cwd: root },
  };
}

async function writeCarrier(root, type, uid, metadata, body) {
  const path = type === "goal" ? "ldvh-base/goal.md" : `ldvh-base/${type}s/${type}-${uid}.md`;
  const fm = {
    ...(type === "goal" ? { goal_key: "project-goal" } : { fact_type_key: type, object_uid: uid }),
    status: "active",
    created_at: CREATED,
    change_log: [{ at: CREATED, summary: "测试夹具" }],
    ...metadata,
  };
  const file = join(root, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `---\n${stringify(fm)}---\n\n${body}\n`);
  return { file, path };
}

function writeIntent(root, metadata) {
  return writeCarrier(root, "intent", INTENT, {
    title: TITLE, status: "implemented", disposition: "交接给当前验签实现。", question: "如何保留回调签名版本？",
    scope_boundary: "明确签名版本字段后停止。", purpose: "跨版本验签。", summary: "已记录签名版本字段。", ...metadata,
  }, `# ${TITLE}\n\n## 当前理解\n\n已记录签名版本字段。\n\n## 调查问题\n\n如何保留回调签名版本？\n\n## 调查边界\n\n明确签名版本字段后停止。`);
}

function writeGoal(root) {
  return writeCarrier(root, "goal", null, { title: "保证历史回调仍可验签" }, "# 项目目标\n\n## 目标陈述\n\n让迁移前后的回调都能通过验签。");
}

function writeNorm(root, uid, text, metadata) {
  return writeCarrier(root, "norm", uid, { title: TITLE, direction_key: `signature-${uid.slice(0, 8)}`, ...metadata },
    `# ${TITLE}\n\n## 方向定位与适用范围\n\n管什么：回调验签。何时查阅：更改签名输入时。\n\n## 核心规则体系\n\n${text}\n\n## 约束与反模式\n\n不重写签名输入。\n\n## 验证与遵从性检查\n\n用历史回调验收。`);
}

function writeSummary(root, anchors) {
  return writeCarrier(root, "report", REPORT, {
    title: "迁移验签总结", report_form: "summary", stopping_reason: "sufficient", confirmed_statements: ["已记录验签改动。"],
  }, `# 迁移验签总结\n\n## 范围与目的\n\n验签迁移。\n\n## 工作与结论\n\n已记录验签改动。\n\n## 证据摘录\n\n> 已记录验签改动。\n\n${anchors.join("\n\n")}\n\n## 遗留与下一步\n\n保留历史样本。`);
}

test("trace uses the actual governed project, explicit fact links, and real Git evidence", async (t) => {
  const { root, git, commit, register, deps } = await fixture(t);
  await writeFile(join(root, "implementation.txt"), "旧回调走版本化验签。\n");
  const anchorCommit = await commit("实现版本化验签");
  await writeFile(join(root, "implementation.txt"), "旧回调走版本化验签。\n补充重放。\n");
  const messageCommit = await commit(`补充重放，回指 intent-${INTENT}`);
  await writeFile(join(root, "unrelated.txt"), "据标题相似不构成引用。\n");
  const unrelatedCommit = await commit(`${TITLE} other-project@intent-${INTENT}`);
  await writeGoal(root);
  const { path: intentPath } = await writeIntent(root, {
    refs: [{ object_uid: NORM }],
    disposition: `以提交 ${anchorCommit.slice(0, 12)} 交接。`,
  });
  await writeNorm(root, NORM, "保留密钥版本号。", { status: "retired", retirement_reason: "outdated", retired_at: CREATED });
  const reverse = await writeNorm(root, REVERSE_NORM, `本规则来源 ${PROJECT}@intent-${INTENT.slice(0, 8)}。`);
  await writeNorm(root, UNRELATED, `例子\n\n\`\`\`md\nintent-${INTENT}\n\`\`\`\n\n标题相同。`);
  const summary = await writeSummary(root, [`来源：object（${INTENT}）`, `来源：commit（${anchorCommit}）`]);
  await writeCarrier(root, "report", RELATION_REPORT, {
    title: "历史客户端版本参考", report_form: "reference", stopping_reason: "no-gain",
    uncertain: [{ issue: "未知客户端版本", reason: "未找到样本" }], relations: [{ relation_key: "informs", target: { object_uid: INTENT } }],
  }, "# 历史客户端版本参考\n\n## 参考内容\n\n曾使用旧密钥。\n\n## 出处与来源\n\n夹具。\n\n## 记录理由\n\n避免遗漏历史版本。\n\n## 未验证与疑点\n\n版本未知。\n\n## 后续核验方向\n\n取历史样本。");
  const carrierCommit = await commit("登记事实载体");
  await register();

  const statusBefore = git("status", "--porcelain=v1");
  const envelope = await traceIntent({ object_uid: `${PROJECT}@intent-${INTENT.slice(0, 8)}` }, deps);
  assert.equal(envelope.outcome, "completed", JSON.stringify(envelope.gaps));
  const result = envelope.result;
  assert.equal(result.goal.role, "current_project_context");
  assert.match(result.goal.statement, /迁移前后的回调/);
  assert.equal(result.intent.path, intentPath);
  assert.equal(result.intent.status, "implemented");
  assert.equal(result.broken_references.length, 0);
  const facts = new Map(result.linked_facts.map((fact) => [fact.object_uid, fact]));
  assert.equal(facts.size, 4);
  assert.equal(facts.get(NORM).status, "retired");
  assert.equal(facts.get(NORM).evidence[0].location, "refs[0].object_uid");
  const reverseLines = (await readFile(reverse.file, "utf8")).split("\n");
  const reverseLine = reverseLines.findIndex((line) => line.includes(`${PROJECT}@intent`)) + 1;
  assert.deepEqual(facts.get(REVERSE_NORM).evidence, [{ kind: "norm_mentions_intent", path: reverse.path, location: `L${reverseLine}`, reference: `${PROJECT}@intent-${INTENT.slice(0, 8)}` }]);
  assert.equal(facts.get(REPORT).evidence[0].kind, "report_object_anchor");
  assert.equal(facts.get(RELATION_REPORT).evidence[0].relation_key, "informs");
  assert.equal(facts.has(UNRELATED), false);
  const commits = new Map(result.git.commits.map((value) => [value.hash, value]));
  assert.equal(commits.size, 3);
  assert.equal(commits.get(carrierCommit).evidence[0].path, intentPath);
  assert.equal(commits.get(messageCommit).evidence[0].kind, "git_message_intent_reference");
  assert.equal(commits.get(anchorCommit).evidence[0].kind, "intent_commit_reference");
  assert.equal(commits.get(anchorCommit).evidence[1].path, summary.path);
  assert.equal(commits.has(unrelatedCommit), false);
  assert.match(renderIntentTrace(envelope), /当前项目 Goal/);
  assert.match(renderIntentTrace(envelope), new RegExp(carrierCommit));
  assert.equal(git("status", "--porcelain=v1"), statusBefore);
  assert.equal(git("rev-parse", "HEAD"), carrierCommit);

  const tools = new Map();
  const dispose = registerIntentTraceTools({ tools: { register(descriptor) { tools.set(descriptor.name, descriptor); return () => tools.delete(descriptor.name); } } }, deps);
  const descriptor = tools.get("ldvh_trace_intent");
  const response = await descriptor.execute({ object_uid: INTENT }, { agent: { session: { header: { cwd: root } } } });
  assert.equal(response.envelope.outcome, "completed");
  assert.match(descriptor.output.render(null, response)[0].text, /已落实|implemented/);
  dispose();
  assert.equal(tools.size, 0);
});

test("unresolved fact and commit references retain their exact carrier locations", async (t) => {
  const { root, commit, register, deps } = await fixture(t);
  await writeFile(join(root, "unrelated.txt"), "既有历史。\n");
  await commit("既有提交");
  const missingCommit = "1234567890abcdef1234567890abcdef12345678";
  await writeIntent(root, { refs: [{ object_uid: NORM }, { object_uid: MISSING }, { object_uid: REPORT }], disposition: "关联 norm-aaaaaa00。" });
  await writeNorm(root, NORM, "已有的签名约束。");
  await writeNorm(root, "aaaaaa00-0000-4000-8000-000000000000", "候选一。");
  await writeNorm(root, "aaaaaa00-0000-4000-8000-000000000001", "候选二。");
  await writeSummary(root, [`来源：object（${INTENT}）`, `来源：commit（${missingCommit}）`, "来源：commit（invalid）"]);
  await register();

  const { result, gaps, outcome } = await traceIntent({ object_uid: INTENT }, deps);
  assert.equal(outcome, "partial");
  assert.equal(result.goal, null);
  assert.deepEqual(result.linked_facts.map(({ object_uid }) => object_uid), [NORM, REPORT]);
  assert.deepEqual(result.broken_references.map(({ kind, reason, source }) => [kind, reason, source.reference]), [
    ["fact", "not_found", MISSING], ["fact", "ambiguous", "norm-aaaaaa00"], ["commit", "invalid_anchor", "invalid"], ["commit", "not_found", missingCommit],
  ]);
  assert.equal(result.git.state, "available");
  assert.deepEqual(result.git.commits, []);
  assert.ok(gaps.some(({ code }) => code === "goal_unavailable"));
  assert.ok(gaps.some(({ code }) => code === "no_linked_commit"));
});

test("an open Intent stops at its observed status and rejects a foreign or ungoverned locator", async (t) => {
  const { root, register, deps } = await fixture(t);
  await writeGoal(root);
  await writeIntent(root, { status: "open", priority: "P1", disposition: undefined });
  const ungoverned = await traceIntent({ object_uid: INTENT }, deps);
  assert.equal(ungoverned.outcome, "unavailable");
  assert.equal(ungoverned.gaps[0].code, "not_governed");

  await register();
  const wrongScope = await traceIntent({ object_uid: `other-project@intent-${INTENT}` }, deps);
  assert.equal(wrongScope.outcome, "rejected");
  assert.match(wrongScope.gaps[0].message, /foreign_project/);

  const trace = await traceIntent({ object_uid: INTENT }, deps);
  assert.equal(trace.outcome, "partial");
  assert.equal(trace.result.intent.status, "open");
  assert.equal(trace.result.goal, null);
  assert.equal(trace.result.git, null);
  assert.equal(trace.gaps[0].code, "intent_not_implemented");
});

test("an empty Git repository retains a CRLF fact trace through linked Summary anchors", async (t) => {
  const { root, register, deps } = await fixture(t);
  const carriers = await Promise.all([
    writeGoal(root), writeIntent(root), writeNorm(root, NORM, "保留历史版本号。"),
    writeSummary(root, [`来源：object（${INTENT}）`, `来源：object（${NORM}）`]),
  ]);
  for (const { file } of carriers) await writeFile(file, (await readFile(file, "utf8")).replace(/\n/g, "\r\n"));
  await register();

  const trace = await traceIntent({ object_uid: INTENT }, deps);
  assert.equal(trace.outcome, "partial");
  assert.equal(trace.result.git.state, "no_history");
  assert.deepEqual(trace.result.git.commits, []);
  assert.deepEqual(trace.gaps.map(({ code }) => code), ["git_no_history"]);
  assert.equal(trace.result.linked_facts.length, 2);
  const norm = trace.result.linked_facts.find(({ object_uid }) => object_uid === NORM);
  assert.equal(norm.evidence[0].path, `ldvh-base/reports/report-${REPORT}.md`);
});
