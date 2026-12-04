import test from "node:test";
import assert from "node:assert/strict";
import {
  validateAskText,
  askTextDenial,
  isProhibitedPitfallCreateAsk,
  pitfallCreateAskDenial,
} from "../lib/ask-text-guard.js";
import { createHostSeams } from "../lib/host-seams.js";

function validQuestion(overrides = {}) {
  return {
    questions: [{
      id: "q1",
      question: "是否安排代理审查？",
      header: "审查",
      options: [
        { label: "安排", description: "派独立子代理挑错" },
        { label: "跳过" },
      ],
      ...overrides,
    }],
  };
}


test("纯校验器：长标题与多字节 emoji 标题均放行（不再设 200 字符上限）", () => {
  const q200 = "字".repeat(200);
  const q201 = "字".repeat(201);
  const q500 = "字".repeat(500);
  const emoji = "\u{1F600}".repeat(200);
  assert.equal(validateAskText(validQuestion({ question: q200 })).ok, true);
  assert.equal(validateAskText(validQuestion({ question: q201 })).ok, true);
  assert.equal(validateAskText(validQuestion({ question: q500 })).ok, true);
  assert.equal(validateAskText(validQuestion({ question: emoji })).ok, true);
});

test("纯校验器：题内出现 detail 字段被拒（宿主会静默丢弃，审核必须拦）", () => {
  const req = validQuestion();
  req.questions[0].detail = "这是一大段呈报细节";
  const r = validateAskText(req);
  assert.equal(r.ok, false);
  assert.match(r.reason, /detail/);
});

test("纯校验器：题内任意未允许字段被拒（字段闭集，不是只查 detail）", () => {
  for (const key of ["report", "summary", "criteria", "background", "context"]) {
    const req = validQuestion();
    req.questions[0][key] = "x";
    assert.equal(validateAskText(req).ok, false, `字段 ${key} 须拒绝`);
  }
});

test("纯校验器：根层出现细节字段被拒", () => {
  const req = validQuestion();
  req.detail = "x";
  assert.equal(validateAskText(req).ok, false);
});

test("纯校验器：question 缺失/空/非字符串被拒", () => {
  for (const q of [undefined, "", "   ", 42, null]) {
    assert.equal(validateAskText(validQuestion({ question: q })).ok, false);
  }
});

test("纯校验器：questions 缺失/空数组/非数组被拒", () => {
  for (const questions of [undefined, [], "x", null]) {
    assert.equal(validateAskText({ questions }).ok, false);
  }
});

test("纯校验器：options 形状错误/选项夹带未允许字段被拒", () => {
  assert.equal(validateAskText(validQuestion({ options: "x" })).ok, false);
  const req = validQuestion();
  req.questions[0].options[0].intent = "x";
  assert.equal(validateAskText(req).ok, false);
});

test("纯校验器：多题中任一题不合格即整份拒绝", () => {
  const req = validQuestion();
  req.questions.push({ id: "q2", question: "第二题" });
  req.questions.push({ id: "q3", question: "第三题", detail: "细节" });
  assert.equal(validateAskText(req).ok, false);
});

test("askTextDenial：合格返回 undefined（放行），不合格返回拒绝原因字符串", () => {
  assert.equal(askTextDenial(validQuestion()), undefined);
  const denial = askTextDenial(validQuestion({ detail: "x" }));
  assert.equal(typeof denial, "string");
  assert.match(denial, /fail-closed/);
});


function guardOf(seams, ctx = {}) {
  let guardFn = null;
  seams.install({
    get: (k) => (k === "tools" ? { guard: (fn) => { guardFn = fn; return () => {}; } } : undefined),
    ...ctx,
  }, { dshHomePath: () => "/tmp/none" });
  return guardFn;
}

function execAt(cwd, args) {
  return { name: "ask_user_question", arguments: args, agent: { session: { header: { cwd } } } };
}

test("tools.guard：管辖会话里畸形提请被拒（返回字符串）", () => {
  const guard = guardOf(createHostSeams());
  const denial = guard(execAt("/p", validQuestion({ detail: "x" })));
  assert.equal(typeof denial, "string");
  assert.match(denial, /fail-closed/);
});

test("tools.guard：管辖会话里超过 200 字符的合法提问放行", () => {
  const guard = guardOf(createHostSeams());
  assert.equal(guard(execAt("/p", validQuestion({ question: "字".repeat(201) }))), undefined);
});

test("tools.guard：格式良好的短提问放行（不误伤）", () => {
  const guard = guardOf(createHostSeams());
  assert.equal(guard(execAt("/p", validQuestion())), undefined);
});

test("tools.guard：判定未就绪（cwd 无 judgement）仍过校验，不是 fail-open", () => {
  const guard = guardOf(createHostSeams());
  const denial = guard(execAt("/never-recorded", validQuestion({ detail: "x" })));
  assert.equal(typeof denial, "string", "未就绪不得放行畸形提请");
});

test("tools.guard：明确不受辖会话放行（不约束非管辖会话）", () => {
  const seams = createHostSeams();
  const guard = guardOf(seams);
  return import("../lib/host-seams.js").then(({ recordJudgementForGuard }) => {
    recordJudgementForGuard("/not-gov", "not_governed");
    assert.equal(guard(execAt("/not-gov", validQuestion({ detail: "x" }))), undefined);
  });
});

