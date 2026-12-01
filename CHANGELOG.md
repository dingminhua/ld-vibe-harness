# 变更日志

## [Unreleased]

### 变更与收敛

- **收敛至五类事实模型与 26 个模型可见 MCP 工具**：全产品彻底移除 `Friction` 业务系统与 `Milestone` 层级（旧仓残留目录自动忽略不报错），将跨行动推进事项统一收敛至 `Intent`，将反复卡点有效临时规避统一由 `Pitfall` 承接；随包运行期规范收口为 16 份 `plugin-specs/*.yaml`。
- **升级 Human Gate 与全产品提请题面**：升级高风险写入门禁为 Hook 验签两选项中文审批（`确认执行` / `拒绝取消`）并自动补全对象标题，修复 `ask_question` 识别与冷启动状态问题；统一全产品 Human Gate、行动前/收口前把关与联网调查题面为 `LDVH <类别> - 是否<动作>：<对象>？`。
- **改版联网调查闭环**：遇外部难题时由主控先检索内部事实源，仍缺再以二选一请示「联网调查 / 不调查」（人主动要求时不重复请示），获准后由主控亲自执行完整调研工序。
- **单页四渠道诊断与设置页拆分**：诊断页取消分页标签并扩展采集 `MCP`、`Hook`、`CLI`、`Git Gate` 四渠道事件账；设置页将「自主召回预算」与「经验积累」拆分为独立卡片并修复受管辖项目卡片在窄宽度下的排版折行异常。
- **内嵌看板热重载与自愈**：支持 `host setup --apply` 通过 `/admin/reload-web` 热重载 Web API，并解决陈旧指纹与并发关闭导致的失联问题；同步更新 README、发布说明、架构/隐私文档、帮助手册与看板截图。

## [0.2.0] - 2026-11-30

面向外部开箱可用性的关键修复与核心能力升级：运行时规范打包解耦、Hook 注入与远程 MCP App 修复、双源召回优先级与零向量同义词/路径增量补强、7 类事实对象渐进式精读以及经验/摩擦独立子代理全权落盘。

### 新增

- **随包精简运行时规范载体**：将运行期规范收口为 19 份 `plugin-specs/*.yaml` 与构建期生成的 `lib/*.bundle.json`（`specs/` 仅留存仓库作开发设计参考，不再打入 npm 包）。
- **确定性零向量同义词补漏**：新增 `lib/recall-synonyms.js`（21 组封闭工程与 LDVH 领域词组，兼容中文 bigram 粒度、排除泛词），接入事实源与载体召回，在原生弱命中/未命中时低权补漏并标注 `原词→扩展词`。
- **工具后路径上下文增量提醒**：`PostToolUse` 在受管辖仓库通过独立 `turn-paths/<hash>.json` 记录刚触及的源码相对路径（Windows realpath 归一化、排除 `ldvh-base/`），同回合后续 `PreInvocation` 按路径定向提醒 `active Norm` 与 `active Pitfall`（回合级去重、纯读取回合排除、`Stop` 自动清理）。
- **全系 7 类事实对象渐进式精读**：新增 `lib/progressive-read.js` 并重构 `lib/read-body-render.js`，统一接入 `ldvh_{goal,milestone,intent,norm,pitfall,friction,report}_read`，支持磁盘 1-based `headings` 目录、`include_body: false` 仅读大纲与 `sections` 按 H2 节选（显式披露 `missing_sections`、`outcome: "partial"` 与 CAS 写前全量回读警示）。
- **运行时载体条款级行号定位**：`lib/runtime-carrier-reader.js` 使用 `yaml` `LineCounter` 剥离尾空行精确提取 `requirements` 起止行号，`lib/recall-injection.js` 在预算允许时附带缩进式条款行号子行并透出实际送达的 `renderedFactUids`。
- **经验与摩擦独立子代理落盘**：新增 `agents/ldvh-friction-recorder.md` 与 `lib/capture-notice.js`；确立主控只发现可回指材料并后台派发子代理（经验由 `ldvh-experience-recorder` 授权直写，摩擦由 `ldvh-friction-recorder` 写观察缓冲并在同源满 3 次时由工具以子代理会话签名自动晋升），同时升级 `Stop` Hook 收口防死循环护栏。
- **双源召回高优锚点与基准评测**：新增 `lib/goal-anchor.js` 常驻目标与活跃里程碑锚点及 `scripts/eval-recall.mjs` 7 场景召回基准评测脚本。

