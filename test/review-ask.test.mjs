import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  COMPLEXITY_CRITERIA,
  GATE_POINT_EXCLUSIONS,
  REVIEW_ASK_ANSWERS,
  REVIEW_ASK_POINTS,
  askEnabledFor,
  composeReviewAsk,
  findReviewAskDecision,
  recordReviewAskDecision,
  resolveReviewAskSettings,
  reviewAskFingerprint,
  reviewAskMode,
  silentRunNotice,
} from "../lib/review-ask.js";
import { selfReviewDispatchTemplate } from "../lib/review-dispatch-template.js";

const CONCLUSION = "A 与 B 均已改完，全量测试通过";

test("resolveReviewAskSettings：仅认收口前开关与静默/倒计时键，静默忽略历史旧键且缺省按关", () => {
  const off = resolveReviewAskSettings({ postWorkReviewAskEnabled: false });
  assert.equal(off.postWork, false);
  assert.equal(off.postWorkKnown, true);
  assert.equal(off.silentRun, false);
  assert.equal(off.silentRunKnown, false);

  const on = resolveReviewAskSettings({ postWorkReviewAskEnabled: true, reviewAskSilentRunEnabled: true });
  assert.equal(on.postWork, true);
  assert.equal(on.postWorkKnown, true);
  assert.equal(on.silentRun, true);
  assert.equal(on.silentRunKnown, true);
  assert.equal(resolveReviewAskSettings({ postWorkReviewAskEnabled: { get: () => true } }).postWork, true);

  const none = resolveReviewAskSettings({});
  assert.equal(none.postWork, false);
  assert.equal(none.postWorkKnown, false, "配置面取不到时不得假装是 Human 关掉的");
  assert.equal(resolveReviewAskSettings(null).postWork, false);

  // 回归：旧配置残余 preActionReviewAskEnabled / researchConsultAskEnabled 须静默忽略不报错
  const legacy = resolveReviewAskSettings({
    preActionReviewAskEnabled: true,
    researchConsultAskEnabled: true,
    postWorkReviewAskEnabled: false,
  });
  assert.equal(legacy.postWork, false);
  assert.equal(legacy.postWorkKnown, true);
  assert.equal(legacy.preAction, undefined);
  assert.equal(legacy.researchConsult, undefined);
  const legacyWithPostOn = resolveReviewAskSettings({
    preActionReviewAskEnabled: false,
    researchConsultAskEnabled: true,
    postWorkReviewAskEnabled: true,
  });
  assert.equal(legacyWithPostOn.postWork, true);
});

test("review-ask：倒计时已接上实现，缺省为关", async () => {
  const { DEFAULT_PLUGIN_SETTINGS } = await import("../lib/data-paths.js");
  assert.equal(DEFAULT_PLUGIN_SETTINGS.reviewAskTimeoutEnabled, false);
  assert.equal(DEFAULT_PLUGIN_SETTINGS.reviewAskTimeoutSeconds, 30);
  const settings = resolveReviewAskSettings({ reviewAskTimeoutEnabled: true, reviewAskTimeoutSeconds: 30 });
  assert.equal(settings.timeoutEnabled, true);
  assert.equal(settings.timeoutSeconds, 30);
  assert.equal(resolveReviewAskSettings({}).timeoutEnabled, false, "缺省须为关");
});

test("askEnabledFor：仅认 post-work，其余位置一律 false（不猜）", () => {
  const settings = { postWork: true };
  assert.equal(askEnabledFor(settings, REVIEW_ASK_POINTS.POST_WORK), true);
  assert.equal(askEnabledFor(settings, "pre-action"), false);
  assert.equal(askEnabledFor(settings, "research"), false);
  assert.equal(askEnabledFor(settings, "something-else"), false);
  assert.equal(askEnabledFor(null, REVIEW_ASK_POINTS.POST_WORK), false);
});

test("COMPLEXITY_CRITERIA：每条都带规范出处，不新增判据", () => {
  assert.ok(Array.isArray(COMPLEXITY_CRITERIA) && COMPLEXITY_CRITERIA.length > 0);
  for (const item of COMPLEXITY_CRITERIA) {
    assert.equal(typeof item.key, "string");
    assert.equal(typeof item.label, "string");
    assert.match(item.source, /^gate-consult-system-foundation 的 complex-task 条目/, `${item.key} 的出处须回指载体的 complex-task 条目，实际 ${item.source}`);
  }
});

