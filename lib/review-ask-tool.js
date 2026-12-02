
import { reviewDispatchTemplate, selfReviewDispatchTemplate } from "./review-dispatch-template.js";
import { REVIEW_ASK_POINTS, REVIEW_ASK_ANSWERS, GATE_POINT_EXCLUSIONS, REVIEW_ASK_CARRIER_ENTRIES, CANDIDATE_SUMMARY_MAX_CHARS, CONCLUSION_SUMMARY_MAX_CHARS, validateCandidateSummary, validateConclusionSummary, askEnabledFor, carrierEntrySource, reviewAskMode, silentRunNotice } from "./review-ask.js";
import { executeResearchConsult } from "./research-consult-tools.js";
import { executeReviewReceipt } from "./review-receipt-tools.js";

import { normalizeQuotationText } from "./quotation-text.js";

const COMPLEXITY_CRITERIA_SOURCE = carrierEntrySource(REVIEW_ASK_CARRIER_ENTRIES.complexTask);
const POINT_EXCLUSIONS_SOURCE = carrierEntrySource(REVIEW_ASK_CARRIER_ENTRIES.pointExclusions);

function envelope(operationKey, outcome, fields) {
  return { operation_key: operationKey, outcome, ...fields };
}

export const REVIEW_ASK_OPERATION = Object.freeze({
  toolName: "ldvh_review_ask",
  summary:
    "三处把关询问统一入口（行动前审查／收口前复核／第三处联网调查提请）。"
    + "\n\nWHEN TO CALL: 前两处仅当对应开关打开、你判定当次任务属「复杂任务」、**该次工作未命中点位排除**、**且该处的前置时点已到**时。行动前那处的前置时点是「方案已形成候选、尚未产生副作用」（不是「任务的第一个动作之前」）；收口前那处是「工作已做完、尚未形成完成声明」。第三处 point=research 走内部查找＋提请：AI 主控自查发现问题复杂、内部未调查过且联网更有帮助时，先查内部，无可用结论（或带 internal_gap）且第三处开关打开时向人提请「联网调查／不调查」；若由 Human 主动提出调研，传 human_requested=true，不受开关限制、先内查后免重复请示直接进入主控调研工序。第三处不受前两处的 complex-task 排除清单与 point-exclusions 约束（research-entry）。"
    + `两步判据都不新造，两步各自只按其载体条目判断。**第一步**看 ${COMPLEXITY_CRITERIA_SOURCE}：该条目列出三条正面形状（建立或修改结构性事物／存在多个可选路径的选型／方向可能与既定决策冲突）与一份排除清单；条目只有排除清单、没有正面规定「什么情况算复杂任务」，故正面三条是条目原文，而「排除清单取反」是据此推导的判据、不是条目原文。`
    + `**第二步**看 ${POINT_EXCLUSIONS_SOURCE}：判为复杂之后，当次工作**整件**属于该条目列出的三类之一时，该处**不问**，也不派代理——\n`
    + GATE_POINT_EXCLUSIONS.map((item) => `  · ${item.label}`).join("\n")
    + "\n\n两步不得混读：点位排除**不改动也不重新解释**复杂任务的判据，命中排除**不等于**「这不算复杂任务」；它只免除本文定义的两处征询，**不免除**主控自查与方案收敛自查（`ldvh-root` 的 `required-checks` 条目），**不免除**任何须人决定事项的提请（新建事实对象、改变既有对象的决策与适用范围语义），**也不免除**独立审核的适用范围（受保护内容修改、下位规范建立或实质修改、进入事实源的事实规范候选），见 `ldvh-root` 的 `proxy-review-arrangement` 条目。"
    + "\n\n命中排除时的表达边界（见 point-exclusions 条目）：直接交付工作结果即可。**不得在给 Human 的回复里输出**点位排除的内部术语或机器拼接行。Human 追问为何未发起审查或复核时，再用自然语言说明。"
    + "\n\npoint=pre-action：**方案已形成候选、尚未产生副作用时**问「代理审核／主控自审／直接推进」三选一；point=post-work：**一件复杂任务做完、尚未形成完成声明时**问「代理复核／主控自查／直接推进」三选一；point=research 问「联网调查／不调查」二选一，获准后由主控亲自执行完整调研工序（Human 主动要求调研传 human_requested=true 免重复请示）。（静默执行开着时前两处变为**不问、直接给派发模板**，第三处不设静默、始终征询。）"
    + "\n\n**时点与效力（两条都别读错，2026-11-14 Human 指出后修正）**："
    + "① **没有候选就没有可核对的对象**——行动前那处只在方案已成形时发起；尚无候选时发起是空问，载体明禁「为回避判断而一律请示」（见 gate-consult-system-foundation 的 uncertain 条目）。读规则、查事实、收敛方案本身不产生副作用，都在适用面内。**调用须带去除首尾空白后 1–200 个字符的 `candidate_summary`（方案摘要，计数按字符串长度，段内换行与空白照常计入）；它会写入 ask 题面供人自足作答，并参与答复复用指纹。缺摘要或超限会被机械拒绝（rejected），不发问、不派代理、不进静默模板——这是 Human 2026-11-25 改裁。先把方案压缩成摘要，不要先发问再让代理或主控凑方案。**机械层只判断摘要存在与字符数，不判候选内容是否合格；"
    + "**收口前那处对称**：被审物是「当前工作的结论」，调用须带去除首尾空白后 1–200 个字符的 `conclusion_summary`（结论摘要，计数同 candidate_summary）；它写入 ask 题面（当前题面只有 task、看不到被复核的结论，故此字段不可省）并参与指纹，缺或超限同样被机械拒绝，不发问、不派代理、不进静默模板。"
    + "② **答复不构成动手前提**——载体写明「请示不是行动放行的前提，也不使行动在取得答复前暂停」，也明禁把「未取得答复」处置为「必须暂停」（见 gate-consult-system-foundation 的 answer-means 条目）。请示未获答复时按既有路径继续并如实说明。"
    + "\n\nRETURNS decision: 前两处返回 \"review\"（安排代理）| \"self-review\"（主控自己做：返回 self_review_template，主控按同一份任务要求实做一遍并在交付写明核了什么与依据，不得称独立核对结论）| \"skip\"（这次核对不做，直接推进）| \"silent\"（静默执行开着：没问，直接给你派发模板）| null（未取得答复）；第三处返回 \"research\"（同意联网调查或 human_requested=true 直接进入：返回 research_template 由主控亲自执行完整调研工序）| \"skip\"（不调查）| null（未取得答复、开关关闭或内部强命中）。"
    + "倒计时开关打开时，请示卡片显示 10/30/60s 倒计时；到点未选则返回 decision=null 且 result.timed_out=true，按「未取得答复、直接推进」处理——这不是 Human 的 skip/review 决定，不写答复留痕（answer-means 条目：没有答复即没有决定）。"
    + "**switch_off 时不会提问**，直接返回 decision=null 并说明原因——那是设计，不是失败。"
    + "\nsilent 是**配置决定的自动安排**，不是 Human 的答复：拿到它就去派代理，并把 result.notice 原样写进交付说明（静默不等于无痕）。"
    + "\n\nNOT A GATE: skip 是合法答复，不阻断任何后续动作；本工具不返回 granted。"
    + "\n\nBOUNDARY: 它不判定「算不算复杂」，也不检查你是否真的调用了它——故这不构成机械保障；须据实声明（见 `ldvh-root` 的 `claim-bound` 条目）。"
    + "**关于「被审物摘要」的机械边界**：pre-action 的 `candidate_summary` 与 post-work 的 `conclusion_summary` 各有机械闸——必填、去除首尾空白后 1–200 个字符（按字符串长度计，段内换行与空白照常计入），缺或超限直接 rejected，不发问、不派代理、不进静默模板；摘要写入 ask 题面并参与指纹（变了重新请示）。两处题面分别为「`LDVH 行动前把关 - 是否审核方案：…？（计划：…）`」与「`LDVH 收口前把关 - 是否复核结果：…？（结论：…）`」，Human 仅凭题面即可判断要核什么。但机械层**只判断摘要存在与字符数**，仍**不判定候选/结论内容是否真是方案或合格**（形式不可分）。`candidate_basis` 交还的正文逐字命中只作参考，不再是「有无被审物」的权威判据——不要因为看到摘要字段就认为内容质量已被机制保证。",
  effect: "may_change_state",
  awaitsHumanDecision: true,
});

