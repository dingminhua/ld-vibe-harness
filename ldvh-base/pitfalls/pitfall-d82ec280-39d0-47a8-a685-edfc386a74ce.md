---
title: Windows 尾反斜杠路径被 sh 单引号解析吞参
status: active
scope: 适用：Windows 环境下通过 fileURLToPath 等方式生成带尾反斜杠路径并经 shellQuote 包裹后，由 lib/hook-manager.js 中 parseShellSingleQuoted 与 parseHookPaths 解析 Hook 参数的场景。
trigger_signal: 修改 lib/hook-manager.js 的 shellQuote/parseShellSingleQuoted 或在 Windows 下生成/解析带尾反斜杠的 Hook 路径参数时
object_uid: d82ec280-39d0-47a8-a685-edfc386a74ce
fact_type_key: pitfall
created_at: 2026-11-30T17:42:04.473Z
change_log:
  - at: 2026-11-30T17:42:04.473Z
    provider: antigravity
    model: gemini-4-hydrogen-medium
    summary: 记录 Windows 尾反斜杠路径被 parseShellSingleQuoted 误当转义导致吞掉后续参数的失败机制
  - at: 2026-11-30T18:21:54.585Z
    provider: antigravity
    model: gemini-4-hydrogen-medium
    summary: 将示例中的本机绝对盘符路径替换为通用占位路径以通过 check:pii 脱敏校验
paths:
  - lib/hook-manager.js
---

# Windows 尾反斜杠路径被 sh 单引号解析吞参

## 症状
`parseHookPaths` 解析 `--workspace-root '<repo>\' --worktree "$worktree"...` 时，将 `'<repo>\' --worktree ...` 整段吞入 `workspaceRoot`，导致 `inspectHook` 误报 `workspace root no longer exists`。

## 触发条件
Windows 下通过 `fileURLToPath(new URL("..", import.meta.url))` 等方式得到的目录路径以反斜杠 `\` 结尾，被 `shellQuote` 包裹为 `'...\'`。

## 根因
`lib/hook-manager.js` 的 `parseShellSingleQuoted` 错误地将 `\'` 视为转义单引号；在 POSIX sh 语法中，单引号 `'...'` 内的反斜杠无转义语义，`shellQuote` 实际生成的单引号转义序列是 `'\''`。

## 解决
修改 `parseShellSingleQuoted`，使其严格与 `shellQuote` 对偶，仅识别 `'\''` 序列，并将单引号内的 `\` 保留为普通字符。

## 规避
编写或维护 POSIX sh 单引号字符串解析器时，严格遵循 POSIX sh 单引号无反斜杠转义的语义，与序列化函数（`shellQuote`）保持逐字符对偶，并在 Windows 尾反斜杠路径用例下进行回归测试。

## 验证
`test/hook-manager.test.mjs` 与 `test/governed-projects.test.mjs`（其中 `helpers.mjs` 的 `pluginRoot` 即带尾反斜杠）全部通过（对应提交 `4100246e`）。

## 影响与适用范围
适用：Windows 环境下通过 fileURLToPath 等方式生成带尾反斜杠路径并经 shellQuote 包裹后，由 lib/hook-manager.js 中 parseShellSingleQuoted 与 parseHookPaths 解析 Hook 参数的场景。
