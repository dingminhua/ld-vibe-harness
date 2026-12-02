
import { defineTool } from "./define-tool.js";
import { toParameterSpec } from "./parameter-spec-adapter.js";
import { resolveGovernanceScope } from "./governance-scope.js";
import { REVIEW_ASK_ANSWERS, REVIEW_ASK_POINTS } from "./review-ask.js";
import {
  CONSULT_ANSWERS,
  CONSULT_POINT,
  INTERNAL_LOOKUP_LIMIT,
  RESEARCH_OPERATION_SUMMARY,
  buildResearchFingerprintTask,
  classifyInternalHits,
  internalHitLines,
  internalLookup,
  researchDispatchTemplate,
} from "./research-consult.js";

const OPERATIONS = {
  "research-consult": {
    toolName: "ldvh_research_consult",
    summary: RESEARCH_OPERATION_SUMMARY,
    effect: "read",
    awaitsHumanDecision: true
  }
};

const INTERNAL_READING_LINE = "交付说明里如实写内部读数：命中哪些／未命中；未命中只能写「按机制查过而未命中」，不得写成「内部没有相关经验」（34 §12）";

function envelope(operationKey, outcome, fields) {
  return { operation_key: operationKey, outcome, ...fields };
}

function invalidRequest(operationKey, gap, requested) {
  return envelope(operationKey, "invalid_request", {
    result: null,
    scope: { requested: requested ?? null, completed: [], not_completed: [requested ?? operationKey] },
    sources: [],
    gaps: [gap],
    verification: { checks: [], passed: false },
    follow_up: []
  });
}

function unavailable(operationKey, gaps, requested, switchEnabled = null) {
  return envelope(operationKey, "unavailable", {
    result: {
      point: CONSULT_POINT,
      decision: null,
      asked: false,
      switch_enabled: switchEnabled,
      human_requested: false,
    },
    scope: { requested: requested ?? operationKey, completed: [], not_completed: [requested ?? operationKey] },
    sources: [],
    gaps,
    verification: { checks: [], passed: false },
    follow_up: ["如实报告该处未取得能力或未取得答复；不得以自述代替（00 §4.6）"]
  });
}

function trimmed(value) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

async function governedProject(deps, exec) {
  const cwd = exec?.agent?.session?.header?.cwd;
  const scope = await resolveGovernanceScope(deps?.dshHomePath, cwd);
  if (scope.state !== "governed") {
    return { ok: false, scope };
  }
  return { ok: true, scope, project: scope.project };
}

function text(body) {
  return [{ type: "text", text: body }];
}

