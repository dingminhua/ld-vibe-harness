import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDataPathResolver } from "../lib/data-paths.js";
import {
  dismissInboxDraft,
  getInboxDraft,
  listInboxDrafts,
  proposeInboxDraft,
  takeInboxDraft,
} from "../lib/intent-inbox.js";

test("intent-inbox：新建、同标题去重、读取、忽略与认领取出闭环", async () => {
  const sandbox = await mkdtemp(join(tmpdir(), "ldvh-inbox-"));
  const dataPath = createDataPathResolver(sandbox);

  try {
    const tooLong = await proposeInboxDraft({
      dataPath,
      projectId: "proj-a",
      title: "a".repeat(51),
    });
    assert.equal(tooLong.ok, false);
    assert.equal(tooLong.error.code, "intent/title_too_long");

    const badPriority = await proposeInboxDraft({
      dataPath,
      projectId: "proj-a",
      title: "补充单测",
      priority: "P9",
    });
    assert.equal(badPriority.ok, false);
    assert.equal(badPriority.error.code, "intent/priority_invalid");

    const p1 = await proposeInboxDraft({
      dataPath,
      projectId: "proj-a",
      title: "网关重试单号隔离",
      priority: "P1",
      paths: ["gateway/retry.py", "gateway/retry.py"],
      body: "重预扣需生成新单号",
      sourceConversation: "conv-1",
    });
    assert.equal(p1.ok, true);
    assert.equal(p1.value.deduplicated, false);
    assert.deepEqual(p1.value.draft.paths, ["gateway/retry.py"]);

    // 同标题去重（大小写不敏感）
    const p1Dup = await proposeInboxDraft({
      dataPath,
      projectId: "proj-a",
      title: "  网关重试单号隔离 ",
    });
    assert.equal(p1Dup.ok, true);
    assert.equal(p1Dup.value.deduplicated, true);
    assert.equal(p1Dup.value.draft.draft_id, p1.value.draft.draft_id);

    const p2 = await proposeInboxDraft({
      dataPath,
      projectId: "proj-a",
      title: "清理旧配置",
    });
    assert.equal(p2.ok, true);

    const listed = await listInboxDrafts({ dataPath, projectId: "proj-a" });
    assert.equal(listed.length, 2);

    const fetched = await getInboxDraft({ dataPath, projectId: "proj-a", draftId: p1.value.draft.draft_id });
    assert.equal(fetched?.title, "网关重试单号隔离");

    const taken = await takeInboxDraft({ dataPath, projectId: "proj-a", draftId: p1.value.draft.draft_id });
    assert.equal(taken.ok, true);
    assert.equal(taken.value.draft.draft_id, p1.value.draft.draft_id);

    const dismissed = await dismissInboxDraft({ dataPath, projectId: "proj-a", draftId: p2.value.draft.draft_id });
    assert.equal(dismissed.ok, true);

    const remaining = await listInboxDrafts({ dataPath, projectId: "proj-a" });
    assert.equal(remaining.length, 0);

    const miss = await dismissInboxDraft({ dataPath, projectId: "proj-a", draftId: "non-existent" });
    assert.equal(miss.ok, false);
    assert.equal(miss.error.code, "intent/draft_not_found");
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});
