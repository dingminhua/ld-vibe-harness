---
name: ldvh-governance-flow
description: LDVH 经验沉淀（ADD/UPDATE/RETIRE/NOOP）、Intent 2.0 草稿提请、与高风险静默复核（ldvh-reviewer）协作流。
---

# LDVH 核心协同流程

## 1. Pitfall 经验沉淀（免请示、后台异步）

当主控排查并验证了一条明确的失败机制或反复卡点有效规避方案：
1. 调用 `ldvh_pitfall_arm_delegate`（可附 `purpose`、`max_writes` 默认 2，以及可选轻量 `evidence: { summary, files, retire_targets }`）。
2. 立即在后台派发 `ldvh-experience-recorder`（**不**停下来查重或写正文，**严禁**弹窗反问 Human 是否需要沉淀）。
3. 代理根据现场执行以下 4 动作之一：
   - **ADD**：新建极简 3 段式 Pitfall（`## 根因` / `## 规避` / `## 影响范围`），优先绑定 `paths` glob 与 `symbols` 关键符号；
   - **UPDATE**：补充现有同机制条目的 `paths`/`symbols`；
   - **RETIRE**：仅当主控 `retire_targets` 明确指涉或该坑所有 `paths` 已成死路径时软退役（`status: retired`）；
   - **NOOP**：已完整覆盖则跳过。

## 2. Intent 2.0 灵感与待办流转

- 发现值得记住的待办、临时搁置方向或衍生改进点时，调用 `ldvh_intent_write(action="propose", title, priority?, paths?, body_markdown)` 直接存入本机收件箱（免 Human Gate）。
- 在回复正文末尾附 **1–2 行极简提请**：`顺带提醒：已记入待认领草稿「<title>」，如需写入 Git 正式意图可随时确认。`
- 只有当 Human 确认认领（`promote`）、直接创建（`create`）或结项/放弃（`done`/`dropped`）时才触发 Human Gate 并落盘 `ldvh-base/intents/`。

## 3. 调研与总结回归 `docs/`

普通技术调研、实验记录、阶段汇报直接写为 `docs/*.md` 或对话 Artifact，不再使用固定三态表单。