function renderEnvelope(operationKey, value) {
  const env = value?.envelope ?? {};
  const lines = [`LDVH ${env.operation_key ?? operationKey}: ${env.outcome ?? "unknown"}`];
  const result = env.result;
  if (result?.point !== undefined) lines.push(`point: ${result.point}`);
  if (result?.human_requested === true) lines.push("human_requested: true");
  if (result?.switch_enabled !== undefined) lines.push(`switch_enabled: ${result.switch_enabled}`);
  if (result?.internal_found !== undefined) lines.push(`internal_found: ${result.internal_found}`);
  if (result?.internal_hit_count !== undefined) lines.push(`internal_hits: ${result.internal_hit_count}`);
  if (result?.internal_weak_hit_count !== undefined) lines.push(`internal_weak_hits: ${result.internal_weak_hit_count}`);
  if (result?.internal_source_read !== undefined) lines.push(`internal_source_read: ${result.internal_source_read}`);
  if (result?.decision !== undefined) lines.push(`decision: ${result.decision ?? "null"}`);
  if (result?.asked !== undefined) lines.push(`asked: ${result.asked}`);
  if (result?.reused === true) lines.push("reused: true");
  if (result?.fingerprint !== undefined) lines.push(`fingerprint: ${result.fingerprint}`);
  if (typeof result?.custom_note === "string" && result.custom_note.length > 0) {
    lines.push(`custom_note: ${result.custom_note}`);
  }
  if (result?.need !== undefined) lines.push(`need: ${result.need}`);
  if (result?.needs_ask_question === true && typeof result?.question === "string") {
    lines.push("needs_ask_question: true");
    lines.push(`question: ${result.question}`);
    if (Array.isArray(result.options) && result.options.length > 0) {
      lines.push(`options: ${result.options.join(" / ")}`);
    }
  }
  if (Array.isArray(result?.internal_hits)) {
    for (const line of internalHitLines(result.internal_hits)) lines.push(`- ${line}`);
  }
  const tpl = result?.research_template;
  if (tpl !== undefined && tpl !== null && typeof tpl === "object") {
    if (typeof tpl.kind === "string") lines.push(`research_template.kind: ${tpl.kind}`);
    if (typeof tpl.prompt === "string" && tpl.prompt.length > 0) {
      lines.push("research_template.prompt: |");
      for (const line of tpl.prompt.split("\n")) lines.push(`  ${line}`);
    }
  }
  for (const gap of env.gaps ?? []) lines.push(`gap: ${typeof gap === "string" ? gap : JSON.stringify(gap)}`);
  for (const next of env.follow_up ?? []) lines.push(`follow_up: ${typeof next === "string" ? next : JSON.stringify(next)}`);
  return text(lines.join("\n"));
}

const OUTPUT_SCHEMA = { type: "object", additionalProperties: true };

function parameterSchema() {
  return {
    type: "object",
    properties: {
      need: {
        type: "string",
        description: "要查清什么（一句话）。写主控自己不掌握、依赖外部对象信息的那一点（33 §5.1 进入信号第 1 条）"
      },
      keywords: {
        type: "array",
        items: { type: "string" },
        description: "第①步内部查找用的检索词（针对内部经验、报告、事实规范）。多写几个同义说法——机械召回是词面匹配，换个说法就会漏"
      },
      scope: {
        type: "string",
        description: "范围限定（时间、版本、适用场景），会进入提请题面与内容指纹"
      },
      purpose: {
        type: "string",
        description: "这次查证服务于哪个判断（会进入提请题面、内容指纹与主控调研执行指引）"
      },
      sub_questions: {
        type: "array",
        items: { type: "string" },
        description: "子问题（交给 33 号调研会话做覆盖检查，每条都要有覆盖）"
      },
      internal_gap: {
        type: "string",
        description: "「内部已有 X 仍缺 Y」的说明。提供它表示主控判定内部结论不足以回答本次需要，即使内部有强命中也继续走提请（或人主动要求时直接进入调研）"
      },
      human_requested: {
        type: "boolean",
        description: "本次联网调查是否由 Human 主动提出（true=人主动要求，不受第三处开关限制，先查内部避免重复后免请示直接返回主控调研执行指引；与 record_decision 互斥）"
      },
      record_decision: {
        type: "string",
        enum: ["research", "skip"],
        description: "Human 已通过 ask_question 明确作答后，据实传入其选择（research=联网调查 / skip=不调查），用于显式留痕；不得在 Human 未作答时自行填写，且与 human_requested=true 互斥"
      },
      limit: {
        type: "number",
        description: `内部查找返回条数上限（默认 ${INTERNAL_LOOKUP_LIMIT}）`
      }
    },
    required: ["need"],
    additionalProperties: false
  };
}

