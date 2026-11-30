# 变更日志

## [0.1.0] - 2026-11-30

多宿主「单核多壳」架构重构后的首个正式发布版本（旧版代码归档在分支 `backup/main-legacy`）。

### 新增

- **多宿主行业清单**：`plugin.json`（Antigravity）、`.codex-plugin/plugin.json` 与 `.mcp.json`（Codex / Claude Code）、`.claude-plugin/plugin.json`（Claude Code）、根包 `cordis.patch.yml` 与 `adapters/dsh`（DSH Cordis 插件）。
- **统一数据目录与 `ldvh host` CLI**：三宿主默认共享 `~/.ldvh`（可用 `LDVH_DATA_DIR` 覆盖，刻意忽略 `PLUGIN_DATA` 以防 Hook 与 MCP 分库）；新增 `ldvh host <list|inspect|setup>` 检查与安装命令。
- **34 个模型可见 MCP 工具 + 隧道代理**：含只读签名自查工具 `ldvh_session_signature` 及 app-only 代理 `ldvh_app_api_proxy`；运行时规范随包精简内置为 `plugin-specs/*.yaml`（19 份）与构建期生成的 `lib/*.bundle.json`（`specs/` 仅留存仓库用于开发参考，不再打入 npm 包，亦不再暴露 `ldvh_read_specification_*` 工具）。
- **可观测事件账**：`~/.ldvh/ldvh/gate-events.jsonl`（环形保留最近 500 条），记录 `SessionStart`、`PreInvocation`、Hook 拦截与 MCP 工具调用，诊断页直接读取。
- **把关与积累协同**：`ldvh_review_ask` 新增 `record_decision` 显式留痕；召回命中附用户可见回显；经验积累与摩擦发现开关状态随会话注入。
- **全新 Web 看板体验**：监听 `0.0.0.0:3299` 支持本机与局域网访问；提供预编译后端产物（`web/api-js`、`web/shared-js`）、聚焦页项目/分支两级条、跨平台原生目录选择框、全新 5 章节帮助手册（`/help`）以及单文件自包含 MCP App（支持远程 `antigravity.google.com` 直接访问）。
- **通用中文 Skills 与子代理**：`ldvh-onboarding`、`ldvh-controlled-commit`、`ldvh-governance-flow` 及 5 个独立子代理（`ldvh-pre-action-reviewer`、`ldvh-post-work-reviewer`、`ldvh-researcher`、`ldvh-experience-recorder`、`ldvh-friction-recorder`）。
- **发布基建**：`package.json` `files` 白名单与 `prepack`、`scripts/check-pii.mjs` 隐私扫描门禁、`docs/PRIVACY.md`、`RELEASING.md` 与 GitHub Actions 双平台 CI（`.github/workflows/ci.yml`）。

### 变更

- **核心术语彻底统一**（不保留旧名别名）：
  - `Spark（火花）` → `Intent（意图）`：类型键 `intent`，载体 `ldvh-base/intents/intent-<uid>.md`，工具 `ldvh_intent_{read,list,precheck_create,write}`，规范 `specs/22-Intent-意图.md`，原 `intent` 字段改名为 `purpose`。
  - `SubGoal（子目标）` → `Milestone（里程碑）`：类型键 `milestone`，载体 `ldvh-base/milestones/milestone-<uid>.md`，工具 `ldvh_milestone_{read,list,precheck_create,write}`，规范 `specs/21-Milestone-里程碑.md`。
  - 业务系统「火花记录」→「意图记录」（`specs/31-意图记录系统规范.md`）；`goal.md` 里的历史 `## 子目标` 段仍按旧规则只读识别。
- **温和统一署名引导**：AI 发起 `git commit` 时统一先查 `ldvh_session_signature` 并附带 `LDVH-Provider` / `LDVH-Model` 签名；Git Gate 仅对触及 `ldvh-base/`、`specs/` 或 `plugin-specs/` 的提交强拦，不阻碍人类手工提交与 `git merge`。
- **把关摘要门禁与调研点位对齐**：`ldvh_review_ask` 对齐 `pre-action`（`candidate_summary`）与 `post-work`（`conclusion_summary`）摘要校验及 `point="research"` 统一请示点位，并保留 `record_decision` 显式留痕。

### 修复

- **独立发布依赖与 Windows CRLF 兼容**：补齐 `web/api-js` 运行时依赖（`compression`、`cors`、`dotenv`、`express`、`js-yaml`）至根 `package.json`；修复 `lib/spec-registry.js` 在 Windows CRLF 换行下的解析失败。
- **事实源直写拦截与多宿主 Human Gate 闭环**：`hooks/hook-engine.js` 拦截受管辖项目 `write_file` / `edit_file` 直写 `ldvh-base/`；Codex / Claude Code 等无 Hook 宿主支持通过 `human_confirmed: true` 完成高风险写入确认（Antigravity Hook 环境下仍严格强制 `force_ask`，不可用 `human_confirmed` 绕过）。
- **DSH 适配器补全**：`adapters/dsh/index.js` 补全 `/ldvh/api/plugin-settings` GET/POST 接口与 `systemPrompt` 注册。
- **懒加载 MCP 工具 Hook 适配**：扩展 `hooks.json` matcher 与 `hooks/hook-engine.js`（`unwrapLdvhToolCall`），兼容 `call_mcp_tool` / `mcp_tool` 包装解包与 `_ldvh_context` 注入。
- **文件版本守卫误拦**：连续 `write_file` / `edit_file` 成功后刷新版本基线。
- **摩擦晋升与 Git Gate**：修复 `ldvh_friction_record_observation` 在 Antigravity 下的会话上下文解析；Git Gate 去除 `--binary` diff 防止大二进制文件 `ENOBUFS`；修复 Codex JSON Schema `title` 关键字冲突并取消 `ask-text` 200 字符截断；修复 MCP App 内嵌 iframe 跨站误拦。

### 移除

- 工具 `ldvh_probe_host_automation`、`ldvh_inspect_loaded_modules`、`ldvh_collect_subagent_results`。
- 倒计时自动放行设置 `reviewAskTimeoutEnabled`、`reviewAskTimeoutSeconds`。
- Web 诊断页对旧宿主压缩日志与 `zstd` 的依赖。

### 升级提示

- 旧版 `ldvh-base/sparks/` 与 `ldvh-base/subgoals/` 下的存量对象不会被自动识别，需迁至 `intents/` 与 `milestones/` 并更新 `fact_type_key` 及 `purpose` 字段。