test("tools.guard：非 ask_user_question 工具不受本校验影响", () => {
  const guard = guardOf(createHostSeams());
  assert.equal(guard({ name: "bash", arguments: {}, agent: { session: { header: { cwd: "/p" } } } }), undefined);
});


function serviceSeam(askImpl) {
  const seams = createHostSeams();
  seams.install({
    get: (k) => (k === "userQuestions" ? { ask: askImpl } : undefined),
  }, { dshHomePath: () => "/tmp/none" });
  return seams;
}

test("seams.ask：畸形服务提请被拒绝，宿主 ask 根本没被调用", () => {
  let called = 0;
  const seams = serviceSeam(async () => { called += 1; return { answers: [] }; });
  assert.throws(
    () => seams.ask(validQuestion({ detail: "x" })),
    /ask-text guard \(service seam\) refused/,
  );
  assert.equal(called, 0, "fail-closed：不得先把畸形提请发给宿主");
});

test("seams.ask：超过 200 字符的合法提问放行并送达宿主", async () => {
  let seen = null;
  const seams = serviceSeam(async (r) => { seen = r; return { answers: [] }; });
  const longText = "字".repeat(201);
  await seams.ask(validQuestion({ question: longText }));
  assert.ok(seen !== null);
  assert.equal(seen.questions[0].question, longText);
});

test("seams.ask：格式良好的提请放行并送达宿主", async () => {
  let seen = null;
  const seams = serviceSeam(async (r) => { seen = r; return { answers: [] }; });
  await seams.ask(validQuestion());
  assert.ok(seen !== null);
  assert.equal(seen.questions[0].question, "是否安排代理审查？");
});

test("seams.ask：带 agent 的调用（三处 Human Gate 走此路径）同样被拦", () => {
  let called = 0;
  const seams = serviceSeam(async () => { called += 1; return { answers: [] }; });
  assert.throws(
    () => seams.ask(validQuestion({ detail: "x" }), { id: "live-agent" }),
    /refused/,
  );
  assert.equal(called, 0);
});


test("两个挂载点对同一份畸形提请给出同因拒绝", async () => {
  const bad = validQuestion({ detail: "x" });
  const guard = guardOf(createHostSeams());
  const guardDenial = guard(execAt("/p", bad));
  let called = 0;
  const seams = serviceSeam(async () => { called += 1; return { answers: [] }; });
  let serviceError = "";
  try { seams.ask(bad); } catch (e) { serviceError = String(e.message); }
  assert.match(guardDenial, /detail/);
  assert.match(serviceError, /detail/);
  assert.equal(called, 0);
});

test("经验自动沉淀守卫：拦截自造「是否沉淀 Pitfall」弹窗，放行废止、归类分流与非管辖会话", async () => {
  const prohibitedCases = [
    {
      question: "是否要将该问题沉淀为 Pitfall 踩坑经验？",
      options: [{ label: "确认沉淀" }, { label: "暂不沉淀" }],
    },
    {
      question: "要不要派发 ldvh-experience-recorder 把这次修复记录为项目经验？",
      options: ["(Recommended) 是，立即记录", "不需要"],
    },
    {
      question: "需要我将本次踩坑规避写入 Pitfall 经验卡片吗？",
      options: [{ label: "写入经验" }, { label: "跳过" }],
    },
  ];
  for (const item of prohibitedCases) {
    assert.equal(isProhibitedPitfallCreateAsk(item), true, `应拦截自造 Pitfall 创建询问：${item.question}`);
    const denial = pitfallCreateAskDenial({ questions: [item] });
    assert.match(denial ?? "", /ldvh_pitfall_arm_delegate/);
    assert.match(denial ?? "", /ldvh-experience-recorder/);
  }

  const allowedCases = [
    {
      question: "是否确认废止旧 Pitfall「Windows CRLF 解析错误」？",
      options: [{ label: "确认废止" }, { label: "保留" }],
    },
    {
      question: "这条机制你希望上升为 Norm 规范，还是仅保留为 Pitfall 经验？",
      options: [{ label: "上升为 Norm" }, { label: "记录为 Pitfall" }],
    },
    {
      question: "是否确认生成本次总结报告？",
      options: [{ label: "确认生成" }, { label: "暂不生成" }],
    },
    {
      question: "LDVH 收口前把关 - 是否复核结果：修改 3 个核心文件？（结论：全部通过）",
      options: ["代理复核", "主控自查", "直接推进"],
    },
  ];
  for (const item of allowedCases) {
    assert.equal(isProhibitedPitfallCreateAsk(item), false, `合法请示不应误伤：${item.question}`);
    assert.equal(pitfallCreateAskDenial({ questions: [item] }), undefined);
  }

  // 验证 DSH tools.guard 在受辖会话拦截、在 not_governed 会话放行
  const { recordJudgementForGuard } = await import("../lib/host-seams.js");
  const guard = guardOf(createHostSeams());
  const dshForbidden = validQuestion({
    question: "是否将本次排查结论沉淀为 Pitfall 踩坑经验？",
    options: [{ label: "沉淀" }, { label: "不沉淀" }],
  });
  recordJudgementForGuard("/gov-pitfall", "governed");
  assert.match(guard(execAt("/gov-pitfall", dshForbidden)) ?? "", /经验自动沉淀守卫/);

  recordJudgementForGuard("/not-gov-pitfall", "not_governed");
  assert.equal(guard(execAt("/not-gov-pitfall", dshForbidden)), undefined);
});