function internalFoundEnvelope(args, lookup, classified, { humanRequested = false } = {}) {
  const hits = classified.strong;
  const weak = classified.weak;
  const followUp = [
    "先按 object_uid 精确读这些内部对象再判断是否够用；命中是候选不是结论，适用性由你判（02 §9.2）",
    "命中可能全是**词面碰撞**：逐条看命中词（写在 match_reason 里）是否真的与本次问题相关——「强命中」只说明词面稀有度，不代表语义相关；机械层判不了相关性",
    humanRequested
      ? "若精读后仍不足以回答 Human 要求的调研问题，带 internal_gap 参数并保持 human_requested: true 再次调用本工具，将免重复请示直接进入主控调研工序"
      : "内部结论不足以回答本次需要时，带 internal_gap 参数再次调用本工具（写明「内部已有 X 仍缺 Y」），本工具会据此继续提请联网",
    INTERNAL_READING_LINE,
    weak.length > 0
      ? `另有 ${weak.length} 条弱命中（通用词／单字碰撞），不构成可用结论`
      : "",
    lookup.source_read === false
      ? "注意：本次内部事实源未检查成功，见 gaps——读数不等于「未命中」"
      : "本次只查事实侧（按设计不读规范源），故召回完整度恒为 partial；命中与否以 hits 为准"
  ].filter((line) => line !== "");
  return envelope("research-consult", "completed", {
    result: {
      point: CONSULT_POINT,
      need: trimmed(args?.need),
      human_requested: humanRequested,
      switch_enabled: null,
      internal_found: true,
      internal_hit_count: hits.length,
      internal_hits: hits,
      internal_weak_hit_count: weak.length,
      internal_source_read: lookup.source_read,
      internal_completeness: lookup.completeness,
      asked: false,
      decision: null,
      consult_required: false
    },
    scope: { requested: "internal-lookup", completed: ["internal-lookup"], not_completed: ["consult"] },
    sources: [{ kind: "fact-source", path: "ldvh-base" }],
    gaps: lookup.gaps,
    verification: { checks: ["internal-lookup", "governance-scope"], passed: true },
    follow_up: followUp
  });
}

function humanRequestedEnvelope(args, lookup, classified, escalation) {
  const sourceUnread = lookup.source_read === false;
  const gaps = [...lookup.gaps];
  if (sourceUnread) {
    gaps.push("内部事实源不可读：本次**未检查**内部事实源——这不是「未命中」，交付说明不得这样写");
  }
  const escalationLine = escalation === "internal-gap"
    ? "本次绕过强命中进入调研的理由是声明了内部缺口（internal_gap），须在交付说明里一并写出「内部已有 X 仍缺 Y」"
    : (escalation === "weak-only"
      ? "内部只有弱命中，不构成可用结论；按 Human 主动要求免请示直接进入主控调研工序"
      : "内部未命中（按机制查过）；按 Human 主动要求免请示直接进入主控调研工序");
  return envelope("research-consult", sourceUnread ? "partial" : "completed", {
    result: {
      point: CONSULT_POINT,
      need: trimmed(args?.need),
      human_requested: true,
      switch_enabled: null,
      internal_found: classified.usable,
      internal_hit_count: classified.strong.length,
      internal_hits: classified.strong,
      internal_weak_hit_count: classified.weak.length,
      internal_source_read: lookup.source_read,
      internal_completeness: lookup.completeness,
      asked: false,
      decision: CONSULT_ANSWERS.RESEARCH,
      consult_required: true,
      research_template: researchDispatchTemplate({
        need: args?.need,
        purpose: args?.purpose,
        scope: args?.scope,
        subQuestions: args?.sub_questions,
        keywords: args?.keywords
      })
    },
    scope: {
      requested: "human-requested-research",
      completed: ["internal-lookup"],
      not_completed: sourceUnread ? ["internal-lookup"] : []
    },
    sources: [{ kind: "fact-source", path: "ldvh-base" }],
    gaps,
    verification: { checks: ["internal-lookup", "governance-scope", "human-requested-bypass"], passed: !sourceUnread },
    follow_up: [
      "Human 主动要求联网调查（已先查内部，免重复请示）：由**主控亲自执行完整调研工序**（按 research_template 检索取证、整理三态证据与逐字引证、做收敛判定），以保证工序完整",
      "若结论需跨会话复用或落盘：按 `ldvh_report_session`（create -> submit-round -> audit-citation -> check-delivery -> finalize）走完 33 号机器，再用 `ldvh_report_write` 创建 `report_form=\"research\"` 的报告并做写后回读",
      "仅在需要拆分局部、有界的外部检索子任务时，才按需可选委派 `ldvh-researcher` 辅助取证，整体结论与交付仍由主控负最终责任",
      INTERNAL_READING_LINE,
      escalationLine
    ]
  });
}

