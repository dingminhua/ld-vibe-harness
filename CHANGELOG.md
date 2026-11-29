# 变更日志

## 未发布（术语统一）

核心术语彻底统一，不保留旧名别名：

- `Spark（火花）` → `Intent（意图）`：类型键 `intent`，载体 `ldvh-base/intents/intent-<uid>.md`，工具 `ldvh_intent_{read,list,precheck_create,write}`，规范 `specs/22-Intent-意图.md`；原 Spark 对象里的 `intent` 字段改名为 `purpose`（推进目的）。
- `SubGoal（子目标）` → `Milestone（里程碑）`：类型键 `milestone`，载体 `ldvh-base/milestones/milestone-<uid>.md`，工具 `ldvh_milestone_{read,list,precheck_create,write}`，规范 `specs/21-Milestone-里程碑.md`。
- 业务系统「火花记录」→「意图记录」（`specs/31-意图记录系统规范.md`）。
- 工具总数由 35 增至 36（新增只读工具 `ldvh_session_signature`），`goal.md` 里的历史 `## 子目标` 段仍按旧规则只读识别。
- 升级影响：旧版 `ldvh-base/sparks/`、`ldvh-base/subgoals/` 下的存量对象不会被识别，需手工迁移目录与 `fact_type_key`、`intent` 字段。
- 温和统一签名引导与 Hook 懒加载适配：
  - 修复 Antigravity 下懒加载 MCP 工具（`call_mcp_tool` / `mcp_tool`）未命中 `hooks.json` matcher 与 `hook-engine.js` 未解包 `Arguments` 导致 `_ldvh_context` 注入缺失、`ldvh_resolve_governance_scope` 误判为 `not_governed` 及 Human Gate 漏触发的问题；同步在 `SessionStart` 与 `PreInvocation` 补充 `gate-events.jsonl` 可观测记账。
  - 在 `rules/AGENTS.md` 与 `skills/ldvh-controlled-commit/SKILL.md` 明确 AI 发起的 `git commit` 一律先查 `ldvh_session_signature` 并附带 `LDVH-Provider` / `LDVH-Model` 签名（温和方案，不阻碍手工提交与 `git merge`）。
  - 全面重构 Web 看板帮助页（`/help`）为 5 章节现代操作手册（快速上手含一键复制提示词、事实与系统、防线与署名、看板与多宿主、自检与排错），并同步更新 `README.md`、`README.en.md` 与 `docs/ARCHITECTURE.md`。
- 同步核心稳定性与体验改进：
  - 修复 Codex JSON Schema `title` 关键字冲突，取消 `ask-text` 200 字符长度截断限制。
  - Git Gate 去除 `git diff --cached --binary` 避免大二进制文件 `ENOBUFS`，补充 `parseHookPaths` 失效路径自检、署名来源追踪与 `serves` 存量字段平滑清除。
  - 看板新增预编译直跑产物（`web/api-js` + `web/shared-js`）、聚焦页项目/分支两级条、分面计数、`/api` 来源安全栅栏（放行本机与私有局域网 IPv4 及本地内嵌 iframe）与无管辖项目 `503` 降级响应；MCP App（`ui://ldvh/app.html`）改为单文件自包含打包并通过 app-only `ldvh_app_api_proxy` 转发 API，支持远程 `antigravity.google.com` 全功能直接访问。


## 2.0.0

单核多壳重构：一个宿主无关的核心 + 三层很薄的宿主适配壳。旧版代码保留在分支 `backup/main-legacy`。

### 新增

- 行业标准多平台清单：`plugin.json`（Antigravity）、`.codex-plugin/plugin.json` 与 `.mcp.json`（Codex / Claude Code）、`.claude-plugin/plugin.json`（Claude Code）、`adapters/dsh`（DSH Cordis 插件）。
- 三宿主共享数据目录 `~/.ldvh`，可用 `LDVH_DATA_DIR` 覆盖；不再读取宿主注入的 `PLUGIN_DATA`，避免同一宿主内 Hook 与 MCP 分库。
- `ldvh host <list|inspect|setup>` 命令：查看宿主能力、检查接入状态、演练或执行安装。
- 事件账 `gate-events.jsonl`：记录真实的工具调用与拦截，Web 诊断页直接读取。
- `ldvh_review_ask` 新增 `record_decision`，可显式留痕“已安排审核/已跳过”。
- 召回命中时附带一行用户可见回显；经验积累与摩擦发现开关状态随会话注入。
- 3 个通用中文 `skills/`：`ldvh-onboarding`、`ldvh-controlled-commit`、`ldvh-governance-flow`；4 个子代理说明已重写。
- 本地 Web 看板默认监听 `0.0.0.0:3299`，局域网可访问。

### 修复

- 连续 `write_file` / `edit_file` 被文件版本守卫误拦：写成功后刷新版本基线。
- `ldvh_friction_record_observation` 在 Antigravity 下取不到项目与会话签名，导致无法晋升。
- Git Hook 安装自检被活跃会话签名干扰。

### 移除

- 工具：`ldvh_probe_host_automation`、`ldvh_inspect_loaded_modules`、`ldvh_collect_subagent_results`（工具总数 38 → 35）。
- 倒计时自动放行设置 `reviewAskTimeoutEnabled`、`reviewAskTimeoutSeconds` 及相关文案。
- Web 诊断页对 DSH 会话压缩日志与 `zstd` 的依赖。
