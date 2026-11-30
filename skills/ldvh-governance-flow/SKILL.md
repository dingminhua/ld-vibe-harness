---
name: ldvh-governance-flow
description: LDVH 的把关与积累协作流程：行动前请示是否安排代理审核方案、收口前请示是否安排代理复核结果、遇到不掌握的外部信息先内查再请示联网调查；以及把踩坑沉淀为经验、把重复卡点记为摩擦。处理复杂任务、需要独立审核/复核、需要联网调查、或想沉淀经验与摩擦时使用。
---

# LDVH 把关与积累

七个业务系统里，这里覆盖“协调 Coding”的四项：把关请示、调研吸收、经验积累、摩擦销账。前提是项目已受管辖（`ldvh_resolve_governance_scope` = `governed`）。

## 一、把关请示（三处）

只有对应开关打开才发起；三处都是**征询**，不是门禁：答复不是行动放行的前提，也不使行动暂停，未取得答复就按原路径继续并如实说明。

| 时点 | 工具 | 问的是 |
| :--- | :--- | :--- |
| 方案已成形、尚未产生副作用 | `ldvh_review_ask`，`point=pre-action`（须带 `candidate_summary`，1–200 字） | 是否安排独立代理审核这个方案 |
| 工作做完、尚未形成完成声明 | `ldvh_review_ask`，`point=post-work`（须带 `conclusion_summary`，1–200 字） | 是否安排独立代理复核已做的工作 |
| 遇到自己不掌握的外部信息 | `ldvh_research_consult` 或 `ldvh_review_ask(point="research")` | 是否联网调查（先查内部，未命中才请示） |

**什么算“复杂任务”**：建立或修改结构性事物、存在多个可选路径的选型、方向可能与既定决策冲突。纯调研取证、纯受控提交、对既有事实对象的受控操作不必问。

**怎么问**：
1. 调用工具。返回 `decision`：`review`（代理审核/复核）/ `self-review`（主控自审/自查）/ `skip`（直接推进）/ `silent`（静默执行，已给派发模板）/ `null`（未取得答复）。
2. 若工具要求你向 Human 提问，用宿主的 `ask_question` 原样传入工具返回的 `question` 与三选一 `options`（行动前：`代理审核` / `主控自审` / `直接推进`，收口前：`代理复核` / `主控自查` / `直接推进`；不自行改写题面，不带 `detail`），Human 作答后，用 `record_decision=review|self-review|skip` 再调一次 `ldvh_review_ask` 显式留痕。
3. 决定安排时，按返回的 `review_template` 派**零上下文**独立子代理：
   - 方案审核：`ldvh-pre-action-reviewer`
   - 结果复核：`ldvh-post-work-reviewer`
   - 联网调查：`ldvh-researcher`
   不要用会继承全部上下文的 fork 方式，否则独立性不成立。
4. 拿到结论后先自己核一遍再采纳；`silent` 时在交付说明里原样引用 `result.notice`。

## 二、积累经验（Pitfall）

触发信号：解决了一个非显而易见的坑、踩到工具/环境的雷、被复核代理指出了根因。**主控不自行查重、不亲自落笔**：

1. 在主线工作交付之后，调用 `ldvh_pitfall_arm_delegate` 授权下一个子代理（单次、15 分钟窗口）。
2. 后台派发 `ldvh-experience-recorder`，把失败机制材料交给它：症状、触发条件、根因、解决、规避、验证、影响范围。由代理自行查重并直接 `ldvh_pitfall_write(action="create")` 落盘（子代理只能创建，不能改动或废弃既有经验），派完即撒手。

## 三、发现摩擦（Friction）

触发信号：规则与实现互相打架、某个脚本反复出错、某个门禁老误拦、同一件事反复返工。**主控只转发有界材料（原话＋定位），不占用主控上下文**：

- 后台派发 `ldvh-friction-recorder`，把阻碍原话与定位交给它；派完即撒手。
- 由代理自行查重并调用 `ldvh_friction_record_observation` 写入临时观察缓冲（严禁代理直接调用 `ldvh_friction_write`）；同一 `group` 累计 >= 3 次时，工具内部会自动以**代理会话签名**晋升为待修 Friction 账目（已有 open 账目时由代理传 `target_uid` 做补充计数）。
- 仅在无子代理接口的宿主（如 Codex / Claude Code）才退化为由主控直接调用 `ldvh_friction_record_observation`；要关闭账目走 `ldvh_friction_write`。

## 纪律

- 不替 Human 回答任何请示；`null` 不是 `skip`。
- 不为了“看起来负责”而对简单任务一律请示（那会把机制变成噪音）。
- 只陈述工具返回与实测验证过的事实。