function consultEnvelope(args, lookup, classified, outcome, escalation) {
  const decision = outcome?.decision ?? null;
  const asked = outcome?.asked === true;
  const needsAskQuestion = decision === null && outcome?.needs_ask_question === true;
  const sourceUnread = lookup.source_read === false;
  const gaps = [...lookup.gaps];
  if (sourceUnread) {
    gaps.push("内部事实源不可读：本次**未检查**内部事实源——这不是「未命中」，交付说明不得这样写");
  }
  if (outcome?.recordError !== undefined) gaps.push(`答复未能留痕（${outcome.recordError}）——重试会再次提问`);
  if (outcome?.reason !== undefined && decision === null && !needsAskQuestion) gaps.push(outcome.reason);
  const outcomeKind = sourceUnread ? "partial" : (decision === null ? "partial" : "completed");
  const commonResult = {
    point: CONSULT_POINT,
    need: trimmed(args?.need),
    human_requested: false,
    switch_enabled: true,
    internal_found: classified.usable,
    internal_hit_count: classified.strong.length,
    internal_hits: classified.strong,
    internal_weak_hit_count: classified.weak.length,
    internal_source_read: lookup.source_read,
    internal_completeness: lookup.completeness,
    asked,
    decision,
    reused: outcome?.reused === true,
    consult_required: decision === CONSULT_ANSWERS.RESEARCH,
    ...(outcome?.fingerprint === undefined ? {} : { fingerprint: outcome.fingerprint }),
    ...(outcome?.at === undefined ? {} : { recorded_at: outcome.at }),
    ...(needsAskQuestion
      ? { needs_ask_question: true, question: outcome.question, options: outcome.options }
      : {}),
    ...(outcome?.custom_note === undefined ? {} : { custom_note: outcome.custom_note })
  };
  const commonFollowUp = [
    INTERNAL_READING_LINE,
    escalation === "internal-gap"
      ? "本次提请的理由是主控声明的内部缺口（internal_gap），须在交付说明里一并写出「内部已有 X 仍缺 Y」"
      : (escalation === "weak-only"
        ? "本次提请的理由是内部只有弱命中，不构成可用结论"
        : "本次提请的理由是内部未命中（按机制查过）")
  ];
  if (decision === CONSULT_ANSWERS.RESEARCH) {
    return envelope("research-consult", outcomeKind, {
      result: {
        ...commonResult,
        research_template: researchDispatchTemplate({
          need: args?.need,
          purpose: args?.purpose,
          scope: args?.scope,
          subQuestions: args?.sub_questions,
          keywords: args?.keywords
        })
      },
      scope: { requested: "consult", completed: ["internal-lookup", "consult"], not_completed: sourceUnread ? ["internal-lookup"] : [] },
      sources: [{ kind: "host-service", path: "userQuestions" }],
      gaps,
      verification: { checks: ["internal-lookup", "governance-scope", "answer-distinguishable"], passed: !sourceUnread },
      follow_up: [
        "Human 已同意联网调查：由**主控亲自执行完整调研工序**（按 research_template 检索取证、整理三态证据与逐字引证、做收敛判定），以保证工序完整",
        "若结论需跨会话复用或落盘：用 `ldvh_report_session`（create -> submit-round -> audit-citation -> check-delivery -> finalize）走完 33 号机器，再用 `ldvh_report_write` 创建 `report_form=\"research\"` 的报告并做写后回读",
        "仅在需要拆分局部、有界的外部检索子任务时，才按需可选委派 `ldvh-researcher` 辅助取证，整体结论与交付仍由主控负最终责任",
        "答复只表明「被问过并给出同意／不调查」，不构成授权凭据（00 §2.5、32 §9.1）",
        ...commonFollowUp
      ]
    });
  }
  if (decision === CONSULT_ANSWERS.SKIP) {
    return envelope("research-consult", outcomeKind, {
      result: commonResult,
      scope: { requested: "consult", completed: ["internal-lookup", "consult"], not_completed: sourceUnread ? ["internal-lookup"] : [] },
      sources: [{ kind: "host-service", path: "userQuestions" }],
      gaps,
      verification: { checks: ["internal-lookup", "governance-scope", "answer-distinguishable"], passed: !sourceUnread },
      follow_up: [
        "Human 明确选择不调查：按现有信息继续推进",
        ...commonFollowUp
      ]
    });
  }
  if (needsAskQuestion) {
    return envelope("research-consult", "partial", {
      result: commonResult,
      scope: { requested: "consult", completed: ["internal-lookup"], not_completed: ["consult"] },
      sources: [{ kind: "host-service", path: "userQuestions" }],
      gaps,
      verification: { checks: ["internal-lookup", "governance-scope", "answer-distinguishable"], passed: false },
      follow_up: [
        outcome?.host === "codex"
          ? "在 Codex 对话中呈现 question 和 options，收到 Human 选择后用 record_decision 记录。"
          : "请原样使用 result.question 与 result.options（联网调查 / 不调查）调用宿主 `ask_question` 向 Human 征询（不自行改写题面，不带 `detail`），取得选择后用 `record_decision`（research / skip）再调一次工具显式留痕",
        "若仍未取得答复：没有答复即没有决定，不得读成 skip，也不得据此暂停整件工作，按既有路径继续并在交付说明中如实写明「未取得该处答复」",
        ...commonFollowUp
      ]
    });
  }
  return envelope("research-consult", "partial", {
    result: commonResult,
    scope: { requested: "consult", completed: ["internal-lookup"], not_completed: ["consult"] },
    sources: [{ kind: "host-service", path: "userQuestions" }],
    gaps: [
      ...gaps,
      "未取得答复：没有答复即没有决定，不得读成 skip（32 §9.1）；答复也不是行动放行的前提，不得据此暂停整件工作（00 §2.5、32 §3.4）"
    ],
    verification: { checks: ["internal-lookup", "governance-scope", "answer-distinguishable"], passed: false },
    follow_up: [
      "按既有路径继续，并在交付说明里如实写明「该处未取得答复、已直接推进」",
      "同内容下次仍会问；如需明确决定请重新提请",
      ...commonFollowUp,
      ...(outcome?.custom_note === undefined
        ? []
        : ["Human 在自由输入框写了字（见 custom_note）：逐字读它并纳入本轮判断，不要当成跳过"])
    ]
  });
}

