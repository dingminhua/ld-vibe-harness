import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
import { createDataPathResolver } from "../lib/data-paths.js";
import { ensureRegistrationCarrier, registerProject } from "../lib/governed-projects.js";
import { createAntigravityHostSeams, createHostSeams } from "../lib/host-seams.js";
import {
  buildResearchFingerprintTask,
  composeConsultQuestion,
  composeResearchDispatchTemplate,
} from "../lib/research-consult.js";
import { executeResearchConsult } from "../lib/research-consult-tools.js";
import { executeReviewAsk } from "../lib/review-ask-tool.js";
import { recordReviewAskDecision, reviewAskFingerprint } from "../lib/review-ask.js";

async function setupGovernedSandbox(prefix = "ldvh-rc-") {
  const sandbox = await mkdtemp(join(tmpdir(), prefix));
  const dataDir = join(sandbox, "data");
  const repoDir = join(sandbox, "repo");
  await mkdir(join(repoDir, "ldvh-base", "pitfalls"), { recursive: true });
  await mkdir(join(repoDir, "ldvh-base", "reports"), { recursive: true });
  await mkdir(join(repoDir, "ldvh-base", "norms"), { recursive: true });
  await execFileAsync("git", ["init"], { cwd: repoDir });
  const dataPath = createDataPathResolver(dataDir);
  await ensureRegistrationCarrier(dataPath);
  await registerProject(dataPath, {
    path: repoDir,
    id: "rc-repo",
    name: "RC Repo",
  });
  return { sandbox, dataDir, repoDir, dataPath };
}

test("composeConsultQuestion 四形态精确输出与空白尾标点归一化", () => {
  assert.equal(
    composeConsultQuestion({ need: "查 Node 22 原生 fetch 超时行为？\n" }).question,
    "LDVH 联网调查 - 是否联网查证：查 Node 22 原生 fetch 超时行为？",
  );
  assert.equal(
    composeConsultQuestion({ need: "查 fetch 超时", purpose: "决定重试策略。" }).question,
    "LDVH 联网调查 - 是否联网查证：查 fetch 超时？（用途：决定重试策略）",
  );
  assert.equal(
    composeConsultQuestion({ need: "查 fetch 超时", scope: "Node 22.15+；" }).question,
    "LDVH 联网调查 - 是否联网查证：查 fetch 超时？（范围：Node 22.15+）",
  );
  assert.equal(
    composeConsultQuestion({ need: "查 fetch 超时", purpose: "决定重试策略", scope: "Node 22.15+" }).question,
    "LDVH 联网调查 - 是否联网查证：查 fetch 超时？（用途：决定重试策略；范围：Node 22.15+）",
  );
});

test("composeResearchDispatchTemplate 改为主控亲自执行完整调研工序指引", () => {
  const prompt = composeResearchDispatchTemplate({
    need: "查 WebSocket 心跳参数",
    purpose: "避免长连接静默断线",
    scope: "ws v8",
    subQuestions: ["ping/pong 超时默认值"],
    keywords: ["ws", "heartbeat"],
  });
  assert.match(prompt, /主控亲自执行完整调研工序/);
  assert.match(prompt, /ldvh_report_session/);
  assert.match(prompt, /confirmed \/ uncertain \/ gap/);
  assert.doesNotMatch(prompt, /零上下文调研子代理/);
  assert.doesNotMatch(prompt, /不要改仓库/);
  assert.doesNotMatch(prompt, /交还主控/);
});