export function reviewAskParameterSchema() {
  return {
    type: "object",
    properties: {
      point: {
        type: "string",
        enum: ["pre-action", "post-work", "research"],
        description: "pre-action = 行动前的审查询问（时点是「方案已有候选、尚未产生副作用」，不是「任务的第一个动作之前」）；post-work = 收口前的复核询问；research = 第三处联网调查提请（AI 自查遇复杂未知外部问题先内查再二选一提请，或 human_requested=true 免请示直接进入主控调研工序）——本处内部先查，故需 need 等参数",
      },
      need: {
        type: "string",
        description: "仅 point=research 用：要查清什么（一句话），写主控自己不掌握、依赖外部对象信息的那一点"
      },
      keywords: {
        type: "array",
        items: { type: "string" },
        description: "仅 point=research 用：内部查找的检索词，多写几个同义说法"
      },
      scope: {
        type: "string",
        description: "仅 point=research 用：范围限定（时间、版本、适用场景）"
      },
      purpose: {
        type: "string",
        description: "仅 point=research 用：这次查证服务于哪个判断"
      },
      sub_questions: {
        type: "array",
        items: { type: "string" },
        description: "仅 point=research 用：子问题，交给调研会话做覆盖检查"
      },
      internal_gap: {
        type: "string",
        description: "仅 point=research 用：「内部已有 X 仍缺 Y」，提供则即使内部有强命中也继续提请（或人主动要求时直接进入调研）"
      },
      human_requested: {
        type: "boolean",
        description: "仅 point=research 用：是否由 Human 主动要求调研（true=免重复请示、不受第三处开关限制，先查内部后直接返回主控调研执行指引；与 record_decision 互斥）"
      },
      limit: {
        type: "number",
        description: "仅 point=research 用：内部查找返回条数上限"
      },
      task: {
        type: "string",
        description: "一句话说明当次任务是什么（供 Human 认出「问的是哪件事」；参与内容指纹，同一任务重试不重问）",
      },
      candidate_summary: {
        type: "string",
        description: `行动前（point=pre-action）必填：候选方案的摘要，去除首尾空白后 1–${CANDIDATE_SUMMARY_MAX_CHARS} 个字符（按字符串长度计，段内换行与空白照常计入）。摘要会写入 ask 题面供 Human 自足作答，并参与内容指纹（摘要变了即重新请示）。机械层只判断「摘要存在与字符数」，不判定方案是否合格。post-work／research 不得传。`,
      },
      conclusion_summary: {
        type: "string",
        description: `收口前（point=post-work）必填：当前工作结论的摘要，去除首尾空白后 1–${CONCLUSION_SUMMARY_MAX_CHARS} 个字符（按字符串长度计，段内换行与空白照常计入）。摘要会写入 ask 题面供 Human 自足作答，并参与内容指纹（摘要变了即重新请示）。机械层只判断「摘要存在与字符数」，不判定结论是否合格。pre-action／research 不得传。`,
      },
      claims: {
        type: "array",
        items: { type: "string" },
        description: "决定「安排代理」时要交给代理核对的对象描述：post-work 传「这项工作声称做到的事」逐条列出（最容易被漏、也最决定复核质量的一块）；pre-action 传「方案打算怎么做」的关键主张。不给则模板里明确说缺，不虚构。注意这与必填的 candidate_summary 不同：candidate_summary 是去除首尾空白后不超过 200 个字符（按字符串长度计）、进 ask 题面的候选摘要；claims 是进派发模板、供代理逐条核对的主张。",
      },
      evidence: {
        type: "string",
        description: "决定「安排代理」时给代理的证据入口：仓库路径、该跑什么命令（如 `git diff` / 测试命令）、相关规范条目。不给则代理只能自己找。",
      },
      bind_staged_content: {
        type: "boolean",
        description: "仅在 point=post-work 且需要复核 Git 暂存内容时传 true，并提供逐条 claims。安排独立代理时返回与当次暂存内容绑定的交接。",
      },
      record_decision: {
        type: "string",
        enum: ["review", "self-review", "skip", "research"],
        description: "Human 已通过 ask_question 明确作答后，据实传入其选择用于显式留痕：前两处为 review（代理审核/复核）/ self-review（主控自审/自查）/ skip（直接推进）；第三处 point=research 为 research（联网调查）/ skip（不调查）。不得在 Human 未作答时自行填写。",
      },
    },
    required: ["point"],
    additionalProperties: false,
  };
}

