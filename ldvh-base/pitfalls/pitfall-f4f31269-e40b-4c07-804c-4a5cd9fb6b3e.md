---
title: Antigravity签名调用未刷新会话路由缓存
status: active
scope: Antigravity 宿主下通过 hooks/hook-engine.js、ldvh_session_signature / ldvh_precheck_git_commit 与 .git/hooks/commit-msg 进行受控 git commit 的会话路由解析路径。
trigger_signal: 修改 hooks/hook-engine.js 的 handlePreToolUseCore 会话缓存写入条件、active-git-session.json 读写逻辑，或调整非 dsh 宿主的 Git Hook 路由回退策略时
object_uid: f4f31269-e40b-4c07-804c-4a5cd9fb6b3e
fact_type_key: pitfall
created_at: 2026-12-05T17:47:25.846Z
change_log:
  - at: 2026-12-05T17:47:25.846Z
    provider: antigravity
    model: gemini-4-hydrogen-medium
    summary: 记录 Antigravity 会话调用 ldvh_session_signature 后 commit-msg 仍无法解析会话路由的失败机制与双保险修复
paths:
  - hooks/hook-engine.js
  - .git/hooks/commit-msg
---

# Antigravity签名调用未刷新会话路由缓存

## 症状

Antigravity 会话中已先调用 `ldvh_session_signature` 成功拿到 `host_channel: antigravity / gemini-4-hydrogen-high`（同时返回 `shell_channel: unavailable`），但随后执行 `git commit` 时，`.git/hooks/commit-msg` 仍报错 `validation/signature_source_unverifiable: the authoritative session route could not be resolved in this Hook: host is not dsh; no Antigravity or Codex route fallback available`。

## 触发条件

在 Antigravity 宿主环境下执行受控 `git commit`，且提交命令未触发或未命中 `PreToolUse` 对 `run_command` 中 `isGitCommitCommand` 的匹配（例如命令形式未匹配、外部终端或特殊调用路径），而此前仅调用过 `ldvh_session_signature` 或 `ldvh_precheck_git_commit`。

## 根因

`hooks/hook-engine.js` 原先仅在 `PreToolUse` 捕获 `run_command` 且 `CommandLine` 命中 `isGitCommitCommand` 时才写入 `~/.ldvh/ldvh/active-git-session.json`（有效期 120s），未在 `ldvh_session_signature` 或 `ldvh_precheck_git_commit` 调用时刷新该文件。若终端提交未触发或未命中 `run_command`，Hook 子进程就读不到 Antigravity 会话路由。

## 解决

在 `hooks/hook-engine.js` 的 `handlePreToolUseCore` 中提取局部 `writeActiveGitSession()`，并在 `ldvh_session_signature` / `ldvh_precheck_git_commit` 工具调用与 `run_command` 含 `git commit` 时均写入 `~/.ldvh/ldvh/active-git-session.json`（双保险）。

## 规避

在已合入上述修复前，避免在外部终端或未匹配 `isGitCommitCommand` 的命令形式下直接提交，应通过可被 `PreToolUse` 捕获且命中 `isGitCommitCommand` 的 `run_command` 执行 `git commit` 以触发会话路由缓存写入。

## 验证

在 `test/hooks.test.mjs` 新增 5b 回归测试，验证调用 `ldvh_session_signature` 后可直接通过 `currentRouteValuesFromShellEnvironment()` 读出对应模型路由；运行全量校验 `npm.cmd run check` 通过（923/923）。

## 影响与适用范围

Antigravity 宿主下通过 hooks/hook-engine.js、ldvh_session_signature / ldvh_precheck_git_commit 与 .git/hooks/commit-msg 进行受控 git commit 的会话路由解析路径。
