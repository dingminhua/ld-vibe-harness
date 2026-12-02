---
name: ldvh-governance-flow
description: LDVH 的把关与积累协作流程：行动前请示是否安排代理审核方案、收口前请示是否安排代理复核结果、主控自查遇复杂难题且内部未查过时主动请示是否联网调查（获准后主控亲自调研；Human 主动要求调研时不重复请示）；以及把已验证的踩坑与反复卡点规避沉淀为经验。处理复杂任务、需要独立审核/复核、需要联网调查、或想沉淀经验时使用。
---

# LDVH 把关与积累

六个业务系统里，这里覆盖“协调 Coding”的三项：把关请示、调研吸收、经验积累。前提是项目已受管辖（`ldvh_resolve_governance_scope` = `governed`）。

## 一、把关请示（三处）

AI 主动提请仅在对应开关打开时发起（Human 主动要求联网调查时免请示，不受第三处开关限制，仍先查内部避免重复）；三处请示都是**征询**，不是门禁：答复不是行动放行的前提，也不使行动暂停，未取得答复就按原路径继续并如实说明。

| 时点 | 工具 | 问的是 |
| :--- | :--- | :--- |
| 方案已成形、尚未产生副作用 | `ldvh_review_ask`，`point=pre-action`（须带 `candidate_summary`，1–200 字） | 是否安排独立代理审核这个方案 |
| 工作做完、尚未形成完成声明 | `ldvh_review_ask`，`point=post-work`（须带 `conclusion_summary`，1–200 字） | 是否安排独立代理复核已做的工作 |
| 主控自查遇复杂问题、内部未查过且联网更有帮助（或 Human 主动要求调研） | `ldvh_research_consult` 或 `ldvh_review_ask(point="research")`（Human 主动要求时传 `human_requested=true`） | AI 主动发起时请示「联网调查／不调查」（先查内部，无可用结论或带 `internal_gap` 才请示）；Human 主动要求时先内查后免请示直接由主控调研 |

**什么算“复杂任务”**：建立或修改结构性事物、存在多个可选路径的选型、方向可能与既定决策冲突。纯调研取证、纯受控提交、对既有事实对象的受控操作不必问。

**怎么问**：
1. 调用工具。前两处返回 `decision`：`review`（代理审核/复核）/ `self-review`（主控自审/自查）/ `skip`（直接推进）/ `silent`（静默执行，已给派发模板）/ `null`（未取得答复）；第三处返回 `decision`：`research`（同意联网调查，或 Human 主动要求 `human_requested=true` 免请示直接进入）/ `skip`（不调查）/ `null`（未取得答复、开关关闭或内部强命中）。
2. 若工具要求你向 Human 提问，用宿主的 `ask_question` 原样传入工具返回的 `question` 与 `options`（行动前三选一：`代理审核` / `主控自审` / `直接推进`；收口前三选一：`代理复核` / `主控自查` / `直接推进`；第三处联网调查二选一：`联网调查` / `不调查`；不自行改写题面，不带 `detail`），Human 作答后，前两处用 `record_decision=review|self-review|skip`、第三处用 `record_decision=research|skip` 再调一次工具显式留痕。
3. 前两处决定安排独立代理时，按返回的 `review_template` 派**零上下文**独立子代理（不要用会继承全部上下文的 fork 方式，否则独立性不成立）：
   - 方案审核：`ldvh-pre-action-reviewer`
   - 结果复核：`ldvh-post-work-reviewer`
4. 第三处获准（`decision="research"`）或 Human 主动要求调研时，由**主控亲自执行完整调研工序**（按返回的 `research_template` 检索取证、整理三态证据与逐字引证、收敛判定，并按需走完 `ldvh_report_session` / `ldvh_report_write` 落盘与后续方案衔接），以保证主线工序完整；`ldvh-researcher` 仅作为主控按需拆分的局部有界辅助取证代理，不强制外包。
5. 前两处拿到代理结论后先自己核一遍再采纳；`silent` 时在交付说明里原样引用 `result.notice`。

在 Codex 中，工具会尝试通过原生 MCP 选择题征询。收到带 `decision` 的结果即可按决定执行。客户端未提供选择题时，在对话中呈现原题与选项，取得真实答复后再记录。派发时用 `spawn_agent`，指定下面对应的代理类型与 `fork_turns="none"`。只传入本次交接材料。

- 行动前审核使用 `ldvh-pre-action-reviewer`，收口前复核使用 `ldvh-post-work-reviewer`。
- 经验记录使用 `ldvh-experience-recorder`。先取得 `ldvh_pitfall_arm_delegate` 授权，由受信任的 SubagentStart Hook 将授权绑定到该子会话。

需要让收口复核精确对应一次受控提交时，先确定暂存区，再在复核请示中传 `bind_staged_content=true` 与逐条 `claims`。将返回的 `review_handoff` 交给复核者。完成后用 `ldvh_review_receipt` 记录逐条结论与证据，并在预检中显式带回执核对暂存内容。

## 二、积累经验（Pitfall）

触发信号：解决了一个非显而易见的坑、踩到工具/环境的雷（含已验证有效的临时规避方案）、或被复核代理指出了根因。**主控不自行查重、不亲自落笔**：

1. 在主线工作交付之后，调用 `ldvh_pitfall_arm_delegate` 授权下一个子代理（单次、15 分钟窗口）。
2. 后台派发 `ldvh-experience-recorder`，把失败机制材料交给它：症状、触发条件、根因、解决、规避、验证、影响范围。由代理自行查重并直接 `ldvh_pitfall_write(action="create")` 落盘（子代理只能创建，不能改动或废弃既有经验），派完即撒手。

可将失败输出、复现位置与步骤、验证方法及结果作为授权工具的 `evidence` 传入。核对成功回执后，将其中的证据交给已授权代理。

## 三、报告沉淀与形态选型（Report）

Report 仅保留三种形态，创建时必填 `report_form` 且创建后不可变更：

| 形态（`report_form`） | 适用场景（何时写） | 记录方式与来源要求 | 固定 H2 骨架（不含 H1） |
| :--- | :--- | :--- | :--- |
| `research`（调研报告） | 调研外部资料、文档、API、框架或老仓库取证后收敛 | 至少 1 条 `urls`，三态证据＋逐字溯源锚点 | `研究问题 / 输入与边界 / [调查阶段] / 关键发现 / 未证实与缺口 / 建议 / 后续分流` |
| `summary`（总结报告） | 一系列工作或阶段性任务完成后梳理过程与结论 | 禁 `urls`；正文中逐字摘录内部证据并附 `来源：<kind>（<locator>）` 锚点 | `范围与目的 / 工作与结论 / 证据摘录 / 遗留与下一步` |
| `reference`（参考报告） | 记录对话或外部来源中得到、尚未验证/不确定的参考信息 | 禁 `urls`、`confirmed_statements` 必空、禁 `stopping_reason=sufficient`、至少 1 条 `uncertain`/`gaps`；不做内部锚点机械校验，正文写明出处与疑点 | `参考内容 / 出处与来源 / 记录理由 / 未验证与疑点 / 后续核验方向` |

不写报告的边界：独立代理审核/复核结论随当次交还与把关记录呈现；普通单步操作或进行中的搜索不创建报告。

## 纪律

- 不替 Human 回答任何请示；`null` 不是 `skip`。
- 不为了“看起来负责”而对简单任务一律请示（那会把机制变成噪音）。
- 只陈述工具返回与实测验证过的事实。