test("GATE_POINT_EXCLUSIONS：三类都有承接面、出处与反向边界，且属 32 号不属 04 号", () => {
  assert.ok(Array.isArray(GATE_POINT_EXCLUSIONS) && GATE_POINT_EXCLUSIONS.length === 3,
    "点位排除恰为三类（32 §4.2），不得就地增删——增删属 Human 决定");
  for (const item of GATE_POINT_EXCLUSIONS) {
    for (const field of ["key", "label", "carried", "source", "notExcluded"]) {
      assert.equal(typeof item[field], "string", `${item.key} 缺 ${field}`);
      assert.ok(item[field].trim().length > 0, `${item.key} 的 ${field} 不得为空`);
    }
    assert.match(item.source, /^gate-consult-system-foundation 的 point-exclusions 条目（第 [1-3] 类）$/, `${item.key} 的出处须回指载体的 point-exclusions 条目，实际 ${item.source}`);
    assert.match(item.carried, /\S+ 的 [a-z][a-z-]+(?:／[a-z][a-z-]+)* 条目/, `${item.key} 的承接面须点名承接它的载体条目，不得只写机制名`);
    assert.doesNotMatch(item.carried, /§|specs\//, `${item.key} 的承接面不得再引规范章节号（运行期规则只来自载体）`);
  }
});

test("点位排除与判据清单必须是两份数据、不得合并（32 §19 第 5 项）", () => {
  const criteriaKeys = new Set(COMPLEXITY_CRITERIA.map((i) => i.key));
  for (const item of GATE_POINT_EXCLUSIONS) {
    assert.ok(!criteriaKeys.has(item.key), `${item.key} 不得进 COMPLEXITY_CRITERIA：那是复杂任务判据的编译产物`);
  }
  for (const item of COMPLEXITY_CRITERIA) {
    assert.doesNotMatch(item.label, /调研取证与报告|受控提交与推送|既有事实对象的操作|逐条转承/,
      `04 侧判据「${item.key}」不得内嵌 32 侧点位排除的条目`);
    assert.doesNotMatch(item.source, /point-exclusions/, `复杂任务判据「${item.key}」的出处不得指向点位排除条目`);
  }
});

test("GATE_POINT_EXCLUSIONS：类别名与承接条目须能在载体原文逐条找到", async () => {
  const { readFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const carriersDir = join(import.meta.dirname, "..", "plugin-specs");
  const pointExclusions = join(carriersDir, "gate-consult-system-foundation.yaml");
  let gateCarrier;
  try {
    gateCarrier = await readFile(pointExclusions, "utf8");
  } catch {
    assert.fail("载体不可读：plugin-specs/gate-consult-system-foundation.yaml（运行期来源缺失时须如实失败，不得静默通过）");
  }
  const drifted = [];
  const entryIdsOf = (text) => new Set([...text.matchAll(/^\s+- id: ([a-z][a-z0-9-]*)$/gm)].map((match) => match[1]));
  const categoryPhrase = {
    "pure-research": "止于取得证据并形成调研结论",
    "pure-commit": "只是把已经形成的改动按提交契约落盘并推送",
    "pure-controlled-object-op": "只是对既有事实对象做状态转换、补充记录、勘误级更新或受控退休",
  };
  for (const item of GATE_POINT_EXCLUSIONS) {
    const phrase = categoryPhrase[item.key];
    if (phrase === undefined) drifted.push(`${item.key}: 测试未登记该类的载体判据语句（新增类别须同时补测试，不得静默跳过）`);
    else if (!gateCarrier.includes(phrase)) drifted.push(`${item.key}: 载体判据语句「${phrase}」不在 point-exclusions 载体里`);
    const carriedRefs = [...item.carried.matchAll(/([a-z][a-z0-9-]*) 的 ([a-z][a-z0-9-]*(?:／[a-z][a-z0-9-]*)*) 条目/g)];
    if (carriedRefs.length === 0) {
      drifted.push(`${item.key}: 承接面没有点名任何载体条目`);
      continue;
    }
    for (const [, carrierKey, ids] of carriedRefs) {
      let text;
      try {
        text = await readFile(join(carriersDir, `${carrierKey}.yaml`), "utf8");
      } catch {
        drifted.push(`${item.key}: 承接面点名的载体 ${carrierKey} 不可读`);
        continue;
      }
      const known = entryIdsOf(text);
      for (const id of ids.split("／")) {
        if (!known.has(id)) drifted.push(`${item.key}: 承接面点名的条目 ${carrierKey}/${id} 不存在`);
      }
    }
  }
  assert.deepEqual(drifted, [], `点位排除常量与载体原文漂移（禁第二规则源）：\n${drifted.join("\n")}`);
});

test("载体清理与收敛：仅保留 before-closing-entry 与收口前题面/三选一标签，不含已撤除功能", async () => {
  const { readFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const carrier = await readFile(join(import.meta.dirname, "..", "plugin-specs", "gate-consult-system-foundation.yaml"), "utf8");
  const beforeClosing = carrier.slice(
    carrier.indexOf("- id: before-closing-entry"),
    carrier.indexOf("- id: point-exclusions"),
  );
  assert.ok(beforeClosing.includes("结论摘要"), "收口前条目须写明结论摘要闸");
  assert.match(beforeClosing, /200\s*(?:字符|字)/, "须写明 200 字上限");
  assert.match(beforeClosing, /拒绝/, "缺/超长须被机械拒绝");
  const questionForm = carrier.slice(carrier.indexOf("- id: question-form"), carrier.indexOf("- id: not-in-question"));
  assert.match(questionForm, /LDVH 收口前把关 - 是否复核结果：<任务>？（结论：<结论摘要>）/, "收口前题面措辞须在 question-form 条目钉住");
  assert.match(questionForm, /代理复核／主控自查／直接推进/, "收口前三选一标签须在 question-form 条目钉住");
  assert.doesNotMatch(carrier, /LDVH 行动前把关|LDVH 联网调查|主控自审|主控自调查|先不查|before-action-entry|research-entry|researchConsultAskEnabled|preActionReviewAskEnabled/, "运行期载体不得残留已移除的行动前与联网调查条目");
});

test("工具描述：点位排除的每个 label **全文**须出现在 ldvh_review_ask 的 summary 里", async () => {
  const { REVIEW_ASK_OPERATION } = await import("../lib/review-ask-tool.js");
  const summary = REVIEW_ASK_OPERATION.summary;
  const missing = GATE_POINT_EXCLUSIONS
    .filter((item) => !summary.includes(item.label))
    .map((item) => item.key);
  assert.deepEqual(
    missing, [],
    `工具描述缺下列类别的 label 全文（模型会把这类工作判错）：${missing.join(", ")}`,
  );
});

test("工具描述与载体：严禁再要求向 Human 输出「点位排除：…」机器拼接行", async () => {
  const { readFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { REVIEW_ASK_OPERATION } = await import("../lib/review-ask-tool.js");
  const carrier = await readFile(join(import.meta.dirname, "..", "plugin-specs", "gate-consult-system-foundation.yaml"), "utf8");
  for (const [name, text] of [["ldvh_review_ask.summary", REVIEW_ASK_OPERATION.summary], ["gate-consult-system-foundation.yaml", carrier]]) {
    assert.doesNotMatch(text, /不写这行按未请示处理|未写这一行，按未请示处理/, `${name} 不得保留强制输出机器拼接行的惩罚条款`);
    assert.doesNotMatch(text, /在交付说明里写一行「点位排除/, `${name} 不得要求在交付说明中写点位排除固定格式行`);
    assert.match(text, /不得在给 Human 的回复里输出|不在给 Human 的回复里附加/, `${name} 须明确禁止将点位排除内部术语行输出给 Human`);
  }
});

test("工具参数说明：钉住收口前唯一点位、不暂停边界，且无行动前/联网调查旧口径", async () => {
  const { readFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const lib = join(import.meta.dirname, "..", "lib");
  const tool = await readFile(join(lib, "review-ask-tool.js"), "utf8");
  const failures = [];
  const pointDesc = /point: \{[^}]*?description: "([^"]*)"/s.exec(tool)?.[1] ?? "";
  if (!/post-work/.test(pointDesc)) failures.push("point 参数 description 须钉住 post-work");
  if (/pre-action|行动前把关|联网调查/.test(pointDesc)) failures.push("point 参数 description 残留已删除点位");
  if (/向 Human 报告并等待/.test(tool)) failures.push("review-ask-tool.js 仍出现「向 Human 报告并等待」（32 §3.4 明禁暂停）");
  if (!/不放行也不暂停|也不得据此暂停/.test(tool)) failures.push("review-ask-tool.js 未写明未取得答复「不暂停」这一边界");
  assert.deepEqual(failures, [], `工具描述核对未通过：\n${failures.join("\n")}`);
});

test("reviewAskFingerprint：同输入同指纹、异输入异指纹、位置与结论摘要参与指纹", () => {
  const post = { point: "post-work", conclusion_summary: CONCLUSION, task: "收口", scope: "plugin/lib" };
  assert.equal(reviewAskFingerprint(post), reviewAskFingerprint({ ...post }), "同一件事重试须得到同一指纹（否则重试必重问）");
  assert.notEqual(reviewAskFingerprint(post), reviewAskFingerprint({ ...post, task: "收口2" }), "描述变了就是另一件事");
  assert.notEqual(reviewAskFingerprint(post), reviewAskFingerprint({ point: "post-work" }), "缺字段不得与有字段撞指纹");
  assert.notEqual(reviewAskFingerprint(post), reviewAskFingerprint({ ...post, conclusion_summary: "换了结论" }), "收口前结论摘要变了也须重新请示");
  assert.match(reviewAskFingerprint(post), /^[a-f0-9]{64}$/);
});

test("composeReviewAsk：按收口前题面格式输出，规整换行并防双标点且不出现判据", () => {
  const post = composeReviewAsk({ point: REVIEW_ASK_POINTS.POST_WORK, task: "重构召回注入", conclusion_summary: CONCLUSION });
  assert.equal(post.question, `LDVH 收口前把关 - 是否复核结果：重构召回注入？（结论：${CONCLUSION}）`);
  assert.ok(post.question.length <= 100, `标题须有界（实际 ${post.question.length}）`);
  assert.doesNotMatch(post.question, /specs\//, "标题区不得出现规范指针");
  assert.doesNotMatch(post.question, /判据/, "判据不得进入标题");
  assert.doesNotMatch(post.question, /§6\.1/, "规范条目号不得进入标题");
  assert.equal(post.detail, undefined, "卡片不得带 detail 块——选项已说明后果");
  assert.ok(!("detail" in post), "detail 键须整个不存在，不得传空串");

  assert.match(composeReviewAsk({ point: REVIEW_ASK_POINTS.POST_WORK }).question, /LDVH 收口前把关 - 是否复核结果：当次任务？/);
  assert.match(composeReviewAsk({ point: REVIEW_ASK_POINTS.POST_WORK }).question, /（结论：/);

  const multiline = composeReviewAsk({
    point: REVIEW_ASK_POINTS.POST_WORK,
    task: "改钩子",
    conclusion_summary: "已改 A。\n已验证 B；",
  });
  assert.equal(multiline.question, "LDVH 收口前把关 - 是否复核结果：改钩子？（结论：已改 A。 已验证 B）");

  const punctOnly = composeReviewAsk({
    point: REVIEW_ASK_POINTS.POST_WORK,
    task: "边界",
    conclusion_summary: "。",
  });
  assert.equal(punctOnly.question, "LDVH 收口前把关 - 是否复核结果：边界？（结论：。）");
});

test("composeReviewAsk：任务描述过长时截断，不让标题挤成多行", () => {
  const longTask = "为「行动后复核」的触发判据定方向：规范里没有正面准入判据，只有排除项；此前一直靠私下推定".repeat(3);
  const out = composeReviewAsk({ point: REVIEW_ASK_POINTS.POST_WORK, task: longTask });
  assert.ok(out.question.length <= 100, `标题须有界（实际 ${out.question.length}）`);
  assert.match(out.question, /…/, "超长须以省略号收尾，不得静默截断");
});

test("开关只认布尔真值：非布尔一律按关（不确定就当关）", () => {
  for (const value of ["false", "true", 0, 1, "", "yes", {}, []]) {
    const r = resolveReviewAskSettings({ postWorkReviewAskEnabled: value });
    assert.equal(r.postWork, false, `${JSON.stringify(value)} 不得被当作开启`);
    assert.equal(r.postWorkKnown, true, "非空值仍算「读到了」，只是判为关");
  }
  assert.equal(resolveReviewAskSettings({ postWorkReviewAskEnabled: true }).postWork, true);
  assert.equal(resolveReviewAskSettings({ postWorkReviewAskEnabled: false }).postWork, false);
  for (const value of [undefined, null]) {
    const r = resolveReviewAskSettings({ postWorkReviewAskEnabled: value });
    assert.equal(r.postWork, false);
    assert.equal(r.postWorkKnown, false, "缺省须报 unknown，不得假装 Human 关掉了");
  }
});

async function withHome(fn) {
  const dir = await mkdtemp(join(tmpdir(), "ldvh-review-ask-"));
  try {
    return await fn((...parts) => join(dir, ...parts));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("载体：ENOENT 是合法初态（未问过），写入后可按指纹读回", async () => {
  await withHome(async (home) => {
    const fp = reviewAskFingerprint({ point: "post-work", conclusion_summary: CONCLUSION, task: "x" });
    const before = await findReviewAskDecision(home, fp);
    assert.equal(before.ok, true);
    assert.equal(before.value, null, "从未问过 → null（调用方据此才提请）");

    const wrote = await recordReviewAskDecision(home, {
      fingerprint: fp,
      point: "post-work",
      conclusion_summary: CONCLUSION,
      answer: REVIEW_ASK_ANSWERS.SKIP,
      task: "x",
    });
    assert.equal(wrote.ok, true);

    const after = await findReviewAskDecision(home, fp);
    assert.equal(after.ok, true);
    assert.equal(after.value.answer, "skip", "skip 是明确答复，不是未决策");
    assert.equal(after.value.point, "post-work");
  });
});

test("载体：self-review 是合法答复值，按 post-work 点位留痕", async () => {
  await withHome(async (home) => {
    const fp = reviewAskFingerprint({ point: "post-work", conclusion_summary: CONCLUSION, task: "z" });
    const rec = await recordReviewAskDecision(home, {
      fingerprint: fp,
      point: "post-work",
      conclusion_summary: CONCLUSION,
      answer: REVIEW_ASK_ANSWERS.SELF,
      task: "z",
    });
    assert.equal(rec.ok, true);
    assert.equal(rec.value.answer, "self-review");
    const found = await findReviewAskDecision(home, fp);
    assert.equal(found.value.answer, "self-review");
  });
});

test("selfReviewDispatchTemplate：自查不称「独立」，带实做与交付硬要求", () => {
  const post = selfReviewDispatchTemplate(REVIEW_ASK_POINTS.POST_WORK, { task: "迁移" });
  assert.equal(post.kind, "post-work-self-review");
  assert.match(post.prompt, /主控自查/);
  assert.doesNotMatch(post.prompt, /你是一位独立复核者/);
  assert.match(post.prompt, /实做一遍/);
  assert.match(post.prompt, /逐条写出核对了什么/);
  assert.match(post.prompt, /不得称为「独立复核结论」/);
  const unknown = selfReviewDispatchTemplate("pre-action", { task: "x" });
  assert.equal(unknown.kind, "unknown");
  assert.equal(unknown.prompt, "");
});

test("载体：空答复与非法闭集一律拒绝写入（未决策不得写成决定）", async () => {
  await withHome(async (home) => {
    const fp = reviewAskFingerprint({ point: "post-work", task: "y" });
    const empty = await recordReviewAskDecision(home, { fingerprint: fp, point: "post-work", answer: "" });
    assert.equal(empty.ok, false, "空答复是「未决策」，写成记录会让下次误以为问过了");

    const bogus = await recordReviewAskDecision(home, { fingerprint: fp, point: "post-work", answer: "maybe" });
    assert.equal(bogus.ok, false);

    const badPoint = await recordReviewAskDecision(home, { fingerprint: fp, point: "later", answer: "skip" });
    assert.equal(badPoint.ok, false);

    const retiredPre = await recordReviewAskDecision(home, { fingerprint: fp, point: "pre-action", answer: "skip" });
    assert.equal(retiredPre.ok, false, "已移除的 pre-action 不得写入");

    const noFp = await recordReviewAskDecision(home, { point: "post-work", answer: "skip" });
    assert.equal(noFp.ok, false);

    assert.equal((await findReviewAskDecision(home, fp)).value, null);
  });
});

test("载体：同指纹重复记录以最近一次为准（不累加多条）", async () => {
  await withHome(async (home) => {
    const fp = reviewAskFingerprint({ point: "post-work", conclusion_summary: CONCLUSION, task: "z" });
    await recordReviewAskDecision(home, { fingerprint: fp, point: "post-work", conclusion_summary: CONCLUSION, answer: "review", task: "z" });
    await recordReviewAskDecision(home, { fingerprint: fp, point: "post-work", conclusion_summary: CONCLUSION, answer: "skip", task: "z" });
    const found = await findReviewAskDecision(home, fp);
    assert.equal(found.value.answer, "skip", "同一件事的最近答复才是 Human 最新的意思");
  });
});

test("载体：损坏不按空处理（读不出来 ≠ 没问过）", async () => {
  await withHome(async (home) => {
    const { writeFile, mkdir } = await import("node:fs/promises");
    const { dirname } = await import("node:path");
    const path = home("ldvh", "review-ask-decisions.json");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "{not json", "utf8");
    const read = await findReviewAskDecision(home, "whatever");
    assert.equal(read.ok, false, "损坏须报 failure——当成「没问过」会导致重复提问");
    assert.equal(read.error.code, "review-ask/malformed");
  });
});

test("载体：无 home resolver 时 fail-closed，不静默当空", async () => {
  const read = await findReviewAskDecision(undefined, "fp");
  assert.equal(read.ok, false);
  assert.equal(read.error.code, "review-ask/unavailable");
});

test("executeReviewAsk：开关关闭时**不得**提问，且如实标注这是设计不是失败", async () => {
  const { executeReviewAsk } = await import("../lib/review-ask-tool.js");
  let asked = 0;
  const env = await executeReviewAsk(
    { point: "post-work", conclusion_summary: CONCLUSION, task: "某任务" },
    { agent: null },
    {
      getReviewAskSettings: () => ({ postWork: false }),
      hostSeams: { requestReviewAsk: async () => { asked += 1; return { decision: null, asked: false }; } },
    },
  );
  assert.equal(asked, 0, "开关关着就不得走到询问——这是本设计的核心断言");
  assert.equal(env.result.decision, null);
  assert.equal(env.result.switch_enabled, false);
  assert.ok(env.gaps.some((g) => /switch_off/.test(g)), "须说明「未安排」是配置行为，不是失败");
});

test("机械闸：post-work 缺结论摘要/超 200 字一律 rejected，不询问不派发；边界 200 字通过", async () => {
  const { executeReviewAsk } = await import("../lib/review-ask-tool.js");
  const mkDeps = () => {
    const state = { asks: 0, seen: null };
    return { state, deps: {
      getReviewAskSettings: () => ({ postWork: true }),
      hostSeams: { requestReviewAsk: async (req) => { state.asks += 1; state.seen = req; return { decision: "skip", asked: true }; } },
    } };
  };
  for (const bad of [undefined, "", "   ", 42, "x".repeat(201)]) {
    const { state, deps } = mkDeps();
    const env = await executeReviewAsk({ point: "post-work", task: "t", conclusion_summary: bad }, { agent: null }, deps);
    assert.equal(env.outcome, "rejected", `结论摘要 ${String(JSON.stringify(bad)).slice(0, 30)} 应被机械闸拒绝`);
    assert.equal(state.asks, 0, "被拒时不得发起询问");
    assert.equal(env.result.decision, null);
    assert.equal(env.result.conclusion_summary_valid, false);
    assert.equal(env.verification.passed, false);
    assert.ok(env.gaps.some((g) => /机械闸/.test(g)));
    assert.ok(env.gaps.some((g) => /结论摘要/.test(g)), "拒绝理由须点名是结论摘要，便于补正");
  }
  const { state, deps } = mkDeps();
  const env = await executeReviewAsk({ point: "post-work", task: "t", conclusion_summary: "x".repeat(200) }, { agent: null }, deps);
  assert.equal(env.outcome, "completed", "恰好 200 字须通过");
  assert.equal(state.asks, 1);
  assert.equal(state.seen.conclusion_summary.length, 200, "结论摘要须透传给宿主询问接缝");
  const composed = composeReviewAsk({ point: "post-work", task: "t", conclusion_summary: "x".repeat(200) });
  assert.match(composed.question, /^LDVH 收口前把关 - 是否复核结果：/, "结论摘要须进 ask 题面");
  assert.match(composed.question, /（结论：x{200}）$/);
});

test("executeReviewAsk：已移除的 pre-action / research 与非法 point 一律明确 rejected（不提问不留痕）", async () => {
  const { executeReviewAsk } = await import("../lib/review-ask-tool.js");
  let asked = 0;
  const deps = {
    getReviewAskSettings: () => ({ postWork: true }),
    hostSeams: { requestReviewAsk: async () => { asked += 1; return {}; } },
  };
  for (const badPoint of ["pre-action", "research", "whenever", undefined]) {
    const env = await executeReviewAsk(
      { point: badPoint, task: "t", conclusion_summary: CONCLUSION },
      { agent: null },
      deps,
    );
    assert.equal(env.outcome, "rejected", `point=${String(badPoint)} 须被拒绝`);
    assert.equal(env.verification.passed, false);
    assert.equal(asked, 0, `point=${String(badPoint)} 被拒时不得发起询问`);
  }
});

test("executeReviewAsk：seam 不可用时 fail-closed，不假装已安排", async () => {
  const { executeReviewAsk } = await import("../lib/review-ask-tool.js");
  const env = await executeReviewAsk(
    { point: "post-work", task: "某任务", conclusion_summary: CONCLUSION },
    { agent: null },
    { getReviewAskSettings: () => ({ postWork: true }), hostSeams: {} },
  );
  assert.equal(env.outcome, "unavailable");
  assert.equal(env.result.decision, null, "不可用时不得推出「跳过」——那会让未发生的询问看起来像有了答复");
});

test("executeReviewAsk：skip 是合法答复（不得当成拒绝/失败）", async () => {
  const { executeReviewAsk } = await import("../lib/review-ask-tool.js");
  const env = await executeReviewAsk(
    { point: "post-work", conclusion_summary: CONCLUSION, task: "某任务" },
    { agent: null },
    {
      getReviewAskSettings: () => ({ postWork: true }),
      hostSeams: { requestReviewAsk: async () => ({ decision: "skip", asked: true, fingerprint: "f".repeat(64) }) },
    },
  );
  assert.equal(env.result.decision, "skip");
  assert.equal(env.outcome, "completed", "skip 是明确答复，不是失败");
  assert.equal(env.verification.passed, true);
});

test("reviewAskMode：静默只在询问开关开着时有对象；关着询问时静默不越过它", () => {
  assert.equal(reviewAskMode({ postWork: true, silentRun: false }, "post-work").mode, "ask");
  assert.equal(reviewAskMode({ postWork: true, silentRun: true }, "post-work").mode, "silent");
  assert.equal(reviewAskMode({ postWork: false, silentRun: true }, "post-work").mode, "off");
  assert.equal(reviewAskMode({ postWork: true, silentRun: true }, "pre-action").mode, "off");
  assert.equal(reviewAskMode({ postWork: true, silentRun: true }, "whenever").mode, "off");
  assert.equal(reviewAskMode({ postWork: true, silentRun: true, silentRunKnown: false }, "post-work").silentUnknown, true);
});

test("executeReviewAsk：静默开着时**不问**，直接给派发模板与痕迹行（post-work）", async () => {
  const { executeReviewAsk } = await import("../lib/review-ask-tool.js");
  let asked = 0;
  const env = await executeReviewAsk(
    { point: "post-work", conclusion_summary: CONCLUSION, task: "重构召回注入" },
    { agent: null },
    {
      getReviewAskSettings: () => ({ postWork: true, silentRun: true }),
      hostSeams: { requestReviewAsk: async () => { asked += 1; return { decision: "review", asked: true }; } },
    },
  );
  assert.equal(asked, 0, "静默开着就不得走到 Human 询问");
  assert.equal(env.outcome, "completed");
  assert.equal(env.result.decision, "silent");
  assert.equal(env.result.asked, false);
  assert.equal(env.result.silent_run, true);
  assert.ok(env.result.review_template?.prompt?.length > 0, "静默执行必须给派发模板（不问即做）");
  assert.equal(env.result.review_template.kind, "post-work-review");
  assert.match(env.result.review_template.prompt, /## 本次要审的对象/);
  assert.match(env.result.notice, /静默执行/);
  assert.match(env.result.notice, /重构召回注入/);
  assert.deepEqual(env.sources, []);
  assert.equal(env.result.reused, undefined);
});

test("executeReviewAsk：静默不得越过询问开关（关着时既不问也不派）", async () => {
  const { executeReviewAsk } = await import("../lib/review-ask-tool.js");
  let asked = 0;
  const env = await executeReviewAsk(
    { point: "post-work", task: "某任务", conclusion_summary: CONCLUSION },
    { agent: null },
    {
      getReviewAskSettings: () => ({ postWork: false, silentRun: true }),
      hostSeams: { requestReviewAsk: async () => { asked += 1; return { decision: "review", asked: true }; } },
    },
  );
  assert.equal(asked, 0);
  assert.equal(env.result.decision, null, "询问开关关着时静默没有作用对象——不得派代理");
  assert.equal(env.result.review_template, undefined, "这一支不得给模板，否则等于替 Human 开了那次核对");
  assert.ok(env.gaps.some((g) => /switch_off/.test(g)));
});

test("executeReviewAsk：静默不依赖询问通道（宿主无 userQuestions 也能静默）", async () => {
  const { executeReviewAsk } = await import("../lib/review-ask-tool.js");
  const env = await executeReviewAsk(
    { point: "post-work", conclusion_summary: CONCLUSION, task: "某任务" },
    { agent: null },
    { getReviewAskSettings: () => ({ postWork: true, silentRun: true }), hostSeams: {} },
  );
  assert.equal(env.outcome, "completed", "没有询问通道时静默仍须成立");
  assert.equal(env.result.decision, "silent");
});

test("executeReviewAsk：静默开关取不到时保守退回询问，并如实报告", async () => {
  const { executeReviewAsk } = await import("../lib/review-ask-tool.js");
  let asked = 0;
  const env = await executeReviewAsk(
    { point: "post-work", conclusion_summary: CONCLUSION, task: "某任务" },
    { agent: null },
    {
      getReviewAskSettings: () => ({ postWork: true, silentRun: false, silentRunKnown: false }),
      hostSeams: { requestReviewAsk: async () => { asked += 1; return { decision: "skip", asked: true }; } },
    },
  );
  assert.equal(asked, 1, "取不到静默开关时须照旧询问——不得擅自免掉核对");
  assert.equal(env.result.decision, "skip");
  assert.ok(
    env.gaps.some((g) => /silent-run switch could not be read/.test(g)),
    "退回询问须如实报告，否则「配了静默却不生效」看不出来（00 §4.6）",
  );
});

test("reviewAskMode：静默键缺失时退回 ask 并标记 silentUnknown（真实 resolver 可达）", () => {
  const fromReal = resolveReviewAskSettings({ postWorkReviewAskEnabled: true });
  assert.equal(fromReal.silentRun, false);
  assert.equal(fromReal.silentRunKnown, false, "配置里没有静默键");
  const mode = reviewAskMode(fromReal, "post-work");
  assert.equal(mode.mode, "ask", "取不到 → 保守退回询问");
  assert.equal(mode.silentUnknown, true, "取不到须可辨认，否则「没配」与「关掉」不可区分");
  const on = reviewAskMode(resolveReviewAskSettings({ postWorkReviewAskEnabled: true, reviewAskSilentRunEnabled: true }), "post-work");
  assert.equal(on.mode, "silent");
  assert.equal(on.silentUnknown, false);
  const off = reviewAskMode(resolveReviewAskSettings({ postWorkReviewAskEnabled: true, reviewAskSilentRunEnabled: false }), "post-work");
  assert.equal(off.mode, "ask");
  assert.equal(off.silentUnknown, false, "显式关掉不是取不到，不得混为一谈");
});

test("复核模板：含五块结构、硬性约束与对抗性核对要求", async () => {
  const { reviewDispatchTemplate, composePostWorkReviewPrompt } = await import("../lib/review-dispatch-template.js");
  const post = reviewDispatchTemplate("post-work", { task: "t", claims: ["c1"] });
  assert.equal(post.kind, "post-work-review");
  assert.match(post.prompt, /## 本次要审的对象/);
  assert.match(post.prompt, /## 硬性约束/);
  assert.match(post.prompt, /## 输出格式/);
  assert.match(post.prompt, /BLOCKER \/ MAJOR \/ MINOR \/ NIT/);
  assert.match(post.prompt, /只读/, "只读约束");
  assert.match(post.prompt, /不要假设作者是对的|不以说法为准/, "对抗性要求");

  const composed = composePostWorkReviewPrompt({ task: "t" });
  assert.match(composed, /已经发生|核对它是否真的做到了/);
  assert.match(composed, /声称 vs 实际|声称做到的事/);
  assert.match(composed, /形同虚设/);
});

test("模板：claims 逐条编号进入 prompt；缺失时明确说缺而不虚构", async () => {
  const { composePostWorkReviewPrompt } = await import("../lib/review-dispatch-template.js");
  const withClaims = composePostWorkReviewPrompt({ task: "t", claims: ["甲做到了", "乙做到了"] });
  assert.match(withClaims, /1\. 甲做到了/);
  assert.match(withClaims, /2\. 乙做到了/);
  assert.match(withClaims, /逐条核对，不要预设成立/);

  const noSubject = composePostWorkReviewPrompt({});
  assert.match(noSubject, /主控未提供对象描述/, "缺内容要明说，不得让代理凭空推断");
  assert.doesNotMatch(noSubject, /不要预设成立/);
});

test("模板：非 post-work 点位不产出 prompt（不猜）", async () => {
  const { reviewDispatchTemplate } = await import("../lib/review-dispatch-template.js");
  for (const pt of ["pre-action", "research", "whenever"]) {
    const bogus = reviewDispatchTemplate(pt, {});
    assert.equal(bogus.kind, "unknown");
    assert.equal(bogus.prompt, "");
  }
});

test("工具：决定「安排」时返回复核模板，「跳过」时不返回", async () => {
  const { executeReviewAsk } = await import("../lib/review-ask-tool.js");
  const mk = (decision) => ({
    getReviewAskSettings: () => ({ postWork: true }),
    hostSeams: { requestReviewAsk: async () => ({ decision, asked: true }) },
  });

  const reviewed = await executeReviewAsk(
    { point: "post-work", task: "改开关", conclusion_summary: CONCLUSION, claims: ["测试全过"], evidence: "cd plugin && node --test" },
    { agent: null }, mk("review"));
  assert.equal(reviewed.result.decision, "review");
  assert.ok(reviewed.result.review_template, "给「安排」才给模板");
  assert.equal(reviewed.result.review_template.kind, "post-work-review");
  assert.match(reviewed.result.review_template.prompt, /1\. 测试全过/);
  assert.match(reviewed.result.review_template.prompt, /cd plugin && node --test/);
  assert.ok(reviewed.follow_up.some((f) => /零上下文/.test(f)));
  assert.ok(reviewed.follow_up.some((f) => /不要用 subagent_fork/.test(f)));

  const skipped = await executeReviewAsk(
    { point: "post-work", task: "改开关", conclusion_summary: CONCLUSION }, { agent: null }, mk("skip"));
  assert.equal(skipped.result.decision, "skip");
  assert.equal(skipped.result.review_template, undefined, "跳过时给模板是噪声，还可能诱导照派");
});

test("工具：决定「主控自己做」时返回 self_review_template 且不给代理模板", async () => {
  const { executeReviewAsk } = await import("../lib/review-ask-tool.js");
  const deps = {
    getReviewAskSettings: () => ({ postWork: true }),
    hostSeams: { requestReviewAsk: async () => ({ decision: "self-review", asked: true }) },
  };
  const out = await executeReviewAsk(
    { point: "post-work", task: "改开关", claims: ["测试全过"], conclusion_summary: CONCLUSION },
    { agent: null }, deps);
  assert.equal(out.result.decision, "self-review");
  assert.equal(out.result.review_template, undefined, "主控自做时不该给代理派发模板");
  assert.ok(out.result.self_review_template, "必须有自查模板");
  assert.equal(out.result.self_review_template.kind, "post-work-self-review");
  assert.match(out.result.self_review_template.prompt, /主控自查/);
  assert.match(out.result.self_review_template.prompt, /硬性约束/);
  assert.match(out.result.self_review_template.prompt, /输出格式/);
  assert.match(out.result.self_review_template.prompt, /1\. 测试全过/);
  assert.ok(out.follow_up.some((f) => /不派 subagent/.test(f)));
  assert.ok(out.follow_up.some((f) => /如实标注/.test(f)));
});

test("模板：只有 task 时它作为对象描述出现且**只出现一次**；另有 subject 时才多一段任务背景", async () => {
  const { composePostWorkReviewPrompt } = await import("../lib/review-dispatch-template.js");
  const onlyTask = composePostWorkReviewPrompt({ task: "给工具加两份模板" });
  assert.equal(onlyTask.split("给工具加两份模板").length - 1, 1, "同一句话不得写两遍，否则代理会当成两条不同信息");
  assert.doesNotMatch(onlyTask, /主控未提供对象描述/);

  const both = composePostWorkReviewPrompt({ task: "背景X", subject: "对象Y" });
  assert.match(both, /任务背景：背景X/);
  assert.match(both, /## 本次要审的对象\n\n对象Y/);

  const neither = composePostWorkReviewPrompt({});
  assert.match(neither, /主控未提供对象描述/);
});

test("renderEnvelope 必须把答复与模板渲染给模型（BLOCKER：原实现恒为 completed）", async () => {
  const { renderEnvelope } = await import("../lib/ldvh-tools.js");
  const mk = (decision, template) => ({
    envelope: {
      operation_key: "review-ask",
      outcome: "completed",
      result: { point: "post-work", decision, asked: true, switch_enabled: true, fingerprint: "abc", review_template: template },
      gaps: [], scope: { not_completed: [] }, follow_up: [],
    },
  });
  const reviewed = renderEnvelope("review-ask", mk("review", { kind: "post-work-review", prompt: "# 独立复核\n请逐条核对。" }))[0].text;
  const skipped = renderEnvelope("review-ask", mk("skip", undefined))[0].text;
  const none = renderEnvelope("review-ask", mk(null, undefined))[0].text;

  assert.notEqual(reviewed, skipped, "review 与 skip 不得渲染成同一段文本");
  assert.notEqual(skipped, none, "skip 与未决策不得渲染成同一段文本");
  assert.match(reviewed, /decision: review/);
  assert.match(skipped, /decision: skip/);
  assert.match(none, /decision: null/);
  assert.match(reviewed, /review_template\.kind: post-work-review/);
  assert.match(reviewed, /# 独立复核/, "模板正文须逐字渲染");
  assert.match(reviewed, /请逐条核对。/, "模板尾部不得被截断");
  assert.doesNotMatch(skipped, /review_template/);

  const selfEnv = {
    envelope: {
      operation_key: "review-ask",
      outcome: "completed",
      result: {
        point: "post-work",
        conclusion_summary: CONCLUSION,
        decision: "self-review",
        asked: true,
        self_review_template: { kind: "post-work-self-review", prompt: "# 主控自查\n逐面核对。" },
      },
      gaps: [], scope: { not_completed: [] }, follow_up: [],
    },
  };
  const selfText = renderEnvelope("review-ask", selfEnv)[0].text;
  assert.match(selfText, /decision: self-review/);
  assert.match(selfText, /self_review_template\.kind: post-work-self-review/);
  assert.match(selfText, /# 主控自查/, "自做模板正文须逐字渲染给模型");
});

test("renderEnvelope 必须把 silent 与 notice 渲染给模型（独立复核 BLOCKER）", async () => {
  const { renderEnvelope } = await import("../lib/ldvh-tools.js");
  const notice = silentRunNotice({ point: "post-work", conclusion_summary: CONCLUSION, task: "改开关" });
  const env = {
    envelope: {
      operation_key: "review-ask",
      outcome: "completed",
      result: {
        point: "post-work",
        conclusion_summary: CONCLUSION,
        task: "改开关",
        decision: "silent",
        asked: false,
        switch_enabled: true,
        silent_run: true,
        notice,
        review_template: { kind: "post-work-review", prompt: "# 独立复核\n请核对结果。" },
      },
      gaps: [], scope: { not_completed: [] }, follow_up: [],
    },
  };
  const text = renderEnvelope("review-ask", env)[0].text;
  assert.doesNotMatch(text, /未发起询问/, "silent 不得落进 null 分支的文案");
  assert.doesNotMatch(text, /decision: null/, "silent 不是 null");
  assert.match(text, /decision: silent/);
  assert.match(text, /不是 Human 的答复/);
  assert.ok(text.includes(notice), "notice 须逐字渲染，否则「静默不等于无痕」不可执行");
  assert.match(text, /review_template\.kind: post-work-review/);
  assert.match(text, /# 独立复核/);
});

test("开关状态读不到时不得报成「开关关闭」（MAJOR #3）", async () => {
  const { executeReviewAsk } = await import("../lib/review-ask-tool.js");
  const exec = { agent: null, signal: undefined };
  const missing = await executeReviewAsk({ point: "post-work", conclusion_summary: CONCLUSION }, exec, { hostSeams: {}, getReviewAskSettings: undefined });
  assert.equal(missing.outcome, "unavailable", "取不到开关状态须报 unavailable，不得报 completed");
  assert.equal(missing.result.switch_enabled, null, "不得声称开关是关的");
  assert.equal(missing.verification.passed, false);
  assert.match(missing.gaps.join(" "), /unavailable|not wired/i);
  const boom = await executeReviewAsk({ point: "post-work", conclusion_summary: CONCLUSION }, exec, {
    hostSeams: {}, getReviewAskSettings: () => { throw new Error("config boom"); },
  });
  assert.equal(boom.outcome, "unavailable");
  assert.match(boom.gaps.join(" "), /config boom/);
  let asks = 0;
  const off = await executeReviewAsk({ point: "post-work", conclusion_summary: CONCLUSION }, exec, {
    hostSeams: { requestReviewAsk: async () => { asks += 1; return { decision: null, asked: false }; } },
    getReviewAskSettings: () => ({ postWork: false }),
  });
  assert.equal(off.outcome, "completed", "明确关掉是正常状态，不是不可用");
  assert.equal(off.result.switch_enabled, false);
  assert.equal(asks, 0, "开关关闭时不得提问");
});

test("指纹须含会话/项目范围，否则跨项目静默复用（MAJOR #2）", () => {
  const a = reviewAskFingerprint({ point: "post-work", conclusion_summary: CONCLUSION, task: null, scope: "session:s1|cwd:/p/a" });
  const b = reviewAskFingerprint({ point: "post-work", conclusion_summary: CONCLUSION, task: null, scope: "session:s2|cwd:/p/b" });
  assert.notEqual(a, b, "不同会话/项目不得共用指纹");
  const c = reviewAskFingerprint({ point: "post-work", conclusion_summary: CONCLUSION, task: "修复登录bug", scope: "session:s1|cwd:/p/a" });
  const d = reviewAskFingerprint({ point: "post-work", conclusion_summary: CONCLUSION, task: "修复登录bug", scope: "session:s1|cwd:/p/a" });
  assert.equal(c, d, "同一会话同一任务应复用（不重复提问）");
});

test("操作声明：effect 必须是 may_change_state（本工具会写答复载体）", async () => {
  const { REVIEW_ASK_OPERATION } = await import("../lib/review-ask-tool.js");
  assert.equal(REVIEW_ASK_OPERATION.effect, "may_change_state", "本工具写载体，不得声明为只读");
});

test("操作声明：awaitsHumanDecision 不得是死字段（须在注册处生效）", async () => {
  const { REVIEW_ASK_OPERATION } = await import("../lib/review-ask-tool.js");
  const { readFile } = await import("node:fs/promises");
  const tools = await readFile(new URL("../lib/ldvh-tools.js", import.meta.url), "utf8");
  assert.equal(REVIEW_ASK_OPERATION.awaitsHumanDecision, true, "本工具阻塞在 Human 答复上");
  assert.match(
    tools,
    /REVIEW_ASK_OPERATION\.awaitsHumanDecision === true \? \{\} : \{ timeoutMs: 30000 \}/,
    "注册处须按该声明决定是否设墙钟期限",
  );
});

test("开关分派只有一处副本（工具面不得另写一遍）", async () => {
  const { readFile } = await import("node:fs/promises");
  const tool = await readFile(new URL("../lib/review-ask-tool.js", import.meta.url), "utf8");
  assert.doesNotMatch(
    tool,
    /settings\?\.preAction === true \? settings\?\.postWork/,
    "开关分派须走 askEnabledFor，不得在工具面另写副本",
  );
  assert.match(tool, /askEnabledFor\(settings, point\)/);
});

test("Antigravity 接缝与 executeReviewAsk：待征询时返回三选一及原样 question，record_decision=self-review 留痕后清除待征询标志", async () => {
  const { createAntigravityHostSeams } = await import("../lib/host-seams.js");
  const { executeReviewAsk } = await import("../lib/review-ask-tool.js");
  const { renderEnvelope } = await import("../lib/ldvh-tools.js");

  await withHome(async (home) => {
    const seam = createAntigravityHostSeams({ dshHomePath: home });
    const deps = {
      getReviewAskSettings: () => ({ postWork: true }),
      hostSeams: seam,
    };

    const pendingPost = await executeReviewAsk(
      { point: "post-work", task: "修把关题面", conclusion_summary: CONCLUSION },
      { agent: { session: { header: { id: "s1", cwd: "/repo" } } } },
      deps,
    );
    assert.equal(pendingPost.outcome, "partial");
    assert.equal(pendingPost.result.decision, null);
    assert.equal(pendingPost.result.needs_ask_question, true);
    assert.equal(pendingPost.result.question, `LDVH 收口前把关 - 是否复核结果：修把关题面？（结论：${CONCLUSION}）`);
    assert.deepEqual(pendingPost.result.options, ["代理复核", "主控自查", "直接推进"]);
    assert.ok(pendingPost.follow_up.some((f) => /原样使用 result\.question/.test(f)));
    assert.ok(!pendingPost.follow_up.some((f) => /不得把沉默当作 skip，也不得据此停下整件工作/.test(f)));

    const renderedPending = renderEnvelope("review-ask", { envelope: pendingPost })[0].text;
    assert.match(renderedPending, /needs_ask_question: true/);
    assert.match(renderedPending, /question: LDVH 收口前把关 - 是否复核结果：修把关题面？/);
    assert.match(renderedPending, /options: 代理复核 \/ 主控自查 \/ 直接推进/);

    const recorded = await executeReviewAsk(
      {
        point: "post-work",
        task: "修把关题面",
        conclusion_summary: CONCLUSION,
        claims: ["同步更新题面与三选一"],
        record_decision: "self-review",
      },
      { agent: { session: { header: { id: "s1", cwd: "/repo" } } } },
      deps,
    );
    assert.equal(recorded.outcome, "completed");
    assert.equal(recorded.result.decision, "self-review");
    assert.equal(recorded.result.needs_ask_question, undefined, "留痕成功后不得再透传 needs_ask_question");
    assert.equal(recorded.result.question, undefined);
    assert.equal(recorded.result.options, undefined);
    assert.equal(recorded.result.self_review_template?.kind, "post-work-self-review");
  });
});

test("倒计时：配置透传到接缝；宿主无 askTimed 时接缝返回 null，请求原样退回普通 ask", async () => {
  const { createHostSeams } = await import("../lib/host-seams.js");

  const on = resolveReviewAskSettings({ postWorkReviewAskEnabled: true, reviewAskTimeoutEnabled: true, reviewAskTimeoutSeconds: 60 });
  assert.equal(on.timeoutEnabled, true);
  assert.equal(on.timeoutSeconds, 60);
  const bad = resolveReviewAskSettings({ reviewAskTimeoutEnabled: true, reviewAskTimeoutSeconds: 45 });
  assert.equal(bad.timeoutSeconds, 30, "非 10/30/60 的秒数须回落默认 30");
  const off = resolveReviewAskSettings({});
  assert.equal(off.timeoutEnabled, false, "缺省为关");

  const seams = createHostSeams();
  const asked = [];
  const installed = seams.install({
    get: (key) => (key === "userQuestions"
      ? { ask: async (request) => { asked.push(request); return { answers: [] }; } }
      : undefined),
  }, { dshHomePath: (rel) => `/tmp/ldvh-timeout-test/${rel}` });
  assert.ok(installed, "接缝须安装成功");
  assert.equal(seams.askTimed, null, "无 askTimed 的宿主，接缝须返回 null");

  const outcome = await seams.requestReviewAsk({
    point: "post-work",
    task: "t",
    conclusion_summary: CONCLUSION,
    enabled: true,
    timeoutEnabled: true,
    timeoutSeconds: 10,
  });
  assert.equal(asked.length, 1, "倒计时不可用时须退回普通 ask");
  assert.equal(outcome.timed_out, undefined, "不得凭空报超时");
  assert.equal(outcome.asked, true, "确实问过了");
});

test("倒计时：宿主有 askTimed 且返回 pending 时按未答复推进，不写留痕", async () => {
  const { createHostSeams } = await import("../lib/host-seams.js");
  const seams = createHostSeams();
  const timedCalls = [];
  seams.install({
    get: (key) => (key === "userQuestions"
      ? {
        ask: async () => { throw new Error("不该走普通 ask"); },
        askTimed: async (request, callId, timeoutMs) => { timedCalls.push({ callId, timeoutMs }); return { pending: true }; },
      }
      : undefined),
  }, { dshHomePath: (rel) => `/tmp/ldvh-timeout-test-2/${rel}` });
  assert.equal(typeof seams.askTimed, "function", "有 askTimed 时接缝须可用");

  const outcome = await seams.requestReviewAsk({
    point: "post-work",
    task: "t2",
    conclusion_summary: CONCLUSION,
    enabled: true,
    callId: "call-1",
    timeoutEnabled: true,
    timeoutSeconds: 10,
  });
  assert.equal(timedCalls.length, 1, "须走带超时的询问");
  assert.equal(timedCalls[0].timeoutMs, 10000, "秒数须换算成毫秒");
  assert.equal(outcome.timed_out, true);
  assert.equal(outcome.timeout_seconds, 10);
  assert.equal(outcome.decision, null, "超时不是决定");
  assert.match(outcome.reason, /未取得答复/, "理由须点明未取得答复");
});