function consultSwitch(deps) {
  const reader = deps?.getReviewAskSettings;
  if (typeof reader !== "function") {
    return { available: false, reason: "the consult switch reader is not wired in this composition, so the switch state is unavailable (this is NOT the same as the switch being off)" };
  }
  let settings = null;
  try {
    settings = reader();
  } catch (error) {
    return { available: false, reason: `switch read failed: ${String(error?.message ?? error)}` };
  }
  if (settings === null || typeof settings !== "object") {
    return { available: false, reason: "the consult switch reader returned no settings, so the switch state is unavailable (this is NOT the same as the switch being off)" };
  }
  return {
    available: true,
    enabled: settings.researchConsult === true,
    known: settings.researchConsultKnown !== false
  };
}

function switchOffEnvelope(args, lookup, classified, escalation) {
  return envelope("research-consult", "completed", {
    result: {
      point: CONSULT_POINT,
      need: trimmed(args?.need),
      human_requested: false,
      switch_enabled: false,
      internal_found: classified.usable,
      internal_hit_count: classified.strong.length,
      internal_hits: classified.strong,
      internal_weak_hit_count: classified.weak.length,
      internal_source_read: lookup.source_read,
      internal_completeness: lookup.completeness,
      asked: false,
      decision: null,
      consult_required: false
    },
    scope: { requested: "internal-lookup", completed: ["internal-lookup"], not_completed: ["consult"] },
    sources: [{ kind: "fact-source", path: "ldvh-base" }],
    gaps: [
      ...lookup.gaps,
      "switch_off: the consult switch is closed, so no prompt was issued by design (打开才有). No consult is arranged — that is the configured behaviour, not a failure."
    ],
    verification: { checks: ["internal-lookup", "governance-scope", "switch-read"], passed: true },
    follow_up: [
      "本次不发出联网调查提请：按既有路径继续，主控自查仍在（04 §6.1）。若要启用，请在 LDVH 设置里打开「联网调查提请」开关。",
      INTERNAL_READING_LINE,
      escalation === "internal-gap"
        ? "本次内部缺口已登记但未提请（开关关闭）——交还里须写明「内部已有 X 仍缺 Y、开关关闭未提请」"
        : "交还里须写明「内部未命中、开关关闭未提请」"
    ]
  });
}