### 变更

- **双源召回优先级重构**：确立高优先权重（目标/里程碑/事实规范居首、踩坑经验次之，`FACT_TYPE_PRIORITY`），支持标识符子词拆解（`expandIdentifierSubtokens`）、显式路径上下文提权、运行时载体泛词停用治理及跨进程 `hook-turn-state.json` 同回合去重。
- **34 个模型可见 MCP 工具**：下线旧规范全文读取工具 `ldvh_read_specification_candidates` 与 `ldvh_read_specification_content`（运行时改走轻量载体定位 + 按行号按需读取）。
- **术语与把关点位统一**：清理 `plugin-specs/*.yaml` 中残留中文旧术语（`火花` → `意图`、`子目标` → `里程碑`）；`ldvh_review_ask` 对齐 `pre-action`（`candidate_summary`）、`post-work`（`conclusion_summary`）摘要校验与 `point="research"` 统一请示点位；Git Gate 强拦范围扩展覆盖 `plugin-specs/`。

### 修复

- **独立发布依赖与 Windows CRLF 兼容**：补齐 `web/api-js` 运行时依赖（`compression`、`cors`、`dotenv`、`express`、`js-yaml`）至根 `package.json`；修复 `lib/spec-registry.js` 在 Windows CRLF 换行下的解析失败。
- **Antigravity Hook 注入静默丢失与陈旧 daemon 淘汰**：移除 `PreInvocation` / `SessionStart` 中触发宿主静默丢弃的 `metadata.user_markdown`；在 `server/local-daemon.js` 与 `hooks/_client.mjs` 增加 `codeFingerprint` 与 `POST /admin/shutdown` 自动优雅淘汰陈旧常驻服务。
- **远程 MCP App 2 MiB 超限 500 故障**：`ObjectDetail.tsx` 改用 `PrismLight`（18 种语言）、仅开发环境启用 `react-dev-locator`、`server/mcp-app-html.js` 增设 1.4 MiB 自动 gzip + `DecompressionStream` 自解压兜底，将单文件序列化体积压至约 1.14 MiB（守卫阈值 `< 1.5 MiB`）。
- **事实源直写拦截与多宿主 Human Gate 闭环**：`hooks/hook-engine.js` 拦截受管辖项目 `write_file` / `edit_file` 直写 `ldvh-base/`（使用 `realpathSync.native` 兼容 Windows 8.3 短路径）；非 Hook 宿主（Codex / Claude Code）支持 `human_confirmed: true` 闭环（Antigravity 下仍强制 `force_ask` 不可绕过）；拦截子代理直调 `ldvh_friction_write`。
- **DSH 适配器补全与泛目录线索过滤**：`adapters/dsh/index.js` 补全 `/ldvh/api/plugin-settings` GET/POST 接口与 `systemPrompt` 注册；修复 `git status --porcelain` 对未跟踪目录产出纯目录线索导致路径召回误命中的缺陷。

### 移除

- 模型可见工具 `ldvh_read_specification_candidates`、`ldvh_read_specification_content`。
- npm 发布包中的 `specs/` 目录（仍保留于仓库用于开发参考）。

## [0.1.0] - 2026-11-30

多宿主「单核多壳」架构重构后的首个正式发布版本（旧版代码归档在分支 `backup/main-legacy`）。

### 新增