test("human_requested=true：不受开关限制免请示进入主控调研，强命中先阻断、internal_gap 放行、内部不可读返回 partial", async () => {
  const { sandbox, repoDir, dataPath } = await setupGovernedSandbox("ldvh-rc-human-");
  try {
    const exec = { agent: { session: { header: { id: "s-human", cwd: repoDir } } } };
    const seam = createAntigravityHostSeams({ dshHomePath: dataPath });
    const depsOff = {
      dshHomePath: dataPath,
      hostSeams: seam,
      getReviewAskSettings: () => ({ researchConsult: false, researchConsultKnown: true }),
    };

    const direct = await executeResearchConsult(
      { need: "查 Antigravity MCP 超时机制", purpose: "调优重连", scope: "2026-12", human_requested: true },
      exec,
      depsOff,
    );
    assert.equal(direct.outcome, "completed");
    assert.equal(direct.result.point, "research");
    assert.equal(direct.result.human_requested, true);
    assert.equal(direct.result.switch_enabled, null);
    assert.equal(direct.result.asked, false);
    assert.equal(direct.result.decision, "research");
    assert.equal(direct.result.consult_required, true);
    assert.match(direct.result.research_template?.prompt ?? "", /主控亲自执行完整调研工序/);
    assert.ok(!direct.sources.some((s) => s.path === "userQuestions"), "human_requested=true 不得记录 userQuestions 来源");

    // 写入一条强命中 Pitfall（含稀有检索词 qzxv9981）
    await writeFile(
      join(repoDir, "ldvh-base", "pitfalls", "pitfall-11111111-1111-4111-8111-111111111111.md"),
      `---\ntype: pitfall\nuid: 11111111-1111-4111-8111-111111111111\ntitle: qzxv9981 已有经验\nstatus: active\nscope: ${repoDir}\ncreated_at: 2026-12-01T00:00:00Z\nchangelog: []\n---\n\n# qzxv9981 已有经验\n\n## 症状\nqzxv9981 超时\n`,
      "utf8",
    );

    const hitStop = await executeResearchConsult(
      { need: "查 qzxv9981", human_requested: true },
      exec,
      depsOff,
    );
    assert.equal(hitStop.outcome, "completed");
    assert.equal(hitStop.result.internal_found, true);
    assert.equal(hitStop.result.decision, null);
    assert.match(hitStop.follow_up.join("\n"), /human_requested: true/);

    const hitBypass = await executeResearchConsult(
      { need: "查 qzxv9981", human_requested: true, internal_gap: "已有 qzxv9981 旧记录但缺新版参数" },
      exec,
      depsOff,
    );
    assert.equal(hitBypass.outcome, "completed");
    assert.equal(hitBypass.result.decision, "research");
    assert.equal(hitBypass.result.human_requested, true);

    // 内部事实源不可读（ldvh-base/ 缺失）时按 partial + passed=false
    await rm(join(repoDir, "ldvh-base"), { recursive: true, force: true });
    const unread = await executeResearchConsult(
      { need: "查全新主题 zyxw8877", human_requested: true },
      exec,
      depsOff,
    );
    assert.equal(unread.outcome, "partial");
    assert.equal(unread.verification.passed, false);
    assert.equal(unread.result.decision, "research");
    assert.match(unread.gaps.join("\n"), /内部事实源不可读/);
  } finally {
    await rm(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("参数交叉闭集与互斥校验：拒绝第三处 self-review、前两处 research/human_requested、互斥参数", async () => {
  const exec = { agent: { session: { header: { id: "s-check", cwd: "/repo" } } } };
  const badResearchSelf = await executeReviewAsk(
    { point: "research", need: "查某个问题", record_decision: "self-review" },
    exec,
    {},
  );
  assert.equal(badResearchSelf.outcome, "rejected");

  const badMutex = await executeReviewAsk(
    { point: "research", need: "查某个问题", human_requested: true, record_decision: "research" },
    exec,
    {},
  );
  assert.equal(badMutex.outcome, "rejected");

  const badPreResearch = await executeReviewAsk(
    { point: "pre-action", candidate_summary: "修改某文件", record_decision: "research" },
    exec,
    {},
  );
  assert.equal(badPreResearch.outcome, "rejected");

  const badPreHumanReq = await executeReviewAsk(
    { point: "pre-action", candidate_summary: "修改某文件", human_requested: false },
    exec,
    {},
  );
  assert.equal(badPreHumanReq.outcome, "rejected");

  const directInvalid = await executeResearchConsult(
    { need: "查某个问题", record_decision: "self-review" },
    exec,
    {},
  );
  assert.equal(directInvalid.outcome, "invalid_request");
});

test("Antigravity 非阻塞接缝端到端：二选一、跳过强命中早退留痕、复用与写盘失败不残留弹窗", async () => {
  const { sandbox, repoDir, dataPath } = await setupGovernedSandbox("ldvh-rc-agy-");
  try {
    const exec = { agent: { session: { header: { id: "s-agy", cwd: repoDir } } } };
    const seam = createAntigravityHostSeams({ dshHomePath: dataPath });
    const deps = {
      dshHomePath: dataPath,
      hostSeams: seam,
      getReviewAskSettings: () => ({ researchConsult: true, researchConsultKnown: true }),
    };

    const pending = await executeReviewAsk(
      { point: "research", need: "查 Zod v4 变更", purpose: "决定校验写法", scope: "v4.0" },
      exec,
      deps,
    );
    assert.equal(pending.operation_key, "review-ask");
    assert.equal(pending.outcome, "partial");
    assert.equal(pending.result.point, "research");
    assert.equal(pending.result.needs_ask_question, true);
    assert.equal(pending.result.question, "LDVH 联网调查 - 是否联网查证：查 Zod v4 变更？（用途：决定校验写法；范围：v4.0）");
    assert.deepEqual(pending.result.options, ["联网调查", "不调查"]);
    assert.ok(!pending.gaps.some((g) => g.includes("未取得答复")), "待调用 ask_question 时不得塞入未取得答复 gap");

    // 即使写入一条强命中 Pitfall，带 record_decision 显式留痕也不应被强命中早退拦住
    await writeFile(
      join(repoDir, "ldvh-base", "pitfalls", "pitfall-22222222-2222-4222-8222-222222222222.md"),
      `---\ntype: pitfall\nuid: 22222222-2222-4222-8222-222222222222\ntitle: Zod v4 变更记录\nstatus: active\nscope: ${repoDir}\ncreated_at: 2026-12-01T00:00:00Z\nchangelog: []\n---\n\n# Zod v4 变更记录\n\n## 症状\nZod v4\n`,
      "utf8",
    );

    const recorded = await executeReviewAsk(
      {
        point: "research",
        need: "查 Zod v4 变更",
        purpose: "决定校验写法",
        scope: "v4.0",
        record_decision: "research",
      },
      exec,
      deps,
    );
    assert.equal(recorded.outcome, "completed");
    assert.equal(recorded.result.decision, "research");
    assert.equal(recorded.result.asked, true);
    assert.equal(recorded.result.needs_ask_question, undefined);
    assert.ok(recorded.result.recorded_at);
    assert.match(recorded.result.research_template?.prompt ?? "", /主控亲自执行完整调研工序/);

    // 第三次同参数调用命中同一指纹并复用为 decision="research"
    const reused = await executeResearchConsult(
      { need: "查 Zod v4 变更", purpose: "决定校验写法", scope: "v4.0", internal_gap: "仍需最新细节" },
      exec,
      deps,
    );
    assert.equal(reused.outcome, "completed");
    assert.equal(reused.result.reused, true);
    assert.equal(reused.result.decision, "research");

    // 写盘失败时：记录 recordError 但不得残留 needs_ask_question=true
    const failingDeps = {
      ...deps,
      hostSeams: {
        ...seam,
        recordReviewAskDecision: async () => ({
          ok: false,
          error: { code: "review-ask/io_error", message: "simulated failure" },
        }),
      },
    };
    const recFailed = await executeResearchConsult(
      { need: "查写盘失败容错", record_decision: "skip" },
      exec,
      failingDeps,
    );
    assert.equal(recFailed.outcome, "completed");
    assert.equal(recFailed.result.decision, "skip");
    assert.equal(recFailed.result.needs_ask_question, undefined);
    assert.match(recFailed.gaps.join("\n"), /simulated failure/);
  } finally {
    await rm(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("DSH 同步阻塞接缝：二选一标签、purpose 透传、历史脏 self-review 不误复用为 skip", async () => {
  const { sandbox, repoDir, dataPath } = await setupGovernedSandbox("ldvh-rc-dsh-");
  try {
    const exec = { agent: { session: { header: { id: "s-dsh", cwd: repoDir } } } };
    const capturedRequests = [];
    const seam = createHostSeams();
    seam.install(
      {
        get: (name) => (name === "userQuestions"
          ? {
            ask: async (request) => {
              capturedRequests.push(request);
              return { answers: [{ id: "ldvh-research-consult", selected: "不调查" }] };
            },
          }
          : undefined),
      },
      { dshHomePath: dataPath },
    );
    const deps = {
      dshHomePath: dataPath,
      hostSeams: seam,
      getReviewAskSettings: () => ({ researchConsult: true, researchConsultKnown: true }),
    };

    // 预先写入一条历史遗留的 self-review 脏记录
    const dirtyNeed = "历史脏值测试";
    const dirtyFp = reviewAskFingerprint({
      point: "research",
      task: buildResearchFingerprintTask({ need: dirtyNeed, purpose: "测试防误复用" }),
      scope: `session:s-dsh|cwd:${repoDir}`,
    });
    await recordReviewAskDecision(dataPath, {
      fingerprint: dirtyFp,
      point: "research",
      answer: "self-review",
      task: buildResearchFingerprintTask({ need: dirtyNeed, purpose: "测试防误复用" }),
    });

    const res = await executeResearchConsult(
      { need: dirtyNeed, purpose: "测试防误复用" },
      exec,
      deps,
    );
    assert.equal(res.outcome, "completed");
    assert.equal(res.result.reused, false, "历史脏 self-review 不得被误复用为 skip");
    assert.equal(res.result.decision, "skip");
    assert.equal(capturedRequests.length, 1);
    assert.equal(capturedRequests[0].questions[0].question, "LDVH 联网调查 - 是否联网查证：历史脏值测试？（用途：测试防误复用）");
    assert.deepEqual(
      capturedRequests[0].questions[0].options.map((o) => o.label),
      ["联网调查", "不调查"],
    );
  } finally {
    await rm(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