export async function executeResearchConsult(args, exec, deps) {
  const need = trimmed(args?.need);
  if (need === null) {
    return invalidRequest("research-consult", "need 必填：要查清什么（一句话）", "need");
  }
  if (args?.human_requested !== undefined && typeof args.human_requested !== "boolean") {
    return invalidRequest("research-consult", "human_requested 须为布尔值", "human_requested");
  }
  const humanRequested = args?.human_requested === true;
  const rawRecordDecision = args?.record_decision;
  if (rawRecordDecision !== undefined
    && rawRecordDecision !== CONSULT_ANSWERS.RESEARCH
    && rawRecordDecision !== CONSULT_ANSWERS.SKIP) {
    return invalidRequest(
      "research-consult",
      `第三处联网调查（point="research"）只设二档闭集，record_decision 须为 "${CONSULT_ANSWERS.RESEARCH}" 或 "${CONSULT_ANSWERS.SKIP}"，收到 ${JSON.stringify(rawRecordDecision)}`,
      "record_decision"
    );
  }
  const explicitDecision = rawRecordDecision ?? null;
  if (humanRequested && explicitDecision !== null) {
    return invalidRequest(
      "research-consult",
      "human_requested=true（免请示直接进入调研）与 record_decision（显式记录请示答复）互斥，不得同时传入",
      "human_requested"
    );
  }
  const scope = await governedProject(deps, exec);
  if (scope.ok !== true) {
    return unavailable(
      "research-consult",
      [`管辖状态为 ${scope.scope.state}：本工具在受管辖项目内服务（33 号调研吸收的适用面）`],
      "consult"
    );
  }
  const lookup = await internalLookup({
    root: scope.project.path,
    need,
    keywords: args?.keywords,
    scope: args?.scope,
    limit: args?.limit
  });
  if (lookup.ok !== true) {
    return unavailable("research-consult", [`${lookup.error.code}: ${lookup.error.message}`], "internal-lookup");
  }
  const classified = classifyInternalHits(lookup.hits);
  const internalGap = trimmed(args?.internal_gap);
  const escalation = internalGap !== null ? "internal-gap" : (classified.usable ? null : (classified.weak.length > 0 ? "weak-only" : "no-hit"));
  if (explicitDecision === null && classified.usable && escalation === null) {
    return internalFoundEnvelope(args, lookup, classified, { humanRequested });
  }
  if (humanRequested) {
    return humanRequestedEnvelope(args, lookup, classified, escalation);
  }
  const switchState = consultSwitch(deps);
  if (!switchState.available) {
    return unavailable(
      "research-consult",
      [
        switchState.reason,
        "no prompt was issued because the switch state could not be determined — report this to Human (00 §4.6 据实声明); do not treat it as a configured skip"
      ],
      "consult"
    );
  }
  if (!switchState.enabled && !switchState.known) {
    return unavailable(
      "research-consult",
      [
        "the switch state is not set in the configuration — it is **not** the same as the switch being off, so no prompt was issued; report this to Human (00 §4.6 据实声明)"
      ],
      "consult"
    );
  }
  if (!switchState.enabled) {
    return switchOffEnvelope(args, lookup, classified, escalation);
  }
  const seam = deps?.hostSeams;
  if (typeof seam?.requestResearchConsult !== "function") {
    return unavailable(
      "research-consult",
      ["宿主询问接缝（requestResearchConsult）在本组合不可用，无法提请——如实报告，不得以自述代替答复（00 §4.6）"],
      "consult",
      true
    );
  }
  const purpose = trimmed(args?.purpose);
  const cleanScope = trimmed(args?.scope);
  const outcome = await seam.requestResearchConsult({
    need,
    purpose,
    scope: cleanScope,
    keywords: args?.keywords,
    internalGap,
    recordDecision: explicitDecision,
    agent: exec?.agent,
    signal: exec?.signal
  });
  if (explicitDecision !== null
    && typeof outcome?.fingerprint === "string"
    && typeof seam.recordReviewAskDecision === "function") {
    const fingerprintTask = buildResearchFingerprintTask({
      need,
      purpose,
      scope: cleanScope,
      keywords: args?.keywords,
    });
    const mappedAnswer = explicitDecision === CONSULT_ANSWERS.RESEARCH
      ? REVIEW_ASK_ANSWERS.REVIEW
      : REVIEW_ASK_ANSWERS.SKIP;
    const recorded = await seam.recordReviewAskDecision({
      fingerprint: outcome.fingerprint,
      point: REVIEW_ASK_POINTS.RESEARCH,
      answer: mappedAnswer,
      task: fingerprintTask,
    });
    outcome.decision = explicitDecision;
    outcome.asked = true;
    outcome.needs_ask_question = false;
    outcome.reused = false;
    delete outcome.reason;
    if (recorded?.ok) {
      outcome.at = recorded.value?.at;
    } else {
      outcome.recordError = recorded?.error
        ? `${recorded.error.code}: ${recorded.error.message}`
        : "review-ask/unavailable: failed to record decision";
    }
  }
  return consultEnvelope(args, lookup, classified, outcome, escalation);
}

