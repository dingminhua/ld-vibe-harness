import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { parse as parseYaml } from "yaml";
import { testSignature, withTemp } from "./helpers.mjs";
import {
  createIntentObject,
  readIntentObject,
  updateIntentObject,
  listIntentObjects,
  listOtherBranchIntents,
  intentFileName,
  INTENT_DIRECTORY,
  normalizeIntentStatus,
  isTerminalIntentStatus,
  isNonTerminalIntentStatus,
  validateIntentFrontmatter,
  validateIntentBodyStructure,
} from "../lib/intent-writer.js";
import { authoritativeSignature } from "../lib/signature-channel.js";

const execFileAsync = promisify(execFile);
const TEST_SIGNATURE = testSignature();
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

test("Intent 2.0 状态兼容映射与终态判定", () => {
  assert.equal(normalizeIntentStatus("active"), "active");
  assert.equal(normalizeIntentStatus("parked"), "parked");
  assert.equal(normalizeIntentStatus("idea"), "idea");
  assert.equal(normalizeIntentStatus("open"), "active");
  assert.equal(normalizeIntentStatus("implemented"), "done");
  assert.equal(normalizeIntentStatus("discarded"), "dropped");
  assert.equal(normalizeIntentStatus("done"), "done");
  assert.equal(normalizeIntentStatus("dropped"), "dropped");
  assert.equal(normalizeIntentStatus("bogus"), null);

  assert.equal(isNonTerminalIntentStatus("active"), true);
  assert.equal(isNonTerminalIntentStatus("parked"), true);
  assert.equal(isNonTerminalIntentStatus("open"), true);
  assert.equal(isTerminalIntentStatus("done"), true);
  assert.equal(isTerminalIntentStatus("dropped"), true);
  assert.equal(isTerminalIntentStatus("implemented"), true);
  assert.equal(isTerminalIntentStatus("discarded"), true);
  assert.equal(isTerminalIntentStatus("parked"), false);
});

test("create/read: 5 要素极简落盘（title ≤ 50、status=active|parked|idea、paths、自由正文、签名追踪）", async () => {
  await withTemp("intent-v2-create.", async (root) => {
    const draft = {
      title: "重构重预扣单号轮换逻辑",
      status: "parked",
      priority: "P1",
      paths: ["gateway/retry.py", "tests/test_retry.py"],
      change_summary: "暂搁置等待下个迭代",
    };
    const created = await createIntentObject({
      factSourceRoot: root,
      frontmatterDraft: draft,
      bodyMarkdown: "自由人话便签：需要把旧 reservation_id 换成每次新生成的 UUID。",
      sessionSignature: authoritativeSignature({ provider: "test-provider", model: "test-model" }),
    });
    assert.ok(created.ok, JSON.stringify(created.error));
    const uid = created.value.object_uid;
    assert.match(uid, UUID_PATTERN);

    const filePath = join(root, INTENT_DIRECTORY, intentFileName(uid));
    const raw = await readFile(filePath, "utf8");
    const fm = parseYaml(raw.slice(4, raw.indexOf("\n---\n", 5)));
    assert.equal(fm.status, "parked");
    assert.deepEqual(fm.paths, ["gateway/retry.py", "tests/test_retry.py"]);
    assert.equal(fm.change_log[0].provider, "test-provider");

    const read = await readIntentObject({ factSourceRoot: root, objectUid: uid });
    assert.ok(read.ok);
    assert.equal(read.value.frontmatter.title, draft.title);
    assert.equal(read.value.body_valid, true);
    assert.equal(read.value.fingerprint, created.value.fingerprint);
  });
});

test("create: 禁止伪造签名、禁止非初态、禁止超过 50 字标题", async () => {
  await withTemp("intent-v2-guard.", async (root) => {
    const forged = await createIntentObject({
      factSourceRoot: root,
      frontmatterDraft: { title: "测试伪造签名", status: "active" },
      bodyMarkdown: "正文内容。",
      sessionSignature: { provider: "forged", model: "bad" },
    });
    assert.equal(forged.ok, false);
    assert.equal(forged.error.code, "signature_unavailable");

    const terminalCreate = await createIntentObject({
      factSourceRoot: root,
      frontmatterDraft: { title: "直接终态", status: "done" },
      bodyMarkdown: "正文。",
      sessionSignature: TEST_SIGNATURE,
    });
    assert.equal(terminalCreate.ok, false);
    assert.equal(terminalCreate.error.code, "intent/status_terminal");

    const longTitle = await createIntentObject({
      factSourceRoot: root,
      frontmatterDraft: { title: "超".repeat(51), status: "active" },
      bodyMarkdown: "正文。",
      sessionSignature: TEST_SIGNATURE,
    });
    assert.equal(longTitle.ok, false);
    assert.equal(longTitle.error.code, "intent/frontmatter_invalid");
  });
});