const CANDIDATE_STATUS = Object.freeze({
  EVIDENCE: "evidence-present",
  NONE: "no-evidence",
  UNAVAILABLE: "unavailable",
});

const CANDIDATE_NO_EVIDENCE_NOTE = "**参考提示（非权威）：本轮正文里没有逐字定位到 claims**。行动前是否有候选，现以必填的 `candidate_summary`（去除首尾空白后 1–200 个字符，按字符串长度计，进 ask 题面）为准（Human 2026-11-25 改裁）；本提示只反映 claims 与正文的逐字命中情况，不判定候选存在与否、也不判定其内容是否合格。若 claims 写了却没落在正文里，代理派发模板会缺可核对的逐条主张，建议补齐。";

function unavailableBasis(reason, claims) {
  return {
    available: false,
    candidate_status: CANDIDATE_STATUS.UNAVAILABLE,
    reason,
    claims_present: claims.length > 0,
    claims_count: claims.length,
    note: "取不到本轮正文只影响「claims 是否落在正文里」这一参考读数，**不说明候选摘要是否存在**；候选有无以必填的 candidate_summary 为准（Human 2026-11-25 改裁）。",
  };
}

function buildCandidateBasis(args, exec, deps) {
  const claims = Array.isArray(args?.claims)
    ? args.claims.filter((item) => typeof item === "string" && item.trim().length > 0).map((item) => item.trim())
    : [];
  const reader = deps?.readCurrentTurnText;
  if (typeof reader !== "function") {
    return unavailableBasis("the live turn-text reader is not wired in this composition, so whether a candidate was already written cannot be read back here — judge it yourself from what you wrote before this call (the implementation owes you the basis and is reporting that it cannot supply it, rather than implying the basis is empty)", claims);
  }
  let turn = null;
  try {
    turn = reader(exec?.agent);
  } catch (error) {
    return unavailableBasis(`the live turn-text reader threw (${String(error?.message ?? error)}), so the basis is unavailable — do not read this as "no candidate was written"`, claims);
  }
  if (turn === null || turn === undefined || turn.ok !== true) {
    return unavailableBasis(typeof turn?.reason === "string" && turn.reason.length > 0
      ? turn.reason
      : "the current turn's text is not readable in this composition", claims);
  }
  const turnText = typeof turn.assistant === "string" ? turn.assistant : "";
  const normalizedTurn = normalizeQuotationText(turnText);
  const inText = claims.map((claim) => normalizedTurn.includes(normalizeQuotationText(claim)));
  const matched = inText.filter(Boolean).length;
  const status = matched > 0 ? CANDIDATE_STATUS.EVIDENCE : CANDIDATE_STATUS.NONE;
  const basis = {
    available: true,
    candidate_status: status,
    turn: turn.turn ?? null,
    turn_text_chars: normalizedTurn.length,
    turn_text_empty: normalizedTurn.length === 0,
    truncated: turn.truncated === true,
    claims_present: claims.length > 0,
    claims_count: claims.length,
    claims_in_turn_text: inText,
    claims_in_turn_text_count: matched,
    note: "claims_in_turn_text 只说明「你写下的主张在你本轮正文里也能找到」，**不说明它是合格候选，也不是「有无候选」的判据**（候选以必填的 candidate_summary 为准，Human 2026-11-25 改裁）；它只影响派发模板里 claims 是否有正文支撑。",
  };
  if (status === CANDIDATE_STATUS.NONE) {
    basis.warning = normalizedTurn.length === 0
      ? `${CANDIDATE_NO_EVIDENCE_NOTE}（本轮正文一个字都没写。）`
      : (claims.length === 0
        ? `${CANDIDATE_NO_EVIDENCE_NOTE}（本轮未带 claims，机器无法定位候选主张。）`
        : `${CANDIDATE_NO_EVIDENCE_NOTE}（带了 ${claims.length} 条 claims，但没有一条逐字出现在本轮正文；若它们是候选，请把原文写进正文后再发问。）`);
  }
  return basis;
}

