---
title: Antigravity弹窗Duration行致解析失败
status: active
scope: 运行于 Antigravity 宿主且经 hooks/hook-engine.js 的 parseStrictAskAnswerLine 解析 ask_question 工具回执的场景（涵盖 Human Gate 与把关请示）。
trigger_signal: 修改 hooks/hook-engine.js 的 parseStrictAskAnswerLine、extractHumanGateAnswer 或 extractAskAnswerFromTranscript，或 Antigravity 宿主变更 ask_question 回执元数据格式时
object_uid: 26ff7c66-726b-46b7-bad8-c7ce55dfc70e
fact_type_key: pitfall
created_at: 2026-12-09T08:20:38.444Z
change_log:
  - at: 2026-12-09T08:20:38.444Z
    provider: antigravity
    model: gemini-4-hydrogen-medium
    summary: 记录 Antigravity ask_question 长耗时回执含 Duration 行导致解析失败的经验
paths:
  - hooks/hook-engine.js
---

# Antigravity弹窗Duration行致解析失败

## 症状

在 Antigravity 宿主中触发 Human Gate 或把关请示 `ask_question` 弹窗后，用户思考较长时间再点击确认选项（如 `A1: 确认执行`），但系统仍判定未取得确认：`extractHumanGateAnswer` 返回 `null`，`PostToolUse` 与 `PreToolUse` 均未能生成 `grant`，导致受控写入工具被持续拦截并要求重复弹窗（形成死循环）。

## 触发条件

1. 运行在 Antigravity 宿主下，通过 `hooks/hook-engine.js` 解析 `ask_question` 工具的 `GENERIC / DONE` 回执 `content`。
2. 用户响应耗时较长（实测如 `59s`、`1m22s`），宿主在回执 `content` 的 `Created At:` 与 `Completed At:` 之后额外注入一行 `Duration: <耗时>`：
   ```text
   Created At: 2026-12-09T16:17:09+08:00
   Completed At: 2026-12-09T16:18:09+08:00
   Duration: 59s
   A1: 确认执行
   ```
   （对比：快速响应如 `9s` 时回执仅含 `Created At:`、`Completed At:` 与 `A1: ...`，可正常放行。）

## 根因

`hooks/hook-engine.js` 第 597-609 行的 `parseStrictAskAnswerLine` 函数仅在第 603 行过滤了 `/^(?:Created At|Completed At):/`，未过滤 `Duration:` 元数据行。当回执中出现 `Duration: 59s` 时，`meaningfulLines` 变为 2 行（`["Duration: 59s", "A1: 确认执行"]`），触发第 604 行 `if (meaningfulLines.length !== 1) return null;`，使 `extractHumanGateAnswer`（L841-L870）与 `extractAskAnswerFromTranscript`（L637-L674）均返回 `null`。

## 解决

在 `hooks/hook-engine.js` 第 603 行 `parseStrictAskAnswerLine` 的过滤条件中同步排除 `Duration:` 元数据行（例如改为 `/^(?:Created At|Completed At|Duration):/`），并补充含 `Duration:` 行的单元测试覆盖。

## 规避

在修复合入并重新同步插件前，若在 Antigravity 宿主下触发 `ask_question` 弹窗，尽量快速完成选项点击以避免宿主注入 `Duration:` 行；若已因长耗时导致重复拦截，可由用户快速重选一次以跳过 `Duration:` 行注入。

## 验证

1. 单元测试：构造包含 `Created At:`、`Completed At:`、`Duration: 59s` 与 `A1: 确认执行` 的回执文本，验证 `parseStrictAskAnswerLine`、`extractHumanGateAnswer` 与 `extractAskAnswerFromTranscript` 能正确解析并返回目标选项而非 `null`。
2. 宿主实测：在 Antigravity 宿主中等待超过 1 分钟后点击 `ask_question` 确认选项，确认能正常生成 `grant` 并放行受控写入工具，不再重复弹窗。

## 影响与适用范围

运行于 Antigravity 宿主且经 hooks/hook-engine.js 的 parseStrictAskAnswerLine 解析 ask_question 工具回执的场景（涵盖 Human Gate 与把关请示）。

具体涉及 `hooks/hook-engine.js` 中的 `parseStrictAskAnswerLine`（L597-L609）、`extractAskAnswerFromTranscript`（L637-L674）及 `extractHumanGateAnswer`（L841-L870）。
