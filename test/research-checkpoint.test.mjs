import assert from "node:assert/strict";
import test from "node:test";
import { registerReportTools } from "../lib/report-tools.js";

function openRegistry() {
  const tools = new Map();
  const dispose = registerReportTools({
    tools: {
      register(descriptor) {
        tools.set(descriptor.name, descriptor);
        return () => tools.delete(descriptor.name);
      },
    },
  }, {
    dshHomePath() {
      assert.fail("Research session actions must not resolve a fact source");
    },
  });
  const descriptor = tools.get("ldvh_report_session");
  return {
    descriptor,
    dispose,
    call: async (args) => (await descriptor.execute(args, {})).envelope,
  };
}

const SOURCE = "https://example.com/cache#restart";
const QUOTE = "Cache survives exactly one restart.";
const CONFIRMED = {
  statement: "缓存保留一次重启",
  state: "confirmed",
  sub_question_key: "restart",
  evidence: { text: QUOTE, source: SOURCE, source_title: "Cache manual", anchor: "Restart" },
};

async function createSession(registry, options = {}) {
  const created = await registry.call({
    action: "create",
    question: "缓存在哪些条件下保留？",
    purpose: "确定缓存失效的时机",
    ...options,
  });
  assert.equal(created.outcome, "completed");
  return created.result.session_id;
}

test("export/restore carries open rounds and restores an identical converged bundle in a fresh registry", async () => {
  const original = openRegistry();
  const sessionId = await createSession(original, {
    sub_questions: ["restart", "deletion"],
    clarification_log: [{ question: "适用哪个版本？", answer: " 只看 v3。 ", answered_by: "human" }],
  });
  const firstRound = await original.call({
    action: "submit-round",
    session_id: sessionId,
    findings: [
      CONFIRMED,
      { statement: "适用性待核对", state: "uncertain", issue: { issue: "旧版本", reason: "未见旧手册" } },
      { statement: "尚缺对照文档", state: "gap", gap: { description: "旧版文档", priority: "low", blocked_scope: "v2" } },
    ],
  });
  assert.equal(firstRound.result.stop, false);
  assert.equal(firstRound.result.accepted, 3);
  const invalidRound = await original.call({
    action: "submit-round",
    session_id: sessionId,
    findings: [{ ...CONFIRMED, evidence: { ...CONFIRMED.evidence, source: "http-without-a-url" } }],
  });
  assert.equal(invalidRound.outcome, "rejected");
  assert.equal(invalidRound.result.consecutive_no_gain_rounds, 1);

  const exportArgs = { action: "export", session_id: sessionId };
  const exportValue = await original.descriptor.execute(exportArgs, {});
  assert.equal(exportValue.envelope.outcome, "completed");
  const [, checkpointBlock] = original.descriptor.output.render(exportArgs, exportValue);
  const checkpoint = JSON.parse(checkpointBlock.text);
  assert.deepEqual(checkpoint, exportValue.envelope.result.checkpoint);
  assert.equal(checkpoint.version, 1);
  assert.deepEqual(checkpoint.rounds[1], []);
  assert.deepEqual(checkpoint.urls, [{ ref: SOURCE, title: "Cache manual", summary: "" }]);
  original.dispose();

  const resumed = openRegistry();
  const lost = await resumed.call({ action: "state", session_id: sessionId });
  assert.equal(lost.outcome, "rejected");
  assert.match(lost.gaps[0], /action=restore/);
  const restored = await resumed.call({ action: "restore", checkpoint });
  assert.equal(restored.outcome, "completed");
  const resumedId = restored.result.session_id;
  assert.notEqual(resumedId, sessionId);
  assert.equal(restored.result.round_number, 2);
  assert.equal(restored.result.consecutive_no_gain_rounds, 1);
  assert.equal(restored.result.stopping_reason, null);
  assert.deepEqual(restored.result.counts, { confirmed: 1, uncertain: 1, gaps: 1, urls: 1 });
  const state = await resumed.call({ action: "state", session_id: resumedId });
  assert.deepEqual(state.result, restored.result);
  const premature = await resumed.call({ action: "finalize", session_id: resumedId });
  assert.equal(premature.outcome, "rejected");
  assert.match(premature.gaps[0], /session\/not_converged/);

  const finished = await resumed.call({
    action: "submit-round",
    session_id: resumedId,
    findings: [{
      ...CONFIRMED,
      statement: "显式删除时失效",
      sub_question_key: "deletion",
      evidence: { ...CONFIRMED.evidence, text: "  Explicit deletion invalidates it.  ", anchor: "Deletion" },
    }],
  });
  assert.equal(finished.result.reason, "sufficient");
  const firstBundle = await resumed.call({ action: "finalize", session_id: resumedId });
  assert.equal(firstBundle.outcome, "completed");
  const afterConvergence = await resumed.call({ action: "export", session_id: resumedId });
  resumed.dispose();

  const resumedAgain = openRegistry();
  const restoredAgain = await resumedAgain.call({
    action: "restore",
    checkpoint: JSON.parse(JSON.stringify(afterConvergence.result.checkpoint)),
  });
  assert.equal(restoredAgain.outcome, "completed");
  assert.equal(restoredAgain.result.stopping_reason, "sufficient");
  const finalId = restoredAgain.result.session_id;
  const secondBundle = await resumedAgain.call({ action: "finalize", session_id: finalId });
  assert.equal(secondBundle.outcome, "completed");
  assert.deepEqual(secondBundle.result, { ...firstBundle.result, session_id: finalId });
  assert.equal(secondBundle.result.confirmed[1].quotes[0].text, "  Explicit deletion invalidates it.  ");

  const body = `## 关键发现\n### 缓存保留一次重启\n[1] 「${QUOTE}」\n溯源：${SOURCE}（Restart）`;
  const auditArgs = { action: "audit-citation", body, confirmed: secondBundle.result.confirmed };
  assert.equal((await resumedAgain.call(auditArgs)).outcome, "completed");
  const mismatch = await resumedAgain.call({ ...auditArgs, body: body.replace("one", "two") });
  assert.equal(mismatch.outcome, "rejected");
  assert.match(mismatch.gaps.join("\n"), /not found in any evidence entry/);
  resumedAgain.dispose();
});