async function prepareIndependentDispatch(point, task, args, exec, deps) {
  const input = { task, claims: args?.claims, evidence: args?.evidence };
  if (point !== REVIEW_ASK_POINTS.POST_WORK || args?.bind_staged_content !== true) {
    return { fields: { review_template: reviewDispatchTemplate(point, input) }, gap: null };
  }
  const snapshot = await executeReviewReceipt({ action: "snapshot", claims: args.claims ?? [] }, exec, deps);
  const handoff = snapshot.result.handoff;
  if (handoff === undefined) {
    return { fields: { review_handoff_status: snapshot.result.status }, gap: snapshot.result.detail };
  }
  return {
    fields: { review_template: reviewDispatchTemplate(point, { ...input, handoff }), review_handoff: handoff },
    gap: null,
  };
}

const RETRY_STAGED_DISPATCH = "准备好对应本次声明的暂存内容，在复核工具中带 bind_staged_content=true 和 claims 重试交接。";

export async function executeReviewAsk(args, exec, deps) {
  const codex = exec?.agent?.session?.header?.host === "codex";
  const spawnGuidance = codex
    ? '用 Codex spawn_agent 派发，设置 fork_turns="none"。使用对应的 LDVH 代理并传入填写好的 review_template.prompt。'
    : "用 `subagent` 派生一个**零上下文**子代理（不要用 subagent_fork——它会继承你的全部上下文，独立性即不成立），把 review_template.prompt 填好内容后作为 prompt 传给它（受管辖隔离，见 `ldvh-root` 的 `review-modes` 条目）";
  const point = args?.point;
  if (point !== "pre-action" && point !== "post-work" && point !== "research") {
    return envelope("review-ask", "rejected", {
      result: null,
      scope: { requested: point ?? null, completed: [], not_completed: [point ?? "(missing)"] },
      sources: [],
      gaps: [`point must be "pre-action", "post-work" or "research", got ${JSON.stringify(point ?? null)}`],
      verification: { checks: ["point-closed-set"], passed: false },
      follow_up: ["pass point=\"pre-action\" (行动前的审查) / point=\"post-work\" (收口前的复核) / point=\"research\" (第三处联网调查提请)"],
    });
  }

  const task = typeof args?.task === "string" && args.task.trim().length > 0 ? args.task.trim() : null;

  if (point === REVIEW_ASK_POINTS.RESEARCH) {
    if (args?.record_decision !== undefined
      && args.record_decision !== "research"
      && args.record_decision !== "skip") {
      return envelope("review-ask", "rejected", {
        result: null,
        scope: { requested: point, completed: [], not_completed: [point] },
        sources: [],
        gaps: [`point="research" 只设二档闭集，record_decision 须为 "research" 或 "skip"，收到 ${JSON.stringify(args.record_decision)}`],
        verification: { checks: ["point-closed-set", "record-decision-closed-set"], passed: false },
        follow_up: ["point=\"research\" 显式留痕仅传 record_decision=\"research\" 或 \"skip\""],
      });
    }
    if (args?.human_requested === true && args?.record_decision !== undefined) {
      return envelope("review-ask", "rejected", {
        result: null,
        scope: { requested: point, completed: [], not_completed: [point] },
        sources: [],
        gaps: ["human_requested=true（免请示直接进入调研）与 record_decision（显式记录请示答复）互斥，不得同时传入"],
        verification: { checks: ["point-closed-set", "human-requested-mutex"], passed: false },
        follow_up: ["人主动要求调研时仅传 human_requested=true；请示留痕时仅传 record_decision"],
      });
    }
    const research = await executeResearchConsult(args, exec, deps);
    return { ...research, operation_key: "review-ask" };
  }

  if (args?.human_requested !== undefined) {
    return envelope("review-ask", "rejected", {
      result: null,
      scope: { requested: point, completed: [], not_completed: [point] },
      sources: [],
      gaps: [`human_requested 仅适用于 point="research"，point=${JSON.stringify(point)} 不得传入`],
      verification: { checks: ["point-closed-set", "human-requested-scope"], passed: false },
      follow_up: ["去掉 human_requested 参数，或改用 point=\"research\""],
    });
  }
  if (args?.record_decision !== undefined
    && args.record_decision !== REVIEW_ASK_ANSWERS.REVIEW
    && args.record_decision !== REVIEW_ASK_ANSWERS.SELF
    && args.record_decision !== REVIEW_ASK_ANSWERS.SKIP) {
    return envelope("review-ask", "rejected", {
      result: null,
      scope: { requested: point, completed: [], not_completed: [point] },
      sources: [],
      gaps: [`point=${JSON.stringify(point)} 的 record_decision 须为 "review"、"self-review" 或 "skip"，收到 ${JSON.stringify(args.record_decision)}`],
      verification: { checks: ["point-closed-set", "record-decision-closed-set"], passed: false },
      follow_up: ["前两处请传 record_decision=\"review\" | \"self-review\" | \"skip\""],
    });
  }

  let candidateSummary = null;
  let conclusionSummary = null;
  if (point === REVIEW_ASK_POINTS.PRE_ACTION) {
    const checked = validateCandidateSummary(args?.candidate_summary);
    if (!checked.ok) {
      return envelope("review-ask", "rejected", {
        result: { point, task, decision: null, asked: false, candidate_summary_valid: false },
        scope: { requested: point, completed: [], not_completed: [point] },
        sources: [],
        gaps: [checked.reason, "机械闸：缺候选摘要或超限时**不发起询问、不派代理、不进静默模板**（Human 2026-11-25 决定：候选摘要写入 ask，机械判断存在与字符数）。候选内容是否合格仍由主控与 Human 判断。"],
        verification: { checks: ["point-closed-set", "candidate-summary-required"], passed: false },
        follow_up: ["先把候选方案压缩成一段去除首尾空白后不超过 200 个字符的摘要（按字符串长度计），再以 candidate_summary 传入本工具；不要把完整方案塞进 ask"],
      });
    }
    candidateSummary = checked.value;
  } else if (point === REVIEW_ASK_POINTS.POST_WORK) {
    const checked = validateConclusionSummary(args?.conclusion_summary);
    if (!checked.ok) {
      return envelope("review-ask", "rejected", {
        result: { point, task, decision: null, asked: false, conclusion_summary_valid: false },
        scope: { requested: point, completed: [], not_completed: [point] },
        sources: [],
        gaps: [checked.reason, "机械闸：缺结论摘要或超限时**不发起询问、不派代理、不进静默模板**（与行动前候选摘要对称：结论摘要写入 ask，机械判断存在与字符数）。结论内容是否合格仍由主控与 Human 判断。"],
        verification: { checks: ["point-closed-set", "conclusion-summary-required"], passed: false },
        follow_up: ["先把当前工作的结论压缩成一段去除首尾空白后不超过 200 个字符的摘要（按字符串长度计），再以 conclusion_summary 传入本工具；不要把完整结论塞进 ask"],
      });
    }
    conclusionSummary = checked.value;
  }

  const candidateBasis = point === "pre-action" ? buildCandidateBasis(args, exec, deps) : null;

  let settings = null;
  let settingsGap = null;
  let settingsUnavailable = false;
  if (typeof deps?.getReviewAskSettings !== "function") {
    settingsUnavailable = true;
    settingsGap = "the review-ask switch reader is not wired in this composition, so the switch state is unavailable (this is NOT the same as the switch being off)";
  } else {
    try {
      settings = deps.getReviewAskSettings();
    } catch (error) {
      settingsUnavailable = true;
      settingsGap = `switch read failed: ${String(error?.message ?? error)}`;
    }
  }
  if (settingsUnavailable) {
    return envelope("review-ask", "unavailable", {
      result: { point, task, decision: null, asked: false, switch_enabled: null },
      scope: { requested: point, completed: [], not_completed: [point] },
      sources: [],
      gaps: [settingsGap, "no prompt was issued because the switch state could not be determined — report this to Human (据实声明 · ldvh-root 的 claim-bound 条目; this is not a stop condition, since the two review asks are 征询 outside any Human Gate — gate-consult-system-foundation 的 answer-means 条目); do not treat it as a configured skip"],
      verification: { checks: ["point-closed-set", "switch-read"], passed: false },
      follow_up: ["report the unavailable switch state to Human; do not claim the review was skipped by configuration; do NOT pause the work over this — gate-consult-system-foundation 的 answer-means 条目 says the ask neither grants nor suspends"],
    });
  }
  const enabled = askEnabledFor(settings, point);
  const known = point === "pre-action"
    ? settings?.preActionKnown !== false
    : settings?.postWorkKnown !== false;
  if (!enabled && (!known || settings === null)) {
    return envelope("review-ask", "unavailable", {
      result: { point, task, decision: null, asked: false, switch_enabled: null },
      scope: { requested: point, completed: [], not_completed: [point] },
      sources: [],
      gaps: [
        ...(settingsGap === null ? [] : [settingsGap]),
        "the switch state is not set in the configuration — it is **not** the same as the switch being off, so no prompt was issued; report this to Human (据实声明 · ldvh-root 的 claim-bound 条目; not a stop condition — the two review asks are 征询 outside any Human Gate, gate-consult-system-foundation 的 answer-means 条目)",
      ],
      verification: { checks: ["point-closed-set", "switch-read"], passed: false },
      follow_up: ["report the unset switch state to Human; do not claim the review was skipped by configuration; do NOT pause the work over this — gate-consult-system-foundation 的 answer-means 条目 says the ask neither grants nor suspends"],
    });
  }

  const mode = reviewAskMode(settings, point);
  if (mode.mode === "silent") {
    const dispatch = await prepareIndependentDispatch(point, task, args, exec, deps);
    const notice = dispatch.gap === null
      ? silentRunNotice({ point, task })
      : "【静默执行】收口前复核已按设置跳过询问。暂存交接未生成，修复交接缺口后可派发代理。";
    return envelope("review-ask", dispatch.gap === null ? "completed" : "partial", {
      result: {
        point,
        task,
        decision: "silent",
        asked: false,
        switch_enabled: true,
        silent_run: true,
        ...dispatch.fields,
        notice,
        ...(candidateBasis === null ? {} : { candidate_basis: candidateBasis }),
      },
      scope: { requested: point, completed: [point], not_completed: [] },
      sources: [],
      gaps: dispatch.gap === null ? [] : [dispatch.gap],
      verification: {
        checks: ["point-closed-set", "switch-read"],
        passed: dispatch.gap === null,
      },
      follow_up: [
        ...(dispatch.gap === null ? [spawnGuidance] : [RETRY_STAGED_DISPATCH]),
        "**在交付说明里原样引用 result.notice 那一行**：静默指的是不问，不是不留痕——不写这一行，Human 事后无从判断这轮到底派没派代理（据实声明 · `ldvh-root` 的 `claim-bound` 条目）",
        ...(dispatch.gap === null ? ["拿到结论后先自己核一遍再采纳：复核体也可能错，但它给的是证据而非结论"] : []),
      ],
    });
  }

  const seam = deps?.hostSeams;
  if (typeof seam?.requestReviewAsk !== "function") {
    return envelope("review-ask", "unavailable", {
      result: { point, decision: null, asked: false },
      scope: { requested: point, completed: [], not_completed: [point] },
      sources: [],
      gaps: ["the host question seam (requestReviewAsk) is not available in this composition, so no prompt could be issued — report to Human (`ldvh-root` 的 `stop-conditions` 条目); do not substitute a self-asserted answer"],
      verification: { checks: ["seam-availability"], passed: false },
      follow_up: ["report the unavailable seam to Human; do not claim the review was arranged or skipped"],
    });
  }

  if (enabled !== true) {
    return envelope("review-ask", "completed", {
      result: {
        point, task, decision: null, asked: false, switch_enabled: false,
        ...(candidateBasis === null ? {} : { candidate_basis: candidateBasis }),
      },
      scope: { requested: point, completed: [], not_completed: [] },
      sources: [],
      gaps: [
        ...(settingsGap === null ? [] : [settingsGap]),
        "switch_off: the corresponding setting is closed, so no prompt was issued by design (打开才有). No review is arranged — that is the configured behaviour, not a failure.",
      ],
      verification: { checks: ["point-closed-set", "switch-read"], passed: true },
      follow_up: [
        "本次不安排独立把关：直接推进，主控自查仍在（`ldvh-root` 的 `required-checks` 条目）。若你想启用，请在 LDVH 设置里打开对应的把关询问开关。",
      ],
    });
  }

  const outcome = await seam.requestReviewAsk({
    point,
    task,
    candidate_summary: candidateSummary,
    conclusion_summary: conclusionSummary,
    enabled,
    recordDecision: args?.record_decision,
    timeoutEnabled: settings?.timeoutEnabled === true,
    timeoutSeconds: settings?.timeoutSeconds,
    agent: exec?.agent,
    signal: exec?.signal,
    callId: exec?.callId,
  });

  const explicit = args?.record_decision;
  if ((explicit === REVIEW_ASK_ANSWERS.REVIEW || explicit === REVIEW_ASK_ANSWERS.SELF || explicit === REVIEW_ASK_ANSWERS.SKIP)
    && typeof outcome?.fingerprint === "string"
    && typeof seam.recordReviewAskDecision === "function") {
    const recorded = await seam.recordReviewAskDecision({
      fingerprint: outcome.fingerprint,
      point,
      answer: explicit,
      ...(task === null ? {} : { task }),
    });
    outcome.decision = explicit;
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

  const asked = outcome?.asked === true;
  const decision = outcome?.decision ?? null;
  const needsAskQuestion = decision === null && outcome?.needs_ask_question === true;
  const dispatch = decision === REVIEW_ASK_ANSWERS.REVIEW ? await prepareIndependentDispatch(point, task, args, exec, deps) : null;
  const dispatchGap = dispatch?.gap ?? null;
  const gaps = [];
  if (settingsGap !== null) gaps.push(settingsGap);
  if (mode.silentUnknown) {
    gaps.push("the silent-run switch could not be read, so the question was asked as usual instead of being skipped by silence — this is a fallback, not a Human decision (据实声明 · `ldvh-root` 的 `claim-bound` 条目)");
  }
  if (outcome?.recordError !== undefined) gaps.push(`the answer could not be recorded (${outcome.recordError}) — a retry will ask again`);
  if (outcome?.reason !== undefined && decision === null) gaps.push(outcome.reason);
  if (dispatchGap !== null) gaps.push(dispatchGap);

  return envelope("review-ask", decision === null || dispatchGap !== null ? "partial" : "completed", {
    result: {
      point,
      task,
      decision,
      asked,
      reused: outcome?.reused === true,
      ...(needsAskQuestion ? { needs_ask_question: true, question: outcome.question, options: outcome.options } : {}),
      ...(outcome?.timed_out === true ? { timed_out: true, timeout_seconds: outcome.timeout_seconds } : {}),
      ...(outcome?.custom_note === undefined ? {} : { custom_note: outcome.custom_note }),
      ...(outcome?.fingerprint === undefined ? {} : { fingerprint: outcome.fingerprint }),
      switch_enabled: enabled,
      ...(candidateBasis === null ? {} : { candidate_basis: candidateBasis }),
      ...dispatch?.fields,
      ...(decision === REVIEW_ASK_ANSWERS.SELF ? { self_review_template: selfReviewDispatchTemplate(point, {
        task,
        claims: args?.claims,
        evidence: args?.evidence,
      }) } : {}),
      ...(outcome?.at === undefined ? {} : { recorded_at: outcome.at }),
    },
    scope: {
      requested: point,
      completed: decision === null ? [] : [point],
      not_completed: decision === null ? [point] : [],
    },
    sources: [{ kind: "host-service", path: "userQuestions" }],
    gaps,
    verification: {
      checks: ["point-closed-set", "switch-read", "answer-distinguishable"],
      passed: decision !== null && dispatchGap === null,
    },
    follow_up: dispatchGap !== null ? [RETRY_STAGED_DISPATCH] : decision === REVIEW_ASK_ANSWERS.REVIEW
      ? [
        spawnGuidance,
        "模板已随本结果的 review_template 返回：五块结构（对象描述／声称做到的事逐条／重点查的面／硬性约束／输出格式）。**「声称做到的事」是最关键的一块——漏写它，复核体只能猜，也就无从核对**",
        "拿到结论后先自己核一遍再采纳：复核体也可能错，但它给的是证据而非结论",
      ]
      : decision === REVIEW_ASK_ANSWERS.SELF
        ? [
          "Human 选择主控自己做这次核对：self_review_template 已返回（与代理那份同任务要求，措辞去掉「独立」）。主控亲自按它的重点面实做一遍，不派 subagent",
          "这是硬要求：在交付里逐条写明核对了什么、依据落在哪个文件:行号或规范条目、结论与残留风险；不得以「已自查」一句带过",
          "如实标注少了独立性这一层：措辞用「主控自审／自查」，不得写成「独立审查/独立复核结论」；这是用独立性换一次子代理往返的取舍",
        ]
        : decision === REVIEW_ASK_ANSWERS.SKIP
        ? ["Human 明确选择不安排独立把关；直接推进，主控自查仍在（`ldvh-root` 的 `required-checks` 条目）"]
        : needsAskQuestion
          ? [
            codex
              ? "在 Codex 对话中呈现 question 和 options，收到 Human 选择后用 record_decision 记录。"
              : "请原样使用 result.question 与 result.options 调用宿主 `ask_question` 向 Human 征询（不自行改写题面，不带 `detail`），取得选择后用 `record_decision`（review / self-review / skip）再调一次 `ldvh_review_ask` 显式留痕",
            ...(point === REVIEW_ASK_POINTS.POST_WORK && args?.bind_staged_content === true ? ["再次调用时保留 bind_staged_content 和原 claims。"] : []),
            "若仍未取得答复（answer-means 条目）：不得把沉默当作 skip，也不得据此暂停整件工作，按既有路径继续并在交付说明中如实写明「未取得该处答复」",
          ]
        : outcome?.timed_out === true
          ? [
            `倒计时 ${outcome.timeout_seconds}s 到点，未取得答复——这不是 Human 的 skip 或 review 决定，未写入答复留痕（gate-consult-system-foundation 的 answer-means 条目）；按既有路径直接推进，主控自查仍在`,
            "在交付说明中如实写明「该处倒计时到点、未取得答复、已直接推进」；不得把超时当作 Human 的明确答复，也不得据此停下整件工作",
            "同内容下次仍会问（未取得答复不是答复）；若 Human 事后在残留卡片上点了选项，因 LDVH 自有工具的晚到答复不在宿主投影内，可能投递不到——如需明确决定请重新提请",
          ]
          : outcome?.custom_note !== undefined
            ? [
              "未取得答复（answer-means 条目：答复只表明「被问过并给出三档中的哪一档」，没有答复即没有决定，不得读成 skip）；但 Human 在自由输入框写了字，见 result.custom_note —— 逐字读它并纳入本轮判断，不要当成跳过",
              "该自由文本不是 review/self-review/skip 答复，不改变 decision=null；如需明确决定请重新提请",
              "未取得答复**不放行也不暂停**（gate-consult-system-foundation 的 answer-means 条目）：按既有路径继续，并在交付说明中如实写明「未取得该处答复」；不得把沉默当作 skip，也不得据此停下整件工作",
            ]
          : ["未取得答复：按 answer-means 条目不得把沉默当作 skip（没有答复即没有决定）；也**不得据此暂停**——两处请示是须人决定事项之外的征询，答复不是行动放行的前提；按既有路径继续，并在交付说明中如实写明「未取得该处答复」"],
  });
}
