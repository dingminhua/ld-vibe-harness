
import { recallForAction } from "./source-recall.js";

export const CONSULT_POINT = "research";

export const CONSULT_ANSWERS = Object.freeze({
  RESEARCH: "research",
  SKIP: "skip",
});

export const INTERNAL_LOOKUP_TYPES = Object.freeze(["pitfall", "report", "norm"]);

export const INTERNAL_LOOKUP_LIMIT = 8;

export const RESEARCH_TOOL_NAME = "ldvh_research_consult";

export const RESEARCH_OPERATION_SUMMARY = [
  "「联网调查（把关请示第三处 / 33 号调研吸收）」入口：遇到依赖外部信息而自己不掌握的问题时先调本工具，不要跳过内部核查直接开外部检索。",
  "先在内部事实源（Pitfall / Report / Norm）做确定性词面匹配：有强命中就直接返回内部候选（未传 internal_gap 时早退）；未命中只代表「机械召回未命中」，不代表内部没有，须再用 ldvh_pitfall_list / ldvh_report_list / ldvh_norm_list 补检。",
  "两条触发路径：① AI 主控自查发现问题复杂、内部未调查过且联网调查更有帮助时，在内部无可用结论（或带 internal_gap）且开关开启时，向 Human 征询二选一「联网调查／不调查」；② Human 主动要求调查时传 human_requested=true，不受开关限制、先查内部后免重复请示直接进入。",
  "获准或 Human 主动要求后，返回主控联网调研执行指引（research_template），由**主控亲自执行完整调研工序**（检索取证、三态引证、收敛判定，以及按需走 ldvh_report_session / ldvh_report_write 落盘与下游方案衔接）；ldvh-researcher 仅作按需可选的局部辅助。征询不是 Gate，未得答复照常推进并如实说明。",
].join("\n");

function trimmed(value) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function normalizeInlineFragment(value) {
  const raw = trimmed(value);
  if (raw === null) return null;
  const collapsed = raw.replace(/\s*\r?\n\s*/g, " ").trim();
  const stripped = collapsed.replace(/[。，,；;？?]+$/u, "");
  return stripped.length > 0 ? stripped : collapsed;
}

export function buildResearchFingerprintTask({ need, purpose, scope, keywords } = {}) {
  return [need, purpose, scope, ...(Array.isArray(keywords) ? keywords : [])]
    .filter((part) => typeof part === "string" && part.trim().length > 0)
    .map((part) => part.trim())
    .join(" | ");
}

export function buildInternalQuery({ need, keywords, scope } = {}) {
  const parts = [];
  const subject = trimmed(need);
  if (subject !== null) parts.push(subject);
  if (Array.isArray(keywords)) {
    for (const keyword of keywords) {
      const value = trimmed(keyword);
      if (value !== null) parts.push(value);
    }
  }
  const extra = trimmed(scope);
  if (extra !== null) parts.push(extra);
  return parts.join(" ");
}

export async function internalLookup({ root, need, keywords, scope, limit } = {}) {
  const query = buildInternalQuery({ need, keywords, scope });
  if (query === "") {
    return { ok: false, error: { code: "consult/no_query", message: "内部查找需要至少一个可匹配的描述（need 或 keywords）" } };
  }
  const recall = await recallForAction({
    action: query,
    types: [...INTERNAL_LOOKUP_TYPES],
    includeSpecs: false,
    limit: Number.isInteger(limit) && limit > 0 ? limit : INTERNAL_LOOKUP_LIMIT,
    root,
  });
  if (recall?.ok !== true) {
    return { ok: false, error: recall?.error ?? { code: "consult/recall_failed", message: "内部查找没有返回可判定结果" } };
  }
  const facts = Array.isArray(recall.facts) ? recall.facts : [];
  const gaps = Array.isArray(recall.gaps) ? recall.gaps : [];
  const sourceUnread = gaps.some((gap) => typeof gap === "string" && gap.includes("事实源不可读"));
  const hits = facts.map((card) => ({
    type: card.type ?? null,
    object_uid: card.objectUid ?? card.ref ?? null,
    title: card.title ?? null,
    status: card.status ?? null,
    path: card.path ?? null,
    excerpt: card.excerpt ?? null,
    match_reason: card.hitReason ?? null,
    weak_hit: card.weakHit === true,
  }));
  return {
    ok: true,
    query,
    hits,
    counts: recall.counts ?? null,
    completeness: recall.recallCompleteness ?? null,
    source_read: !(sourceUnread || recall.recallCompleteness === "unavailable"),
    gaps,
    proves_applicability: false,
    coverage_note: "命中与不命中都不证明适用：机械召回是确定性词面匹配，换个说法就会漏，未命中也不代表没有同类经验（34 §12）",
  };
}

export function classifyInternalHits(hits) {
  const list = Array.isArray(hits) ? hits : [];
  const strong = list.filter((hit) => hit.weak_hit !== true);
  const weak = list.filter((hit) => hit.weak_hit === true);
  return {
    strong,
    weak,
    usable: strong.length > 0,
    note: strong.length > 0
      ? "内部有实质命中（强命中），构成可用的内部结论候选"
      : (weak.length > 0
        ? "内部只有弱命中（通用词／单字碰撞），不构成「内部已有可用结论」——按 34 §12，弱命中与未命中同样不证明适用"
        : "内部未命中"),
  };
}