test("restore rejects unsupported versions, unverified shape, invalid sources and an invented convergence state", async () => {
  const registry = openRegistry();
  assert.ok(registry.descriptor.inputJsonSchema.properties.action.enum.includes("restore"));
  assert.ok(registry.descriptor.inputJsonSchema.properties.action.enum.includes("export"));
  const sessionId = await createSession(registry);
  await registry.call({ action: "submit-round", session_id: sessionId, findings: [CONFIRMED] });
  const exported = await registry.call({ action: "export", session_id: sessionId });
  const checkpoint = exported.result.checkpoint;
  const variants = [
    [(copy) => { copy.version = 2; }, "checkpoint/unsupported_format"],
    [(copy) => { copy.max_rounds = 5; }, "checkpoint/invalid_metadata"],
    [(copy) => { copy.state.stopping_reason = "no-gain"; }, "checkpoint/replay_mismatch"],
    [(copy) => { copy.rounds[0][0].evidence.text = " \n"; }, "checkpoint/invalid_evidence"],
    [(copy) => { copy.rounds[0][0].evidence.anchor = null; }, "checkpoint/invalid_evidence"],
    [(copy) => { copy.rounds[0].push(null); }, "checkpoint/invalid_evidence"],
    [(copy) => { copy.urls[0].ref = "https:///bad-source"; }, "checkpoint/invalid_source"],
    [(copy) => { copy.urls.push(copy.urls[0]); }, "checkpoint/invalid_source"],
    [(copy) => { copy.urls = []; }, "checkpoint/unregistered_source"],
    [(copy) => { copy.clarification_log = [null]; }, "checkpoint/invalid_clarification"],
    [(copy) => { copy.audit_result = { passed: true }; }, "checkpoint/replay_mismatch"],
  ];
  for (const [mutate, expected] of variants) {
    const copy = structuredClone(checkpoint);
    mutate(copy);
    const restored = await registry.call({ action: "restore", checkpoint: copy });
    assert.equal(restored.outcome, "invalid_request", JSON.stringify(restored));
    assert.equal(restored.result, null);
    assert.ok(restored.gaps[0].startsWith(expected), restored.gaps[0]);
  }
  assert.equal((await registry.call({ action: "restore" })).outcome, "invalid_request");
  assert.deepEqual((await registry.call({ action: "export", session_id: sessionId })).result.checkpoint, checkpoint);
  registry.dispose();
});
