const ALLOWED_QUESTION_KEYS = Object.freeze([
  "id", "question", "header", "options", "multi_select", "multiSelect",
]);

const ALLOWED_ROOT_KEYS = Object.freeze(["questions", "timeout", "signal", "agent", "wait"]);

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validateAskText(request) {
  if (!isPlainObject(request)) {
    return { ok: false, reason: "提请请求必须是对象" };
  }
  for (const key of Object.keys(request)) {
    if (!ALLOWED_ROOT_KEYS.includes(key)) {
      return { ok: false, reason: `提请根层出现未允许的字段 ${JSON.stringify(key)}：只承载一行动作标题，不得携带呈报细节` };
    }
  }
  const questions = request.questions;
  if (!Array.isArray(questions) || questions.length === 0) {
    return { ok: false, reason: "提请必须含至少一道问题（questions 非空数组）" };
  }
  for (let index = 0; index < questions.length; index += 1) {
    const item = questions[index];
    if (!isPlainObject(item)) {
      return { ok: false, reason: `第 ${index + 1} 题不是对象` };
    }
    for (const key of Object.keys(item)) {
      if (!ALLOWED_QUESTION_KEYS.includes(key)) {
        return { ok: false, reason: `第 ${index + 1} 题出现未允许的字段 ${JSON.stringify(key)}：只承载一行动作标题，不得携带 detail 或其它呈报细节` };
      }
    }
    if (typeof item.question !== "string" || item.question.trim().length === 0) {
      return { ok: false, reason: `第 ${index + 1} 题缺少非空 question（Title）` };
    }
    if (item.options !== undefined) {
      if (!Array.isArray(item.options)) {
        return { ok: false, reason: `第 ${index + 1} 题 options 不是数组` };
      }
      for (let oi = 0; oi < item.options.length; oi += 1) {
        const opt = item.options[oi];
        if (!isPlainObject(opt) || typeof opt.label !== "string") {
          return { ok: false, reason: `第 ${index + 1} 题第 ${oi + 1} 个选项缺少 label` };
        }
        for (const key of Object.keys(opt)) {
          if (!["label", "description"].includes(key)) {
            return { ok: false, reason: `第 ${index + 1} 题第 ${oi + 1} 个选项出现未允许的字段 ${JSON.stringify(key)}` };
          }
        }
      }
    }
  }
  return { ok: true };
}

export const PITFALL_CREATE_ASK_DENIAL_REASON =
  "LDVH 经验自动沉淀守卫：Pitfall 踩坑经验的常规创建免事前请示（pitfall-fact-type.yaml entry-channels），禁止向 Human 弹窗询问是否沉淀。请直接调用 ldvh_pitfall_arm_delegate 授权并后台派发 ldvh-experience-recorder（派完即撒手，Human 保留事后废止权）；仅在废止既有 Pitfall、上升为 Norm 或归类存疑时才需向 Human 请示。";

const PITFALL_ASK_REVIEW_Q_RE = /^\s*LDVH\s*收口前把关\b/;
const PITFALL_ASK_REVIEW_OPT_RE = /^(?:代理复核|主控自查)$/;
const PITFALL_RETIRE_RE = /(?:废止|废弃|作废|淘汰|discard|discarded|retire)/i;
const PITFALL_ROUTING_CONFLICT_RE = /(?:还是|或者|归类|分流|上升为)/;
const PITFALL_OTHER_TARGET_RE = /(?:Norm|规范|Intent|意图|Report|报告)/i;
const PITFALL_TARGET_RE = /(?:Pitfall|踩坑经验|踩坑|经验条目|经验卡片|项目经验|经验沉淀|沉淀.*经验|记录.*经验|写入.*经验|入档.*经验)/i;
const PITFALL_ACTION_RE = /(?:沉淀|记录|新建|创建|新增|写入|入档|保存|留存|派发.*experience-recorder|ldvh_pitfall)/i;
const PITFALL_CONFIRM_Q_RE = /(?:是否|要不要|需要.*吗|要.*吗|确认|同意|批准|可以.*吗|想.*吗|请问|希望)/;
const PITFALL_AFFIRM_OPT_RE = /^(?:\(Recommended\)\s*)?(?:是|确认|同意|要|需要|好|立刻|立即|直接|沉淀|记录|创建|新建|写入|保存|入档|派发|生成|yes|create|record|save)/i;

function extractQuestionOptions(questionObj) {
  if (!Array.isArray(questionObj?.options)) return [];
  return questionObj.options
    .map((o) => {
      if (typeof o === "string") return o.trim();
      if (o && typeof o === "object" && typeof o.label === "string") return o.label.trim();
      return "";
    })
    .filter(Boolean);
}

/**
 * 识别模型违反 25 §13（主动记录免事前确认）时自造的「是否沉淀为 Pitfall 经验」确认弹窗。
 * 放行收口前把关弹窗、既有 Pitfall 废止请示，以及经验与 Norm/Intent/Report 之间的归类分流请示。
 */
export function isProhibitedPitfallCreateAsk(questionObj) {
  const qText = typeof questionObj?.question === "string" ? questionObj.question.trim() : "";
  if (!qText) return false;
  const opts = extractQuestionOptions(questionObj);
  if (PITFALL_ASK_REVIEW_Q_RE.test(qText) || opts.some((o) => PITFALL_ASK_REVIEW_OPT_RE.test(o))) {
    return false;
  }
  if (PITFALL_RETIRE_RE.test(qText)) {
    return false;
  }
  if (PITFALL_ROUTING_CONFLICT_RE.test(qText) && PITFALL_OTHER_TARGET_RE.test(qText)) {
    return false;
  }
  if (!PITFALL_TARGET_RE.test(qText) || !PITFALL_ACTION_RE.test(qText) || !PITFALL_CONFIRM_Q_RE.test(qText)) {
    return false;
  }
  return opts.length === 0 || opts.some((o) => PITFALL_AFFIRM_OPT_RE.test(o));
}

export function pitfallCreateAskDenial(request) {
  const questions = request?.questions;
  if (!Array.isArray(questions)) return undefined;
  for (const q of questions) {
    if (isProhibitedPitfallCreateAsk(q)) {
      return PITFALL_CREATE_ASK_DENIAL_REASON;
    }
  }
  return undefined;
}

export function askTextDenial(request) {
  const result = validateAskText(request);
  return result.ok ? undefined : `LDVH 提请文本校验未通过（fail-closed，请重写后重发）：${result.reason}`;
}