export function toolDescriptorFor(operationKey, operation, handler) {
  return defineTool({
    name: operation.toolName,
    description: operation.summary,
    parameters: toParameterSpec(parameterSchema()),
    ...(operation.awaitsHumanDecision === true ? {} : { timeoutMs: 30000 }),
    async execute(args, exec) {
      try {
        const result = await handler(args, exec);
        return { envelope: JSON.parse(JSON.stringify(result)) };
      } catch (error) {
        return {
          envelope: envelope(operationKey, "execution_error", {
            result: null,
            scope: { requested: null, completed: [], not_completed: [operationKey] },
            sources: [],
            gaps: [String(error?.message ?? error)],
            verification: { checks: [], passed: false },
            follow_up: []
          })
        };
      }
    },
    output: { schema: OUTPUT_SCHEMA, render: (args, value) => renderEnvelope(operationKey, value) }
  });
}

export function registerResearchConsultTools(ctx, deps) {
  const handlers = {
    "research-consult": (args, exec) => executeResearchConsult(args, exec, deps)
  };
  const disposers = [];
  for (const [operationKey, operation] of Object.entries(OPERATIONS)) {
    disposers.push(ctx.tools.register(toolDescriptorFor(operationKey, operation, handlers[operationKey])));
  }
  return () => {
    for (const dispose of disposers) {
      try { dispose(); } catch {   }
    }
  };
}

export { OPERATIONS };
