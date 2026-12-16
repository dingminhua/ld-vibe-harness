import test from "node:test";
import assert from "node:assert/strict";
import { assessCommitRisk } from "../lib/review-risk.js";

test("review-risk：仅修改 test/、docs/ 与 ldvh-base/ 时不触发高风险提醒", () => {
  const res = assessCommitRisk({
    stagedPaths: [
      "test/auth-token.test.mjs",
      "docs/security-notes.md",
      "ldvh-base/norms/norm-123.md",
      "src/utils/format.js",
    ],
    diffLines: 40,
  });
  assert.equal(res.highRisk, false);
  assert.equal(res.codeFileCount, 1);
  assert.equal(res.reminder, "");
});

test("review-risk：命中敏感路径关键词时触发高风险静默复核建议", () => {
  const res = assessCommitRisk({
    stagedPaths: ["server/auth/token-refresh.js", "hooks/hook-engine.js"],
    diffLines: 30,
  });
  assert.equal(res.highRisk, true);
  assert.deepEqual(res.sensitiveFiles, ["server/auth/token-refresh.js", "hooks/hook-engine.js"]);
  assert.match(res.reminder, /ldvh-reviewer/);
});

test("review-risk：源码改动文件数 >= 8 或净行数 >= 300 时触发高风险提醒", () => {
  const manyFiles = assessCommitRisk({
    stagedPaths: Array.from({ length: 8 }, (_, i) => `lib/mod-${i}.js`),
    diffLines: 20,
  });
  assert.equal(manyFiles.highRisk, true);
  assert.match(manyFiles.reminder, /8 个源码\/配置路径/);

  const bigDiff = assessCommitRisk({
    stagedPaths: ["lib/core.js"],
    diffLines: 320,
  });
  assert.equal(bigDiff.highRisk, true);
  assert.match(bigDiff.reminder, /320 行/);
});
