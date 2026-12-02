import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { renderRecallEvaluation, runRecallEvaluation } from "../lib/recall-evaluation.js";
import { buildRecallInjection } from "../lib/recall-injection.js";
import { recallByFilePaths } from "../lib/source-recall.js";

test("the same offline cases distinguish lexical matches, rendered hits, and labelled reads", async () => {
  const report = await runRecallEvaluation();
  const repeated = await runRecallEvaluation();
  assert.deepEqual(repeated, report);
  assert.equal(report.baseline, "built-in-v1");

  const [precise, rephrased, pureRead, restricted] = report.cases;
  assert.equal(precise.action.factHitCount, 3);
  assert.deepEqual(precise.action.injectedUids, precise.action.candidateUids);
  assert.equal(precise.path.shownCount, 2);
  assert.ok(precise.action.injectionUtf8Bytes > 0);
  assert.equal(precise.sectionReads.attemptedSectionReads, 3);
  assert.equal(precise.sectionReads.visibleTargetsWithCompleteSectionRead, 3);
  assert.equal(precise.sectionReads.observedAgentReadCount, null);
  for (const { sectionRead } of precise.targets) {
    assert.ok(sectionRead.returnedBodyUtf8Bytes < sectionRead.fullBodyUtf8Bytes);
    assert.equal(sectionRead.lineBasis, "file");
  }
  assert.equal(rephrased.targets[0].actionCandidate, "miss");
  assert.equal(rephrased.targets[0].sectionRead.status, "complete");
  assert.equal(pureRead.action.status, "baseline_only");
  assert.equal(pureRead.action.factHitCount, null);
  assert.equal(pureRead.targets[0].pathShown, true);
  assert.equal(restricted.action.factHitCount, 3);
  assert.equal(restricted.action.candidateUids.length, 1);
  assert.deepEqual(restricted.action.injectedUids, []);
  assert.equal(restricted.targets[1].actionCandidate, "omitted");
  assert.equal(restricted.path.candidateHitCount, 2);
  assert.equal(restricted.path.shownCount, 0);
  assert.equal(restricted.path.overBudget, true);
  assert.equal(restricted.targets[0].pathCandidate, null);
  assert.match(renderRecallEvaluation(report), /实际代理精读次数未知/);
});

test("custom labels compare against the real injection and disclose an unavailable section or target", async (t) => {
  const projectRoot = await mkdtemp(join(tmpdir(), "ldvh-recall-evaluation-test-"));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));
  const factSourceRoot = join(projectRoot, "ldvh-base", "norms");
  await mkdir(factSourceRoot, { recursive: true });
  const objectUid = "11111111-1111-4111-8111-111111111111";
  const actionPath = "src/scannable-target.ts";
  await writeFile(join(factSourceRoot, `norm-${objectUid}.md`), [
    "---", `object_uid: ${objectUid}`, "fact_type_key: norm", "status: active", "title: ScannableTarget",
    "direction_key: scannable-target", "created_at: 2026-01-01", "---", "# ScannableTarget", "",
    "## 方向定位与适用范围", `在 ${actionPath} 查阅。`, "## 核心规则体系", "保留原始文本。", "",
  ].join("\n"));
  const sample = {
    id: "custom", userText: "修改 ScannableTarget", budgetBytes: 4000, contextPaths: [actionPath],
    pathLookup: { paths: [actionPath] },
    targets: [
      { objectUid, factType: "norm", sections: ["## 核心规则体系", "不存在的节"] },
      { objectUid: "22222222-2222-4222-8222-222222222222", factType: "pitfall", sections: ["根因"] },
    ],
  };
  const evaluation = await runRecallEvaluation({ projectRoot, samples: [sample] });
  const [result] = evaluation.cases;
  const actual = await buildRecallInjection({ projectRoot, userText: sample.userText, budgetBytes: sample.budgetBytes, contextPaths: sample.contextPaths });
  const path = await recallByFilePaths({ root: projectRoot, ...sample.pathLookup });
  assert.equal(result.action.injectionUtf8Bytes, Buffer.byteLength(actual.text));
  assert.deepEqual(result.action.injectedUids, actual.result.render.renderedFactUids);
  assert.equal(result.path.injectionUtf8Bytes, Buffer.byteLength(path.text));
  assert.deepEqual(result.path.shownUids, path.matchedUids);
  assert.equal(result.targets[0].sectionRead.status, "missing_sections");
  assert.deepEqual(result.targets[0].sectionRead.matchedSections, ["核心规则体系"]);
  assert.deepEqual(result.targets[0].sectionRead.missingSections, ["不存在的节"]);
  assert.equal(result.targets[1].sectionRead.status, "unavailable");
  assert.equal(result.targets[1].actionCandidate, "unknown");
  assert.deepEqual(result.sectionReads, {
    declaredFactReads: 2, attemptedSectionReads: 1, visibleTargetsWithCompleteSectionRead: 0, observedAgentReadCount: null,
  });
  const withoutSections = await runRecallEvaluation({
    projectRoot,
    samples: [{ ...sample, targets: [{ objectUid, factType: "norm" }] }],
  });
  assert.equal(withoutSections.cases[0].input.targets[0].sections, null);
  assert.deepEqual(await runRecallEvaluation({ projectRoot, samples: [withoutSections.cases[0].input] }), withoutSections);
});