- **多宿主行业清单**：`plugin.json`（Antigravity）、`.codex-plugin/plugin.json` 与 `.mcp.json`（Codex / Claude Code）、`.claude-plugin/plugin.json`（Claude Code）、根包 `cordis.patch.yml` 与 `adapters/dsh`（DSH Cordis 插件）。
- **统一数据目录与 `ldvh host` CLI**：三宿主默认共享 `~/.ldvh`（可用 `LDVH_DATA_DIR` 覆盖，刻意忽略 `PLUGIN_DATA` 以防 Hook 与 MCP 分库）；新增 `ldvh host <list|inspect|setup>` 检查与安装命令。
- **36 个模型可见 MCP 工具 + 隧道代理**：含只读签名自查工具 `ldvh_session_signature` 及 app-only 代理 `ldvh_app_api_proxy`。
- **可观测事件账**：`~/.ldvh/ldvh/gate-events.jsonl`（环形保留最近 500 条），记录 `SessionStart`、`PreInvocation`、Hook 拦截与 MCP 工具调用，诊断页直接读取。
- **把关与积累协同**：`ldvh_review_ask` 新增 `record_decision` 显式留痕；召回命中附用户可见回显；经验积累与摩擦发现开关状态随会话注入。
- **全新 Web 看板体验**：监听 `0.0.0.0:3299` 支持本机与局域网访问；提供预编译后端产物（`web/api-js`、`web/shared-js`）、聚焦页项目/分支两级条、跨平台原生目录选择框、全新 5 章节帮助手册（`/help`）以及单文件自包含 MCP App（支持远程 `antigravity.google.com` 直接访问）。
- **通用中文 Skills 与子代理**：`ldvh-onboarding`、`ldvh-controlled-commit`、`ldvh-governance-flow` 及 4 个独立子代理（`ldvh-pre-action-reviewer`、`ldvh-post-work-reviewer`、`ldvh-researcher`、`ldvh-experience-recorder`）。
- **发布基建**：`package.json` `files` 白名单与 `prepack`、`scripts/check-pii.mjs` 隐私扫描门禁、`docs/PRIVACY.md`、`RELEASING.md` 与 GitHub Actions 双平台 CI（`.github/workflows/ci.yml`）。

### 变更

- **核心术语彻底统一**（不保留旧名别名）：
  - `Spark（火花）` → `Intent（意图）`：类型键 `intent`，载体 `ldvh-base/intents/intent-<uid>.md`，工具 `ldvh_intent_{read,list,precheck_create,write}`，规范 `specs/22-Intent-意图.md`，原 `intent` 字段改名为 `purpose`。
  - `SubGoal（子目标）` → `Milestone（里程碑）`：类型键 `milestone`，载体 `ldvh-base/milestones/milestone-<uid>.md`，工具 `ldvh_milestone_{read,list,precheck_create,write}`，规范 `specs/21-Milestone-里程碑.md`。
  - 业务系统「火花记录」→「意图记录」（`specs/31-意图记录系统规范.md`）；`goal.md` 里的历史 `## 子目标` 段仍按旧规则只读识别。
- **温和统一署名引导**：AI 发起 `git commit` 时统一先查 `ldvh_session_signature` 并附带 `LDVH-Provider` / `LDVH-Model` 签名；Git Gate 仅对触及 `ldvh-base/` 或 `specs/` 的提交强拦，不阻碍人类手工提交与 `git merge`。

### 修复

- **懒加载 MCP 工具 Hook 适配**：扩展 `hooks.json` matcher 与 `hooks/hook-engine.js`（`unwrapLdvhToolCall`），兼容 `call_mcp_tool` / `mcp_tool` 包装解包与 `_ldvh_context` 注入。
- **文件版本守卫误拦**：连续 `write_file` / `edit_file` 成功后刷新版本基线。
- **摩擦晋升与 Git Gate**：修复 `ldvh_friction_record_observation` 在 Antigravity 下的会话上下文解析；Git Gate 去除 `--binary` diff 防止大二进制文件 `ENOBUFS`；修复 Codex JSON Schema `title` 关键字冲突并取消 `ask-text` 200 字符截断；修复 MCP App 内嵌 iframe 跨站误拦。

### 移除

- 工具 `ldvh_probe_host_automation`、`ldvh_inspect_loaded_modules`、`ldvh_collect_subagent_results`。
- 倒计时自动放行设置 `reviewAskTimeoutEnabled`、`reviewAskTimeoutSeconds`。
- Web 诊断页对旧宿主压缩日志与 `zstd` 的依赖。

### 升级提示

- 旧版 `ldvh-base/sparks/` 与 `ldvh-base/subgoals/` 下的存量对象不会被自动识别，需迁至 `intents/` 与 `milestones/` 并更新 `fact_type_key` 及 `purpose` 字段。