test("update & list: CAS 校验、非终态互转、终态锁定、兼容读取旧 Intent 1.0 open/implemented/discarded", async () => {
  await withTemp("intent-v2-update.", async (root) => {
    // 写入一个历史 Intent 1.0 open 状态文件验证向后兼容
    const legacyUid = "11111111-1111-4111-8111-111111111111";
    await mkdir(join(root, INTENT_DIRECTORY), { recursive: true });
    await writeFile(
      join(root, INTENT_DIRECTORY, intentFileName(legacyUid)),
      [
        "---",
        `object_uid: ${legacyUid}`,
        "fact_type_key: intent",
        "title: 历史旧格式意图",
        "status: open",
        "question: 如何兼容历史文件？",
        "scope_boundary: 仅单测。",
        "purpose: 兼容测试。",
        "summary: 旧版摘要。",
        "priority: P2",
        "created_at: 2026-09-10T00:00:00.000Z",
        "---",
        "",
        "# 历史旧格式意图",
        "",
        "旧版正文。",
        "",
      ].join("\n"),
      "utf8",
    );

    const created = await createIntentObject({
      factSourceRoot: root,
      frontmatterDraft: { title: "偶发好点子", status: "idea", paths: ["lib/source-recall.js"] },
      bodyMarkdown: "后续加缓存。",
      sessionSignature: TEST_SIGNATURE,
    });
    assert.ok(created.ok);

    const listedOpen = await listIntentObjects({ factSourceRoot: root, status: "open" });
    assert.equal(listedOpen.ok, true);
    assert.equal(listedOpen.value.items.length, 2);
    const legacyItem = listedOpen.value.items.find((i) => i.object_uid === legacyUid);
    assert.equal(legacyItem.status, "active");
    assert.equal(legacyItem.raw_status, "open");

    // CAS 不匹配拒绝
    const stale = await updateIntentObject({
      factSourceRoot: root,
      objectUid: created.value.object_uid,
      expectedFingerprint: "deadbeef",
      frontmatterAfter: { status: "active" },
      changeSummary: "切换活跃",
      sessionSignature: TEST_SIGNATURE,
    });
    assert.equal(stale.ok, false);
    assert.equal(stale.error.code, "intent/cas_conflict");

    // 非终态流转 idea -> active
    const promoted = await updateIntentObject({
      factSourceRoot: root,
      objectUid: created.value.object_uid,
      expectedFingerprint: created.value.fingerprint,
      frontmatterAfter: { status: "active", priority: "P0" },
      changeSummary: "开始推进",
      sessionSignature: TEST_SIGNATURE,
    });
    assert.equal(promoted.ok, true);
    assert.equal(promoted.value.status, "active");

    // 终态 done，之后不可再转回 active
    const finished = await updateIntentObject({
      factSourceRoot: root,
      objectUid: created.value.object_uid,
      expectedFingerprint: promoted.value.fingerprint,
      frontmatterAfter: { status: "done", disposition: "已完成上线" },
      changeSummary: "完结",
      sessionSignature: TEST_SIGNATURE,
    });
    assert.equal(finished.ok, true);

    const reopen = await updateIntentObject({
      factSourceRoot: root,
      objectUid: created.value.object_uid,
      expectedFingerprint: finished.value.fingerprint,
      frontmatterAfter: { status: "active" },
      changeSummary: "尝试重开",
      sessionSignature: TEST_SIGNATURE,
    });
    assert.equal(reopen.ok, false);
    assert.equal(reopen.error.code, "intent/status_terminal");

    const afterOpen = await listIntentObjects({ factSourceRoot: root, status: "open" });
    assert.equal(afterOpen.value.items.length, 1);
    const afterAll = await listIntentObjects({ factSourceRoot: root, status: "all" });
    assert.equal(afterAll.value.items.length, 2);
  });
});

test("validateIntentBodyStructure 与 validateIntentFrontmatter 规则校验", () => {
  assert.equal(validateIntentBodyStructure("# 标题\n\n自由内容", "标题").ok, true);
  assert.equal(validateIntentBodyStructure("# 标题\n\n", "标题").ok, false);
  const fmOk = validateIntentFrontmatter({
    object_uid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    fact_type_key: "intent",
    title: "测试",
    created_at: "2026-12-17T00:00:00Z",
    status: "active",
    paths: ["src/a.js"],
  });
  assert.equal(fmOk.ok, true);
});

test("listOtherBranchIntents：只读透视其他本地分支上未合入当前工作区的正式意图", async () => {
  await withTemp("intent-v2-branches.", async (root) => {
    await execFileAsync("git", ["init", "-b", "main"], { cwd: root });
    await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: root });
    await execFileAsync("git", ["config", "user.name", "Test"], { cwd: root });
    await writeFile(join(root, "README.md"), "# base\n", "utf8");
    await execFileAsync("git", ["add", "."], { cwd: root });
    await execFileAsync("git", ["commit", "-m", "init"], { cwd: root });

    await execFileAsync("git", ["checkout", "-b", "feat/other-branch"], { cwd: root });
    const otherUid = "22222222-2222-4222-8222-222222222222";
    await mkdir(join(root, "ldvh-base", "intents"), { recursive: true });
    await writeFile(
      join(root, "ldvh-base", "intents", `intent-${otherUid}.md`),
      [
        "---",
        `object_uid: ${otherUid}`,
        "fact_type_key: intent",
        "title: 他分支实验意图",
        "status: parked",
        "priority: P1",
        "paths:",
        "  - src/experimental.py",
        "created_at: 2026-12-17T00:00:00Z",
        "---",
        "",
        "# 他分支实验意图",
        "",
        "仅存在于 feat/other-branch。",
        "",
      ].join("\n"),
      "utf8",
    );
    await execFileAsync("git", ["add", "."], { cwd: root });
    await execFileAsync("git", ["commit", "-m", "feat intent"], { cwd: root });

    await execFileAsync("git", ["checkout", "main"], { cwd: root });
    const other = await listOtherBranchIntents({ projectRoot: root, currentUids: [] });
    assert.equal(other.length, 1);
    assert.equal(other[0].object_uid, otherUid);
    assert.equal(other[0].branch_badge, "feat/other-branch");
    assert.equal(other[0].status, "parked");

    // 当前视图已有该 UID 时自动去重排除
    const deduped = await listOtherBranchIntents({ projectRoot: root, currentUids: [otherUid] });
    assert.equal(deduped.length, 0);
  });
});