export function composeConsultQuestion({ need, purpose, scope } = {}) {
  const subject = normalizeInlineFragment(need) ?? "这件事";
  const goal = normalizeInlineFragment(purpose);
  const extra = normalizeInlineFragment(scope);
  if (goal !== null && extra !== null) {
    return { question: `LDVH 联网调查 - 是否联网查证：${subject}？（用途：${goal}；范围：${extra}）` };
  }
  if (goal !== null) {
    return { question: `LDVH 联网调查 - 是否联网查证：${subject}？（用途：${goal}）` };
  }
  if (extra !== null) {
    return { question: `LDVH 联网调查 - 是否联网查证：${subject}？（范围：${extra}）` };
  }
  return { question: `LDVH 联网调查 - 是否联网查证：${subject}？` };
}

const RESEARCH_DISCIPLINE = [
  "## 调研工序硬性约束",
  "",
  "- **证据阶段先只取证、不边查边改**：完成证据搜集与收敛判定前，不把未证实线索直接当作代码改动或规范修改依据。",
  "- **每条结论都要有可回指的外部来源**：HTTP(S) URL + 锚点 + 逐字摘录。找不到就说找不到，不要用记忆或推断冒充检索结果。",
  "- **三态如实标注**：已证实（confirmed）、未证实（uncertain）、缺口（gap）——「查不到」本身就是结论，不得用近似材料顶替。",
  "- **区分来源性质**：官方文档、规范原文与一手源码优先；博客、论坛、issue 只作线索，须标明其权威性限度。",
  "- **收敛与工序完整**：按充分 / 零增益 / 轮次触顶（小范围 <= 2 轮、大范围 <= 4 轮）做收敛判定；需要跨会话复用或落盘时，走完 `ldvh_report_session`（`create -> submit-round -> audit-citation -> check-delivery -> finalize`）与 `ldvh_report_write`（`report_form=\"research\"`）。",
];

const RESEARCH_OUTPUT_FORMAT = [
  "## 证据整理与记录格式",
  "",
  "按轮次整理每条发现，字段如下：",
  "",
  "- **statement**：一句话事实断言（先只陈述事实，不写方案取舍语气）",
  "- **state**：confirmed / uncertain / gap",
  "- **evidence**（仅 confirmed）：text 逐字摘录、source 完整 HTTP(S) URL、anchor 可定位锚点、confidence high/medium/low",
  "- **issue** / **reason**（仅 uncertain）：悬而未决之处与原因",
  "- **description** / **priority**（仅 gap）：缺口描述与优先级 high/medium/low",
  "",
  "每轮结束核对：本轮新增了哪些已证实事实、还剩哪些缺口、是否满足收敛条件或需要换检索路径；整体结论、证据完整性与交付由主控负最终责任。",
];

export function composeResearchDispatchTemplate({ need, purpose, scope, subQuestions, keywords } = {}) {
  const subject = trimmed(need) ?? "（未提供调研问题——请先界定具体要查清的外部事实，不要自行编造）";
  const goal = trimmed(purpose);
  const extra = trimmed(scope);
  const subs = Array.isArray(subQuestions)
    ? subQuestions.filter((item) => typeof item === "string" && item.trim().length > 0).map((item) => item.trim())
    : [];
  const terms = Array.isArray(keywords)
    ? keywords.filter((item) => typeof item === "string" && item.trim().length > 0).map((item) => item.trim())
    : [];
  const lines = [];
  lines.push("# 联网调研执行指引（33 号调研吸收 · 主控完整工序）");
  lines.push("");
  lines.push("由**主控亲自执行完整调研工序**（检索取证、三态整理与逐字引证、收敛判定，以及按需走受控报告落盘与后续方案衔接），不强制外包给零上下文子代理；`ldvh-researcher` 仅作为主控按需拆分局部有界检索子任务时的可选辅助。");
  lines.push("");
  lines.push("## 调研问题");
  lines.push("");
  lines.push(subject);
  lines.push("");
  if (goal !== null) {
    lines.push("## 这次查证服务于哪个判断");
    lines.push("");
    lines.push(goal);
    lines.push("");
  }
  if (extra !== null) {
    lines.push("## 范围限定");
    lines.push("");
    lines.push(extra);
    lines.push("");
  }
  if (subs.length > 0) {
    lines.push("## 子问题（每条都要有覆盖）");
    lines.push("");
    subs.forEach((item, index) => lines.push(`${index + 1}. ${item}`));
    lines.push("");
  }
  if (terms.length > 0) {
    lines.push("## 建议检索词");
    lines.push("");
    lines.push(terms.join("、"));
    lines.push("");
  }
  lines.push("## 阶段边界提醒");
  lines.push("");
  lines.push("- **证据结论先于方案取舍**：先把三态证据与来源整理收敛，再进入后续方案设计与收敛（04 §6.1），不要把单条未验证线索直接写成方案结论。");
  lines.push("- **按需走受控落盘**：若结论需跨会话复用，通过 `ldvh_report_session` 与 `ldvh_report_write`（`report_form=\"research\"`）落盘，并完成写后回读。");
  lines.push("- **查不到也是有效结论**：换检索路径仍查不到时如实记为 `gap`，不要用推测补空白。");
  lines.push("");
  lines.push(...RESEARCH_DISCIPLINE);
  lines.push("");
  lines.push(...RESEARCH_OUTPUT_FORMAT);
  return lines.join("\n");
}

export function researchDispatchTemplate(inputs = {}) {
  return {
    point: CONSULT_POINT,
    kind: "online-research",
    prompt: composeResearchDispatchTemplate(inputs),
  };
}

export function internalHitLines(hits) {
  return (Array.isArray(hits) ? hits : []).map((hit, index) => {
    const uid = hit.object_uid ?? "(无 uid)";
    const title = hit.title ?? "(无标题)";
    const reason = hit.match_reason ?? "";
    return `${index + 1}. [${hit.type ?? "?"}] ${uid} ${title}${reason === "" ? "" : ` —— ${reason}`}`;
  });
}
