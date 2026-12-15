---
name: ldvh-governance-flow
description: LDVH 的经验积累与报告沉淀协作流程：把已验证的踩坑与反复卡点有效临时规避转交后台子代理沉淀为 Pitfall，以及按 research/summary/reference 三形态记录 Report。需要沉淀经验或整理报告时使用。
---

# LDVH 经验与报告沉淀流程

五个业务系统里，这里覆盖“协调 Coding”的两项：调研吸收、经验积累。前提是项目已受管辖（`ldvh_resolve_governance_scope` = `governed`）。

## 一、积累经验（Pitfall）

触发信号：解决了一个非显而易见的坑、踩到工具/环境的雷（含已验证有效的临时规避方案）。**主控不自行查重、不亲自落笔，且常规创建免事前确认（严禁发 `ask_question` 或在正文反问 Human 是否沉淀；Human 保留事后废止权）**：

1. 发现即直接调用 `ldvh_pitfall_arm_delegate` 授权下一个子代理（单次、15 分钟窗口），**无需事前询问 Human 是否需要沉淀**（仅废止既有经验或归类存疑时才请示 Human）。
2. 后台派发 `ldvh-experience-recorder`，把失败机制材料交给它：症状、触发条件、根因、解决、规避、验证、影响范围。由代理自行查重并直接 `ldvh_pitfall_write(action="create")` 落盘（子代理只能创建，不能改动或废弃既有经验），派完即撒手，收到回执时顺手告知 Human。

可将失败输出、复现位置与步骤、验证方法及结果作为授权工具的 `evidence` 传入。核对成功回执后，将其中的证据交给已授权代理。在 Codex 中派发 `ldvh-experience-recorder` 时用 `spawn_agent` 并传 `fork_turns="none"`，由受信任的 `SubagentStart` Hook 将授权绑定到该子会话。

## 二、报告沉淀与形态选型（Report）

Report 仅保留三种形态，创建时必填 `report_form` 且创建后不可变更：

| 形态（`report_form`） | 适用场景（何时写） | 记录方式与来源要求 | 固定 H2 骨架（不含 H1） |
| :--- | :--- | :--- | :--- |
| `research`（调研报告） | 调研外部资料、文档、API、框架或老仓库取证后收敛 | 至少 1 条 `urls`，三态证据＋逐字溯源锚点 | `研究问题 / 输入与边界 / [调查阶段] / 关键发现 / 未证实与缺口 / 建议 / 后续分流` |
| `summary`（总结报告） | 一系列工作或阶段性任务完成后梳理过程与结论 | 禁 `urls`；正文中逐字摘录内部证据并附 `来源：<kind>（<locator>）` 锚点 | `范围与目的 / 工作与结论 / 证据摘录 / 遗留与下一步` |
| `reference`（参考报告） | 记录对话或外部来源中得到、尚未验证/不确定的参考信息 | 禁 `urls`、`confirmed_statements` 必空、禁 `stopping_reason=sufficient`、至少 1 条 `uncertain`/`gaps`；不做内部锚点机械校验，正文写明出处与疑点 | `参考内容 / 出处与来源 / 记录理由 / 未验证与疑点 / 后续核验方向` |

不写报告的边界：普通单步操作或进行中的搜索不创建报告。

## 三、受控提交复核回执（可选）

若已先产生独立核对结论与 `review_handoff`，提交前可通过 `ldvh_review_receipt` 记录逐条结论与证据，并在 `ldvh_precheck_git_commit` 中显式带回执核对当前暂存内容。

## 纪律

- 经验记录授权专用于 `ldvh-experience-recorder`，不自行查重或替其落盘。
- 只陈述工具返回与实测验证过的事实。
