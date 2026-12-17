# LDVH 架构说明：核心价值、单核多壳与运行期规范

> 本文是 `ld-vibe-harness` 当前架构的工程说明，回答三个问题：LDVH 的价值是什么、哪些部分与宿主无关、Goal 单例与三类目录事实如何组织。元规范以 `specs/00-理念与构成.md`（随包运行期载体 `plugin-specs/ldvh-root.yaml`）为准，本文不新增规则。

**LD Vibe Harness** 是 LaoDing 基于长期 AI 协作开发经验所作的一种探索，为 Human 与 AI 协同推进长期项目提供清晰边界、可靠依据和可复用的经验、规则与能力，帮助工作持续接续，并为项目在实际积累中逐步变得更稳定、更可控、更高效创造条件，简称为 **LDVH**。

## 1. 核心价值：对齐 Vibe、协调 Coding

裸跑 AI 编程会撞上两堵墙：

- **Vibe 漂移**：会话一长或换会话，AI 就忘了项目目标、既定规矩与未决想法，开始凭感觉改代码。
- **Coding 失控**：AI 自己写、自己说“改好了”；踩过的坑和工具卡点下周重踩；关键约定被顺手改掉也没人拦。

LDVH 用一套工程缰绳（Harness）托住 AI：

| 价值 | 含义 | 承接的业务系统 |
| :--- | :--- | :--- |
| 对齐 Vibe | 让人与 AI 对项目的由来、现状、去向保持一致认识 | 目标规划、意图记录、双源召回 |
| 协调 Coding | 权责分明、有防线、越用越稳 | 调研吸收、经验积累 |

### 1.1 四个业务系统

1. **目标规划**：Goal 承载项目长期目标陈述与达成边界。
2. **意图记录**：Intent 承接项目跨行动要推进的事情与待决方向线。
3. **双源召回**：每轮动手前，按预算从运行期规范源（`plugin-specs/`）与事实源（`ldvh-base/`）召回轻量候选索引并注入上下文（附常驻 Goal 锚点与同回合路径上下文增量提醒），支持按节渐进式精读。
4. **经验积累**：已验证失败机制与反复卡点有效临时规避统一沉淀为 Pitfall，由后台代理按授权查重、新建、补充或退役（`ldvh-experience-recorder`）。

### 1.2 四种交付方式

| 交付方式 | 本仓库承载 |
| :--- | :--- |
| AI 工作引导 | `rules/AGENTS.md`、`skills/`、`PreInvocation` 注入文本、`agents/` |
| 确定性工具 | `server/mcp-server.js` 暴露的 **11 个**模型可见核心工具（管辖、Goal / Intent / Norm / Pitfall、经验授权与 Git 只读差异；Antigravity 另含 app-only `ldvh_app_api_proxy`）、`cli/ldvh.mjs` |
| Web 呈现 | `web/` 看板（含 5 章节帮助手册 `/help`、单页多渠道诊断与关联追踪页 `/diagnostics`、独立「自主召回预算」与「经验积累」卡片及窄宽自适应设置页 `/settings`），经 `server/local-daemon.js` 承载；`ui://ldvh/app.html` 单文件自包含打包（`< 1.5 MiB` 守卫）并通过 `ldvh_app_api_proxy` 隧道代理，兼容本地与远程 `antigravity.google.com` 并支持热重载与自愈 |
| Git 机械守护 | 受管辖仓库内的 `prepare-commit-msg` / `commit-msg` / `pre-commit` Git Gate（`prepare-commit-msg` 注入署名，`commit-msg` 校验通过后才清理会话分片；仅强拦触及 `ldvh-base/`、`specs/` 或 `plugin-specs/` 的受控提交） |

### 1.3 两层防线

主控自查 → 机械校验（受控写入、写后回读、Git Gate 终闸）。高风险写入（登记/取消管辖、Intent 创建与终态、Norm 创建/修改/退役）始终走 Hook 验签 Human Gate（2 选项中文审批，统一题面 `LDVH Human Gate - 是否<动作>：<对象>？`）人工门禁。

## 2. 单核多壳：哪些通用，哪些要按宿主包装

结论：**核心是宿主无关的，换宿主只需写一层很薄的适配壳，不需要重写。**

### 2.1 宿主无关通用层（约九成）

| 目录 | 内容 |
| :--- | :--- |
| `lib/` | Goal 单例与 Intent / Norm / Pitfall 三类目录事实读写与 CAS、渐进式精读、Git Gate、双源召回（含同义词补漏与路径上下文提醒）、经验授权、事件账 `gate-events.js`、运行期 bundle |
| `plugin-specs/` | 随 npm 包内置的 **15 份**运行期结构化规范 YAML（构建期生成 `lib/*.bundle.json`） |
| `server/mcp-server.js` | 标准 MCP（stdio）服务，任何支持 MCP 的宿主都可直接挂载 |
| `server/local-daemon.js` | 本地/局域网 HTTP 守护服务：Web SPA、设置 API、管辖 API（支持 `/admin/reload-web` 热重载） |
| `web/` | React 看板与 Express 业务接口（含预编译 `web/api-js` 与 `web/shared-js`），任何浏览器可直接访问 |
| `cli/` | 独立命令行 |
| `specs/` `skills/` `agents/` | 开发期完整规范原文（不随 npm 包分发）与按需加载的操作指引 |

### 2.2 宿主薄适配层（约一成）

行业清单都放在仓库根，宿主按各自规范直接识别；`adapters/` 提供统一契约（`_contract.js`）与安装器。

| 宿主 | 清单 | 适配点 |
| :--- | :--- | :--- |
| Antigravity | `plugin.json`、`mcp_config.json`、`hooks.json`、`rules/AGENTS.md` | Hook 载荷翻译（`hooks/*.mjs`，同时兼容直连工具与懒加载 `call_mcp_tool` / `mcp_tool` 解包及 `overwrite.Arguments._ldvh_context` 注入）、会话签名、`SessionStart` / `PreInvocation` / `PostToolUse` 记账入 `gate-events.jsonl`、MCP App 内嵌看板；安装器同步到 `~/.gemini/config/plugins/ldvh`（必须是真实目录，Junction 会被加载器跳过） |
| Codex | `.codex-plugin/plugin.json`、`hooks/codex.json`、`skills/` | MCP 线程元数据定位 Codex 会话记录，Git Gate 从当前 Shell 的线程 ID 读取同一来源。原生 Hook 承接召回与经验授权绑定，安装器同步 Codex 代理并为插件生成绝对 MCP 入口 |
| DSH | 根 `package.json` / `cordis.patch.yml` + `adapters/dsh/index.js` + `lib/client.js` | Cordis 插件：注册核心工具、装宿主接缝、挂载 `/ldvh/api` 与 `/ldvh`，并注册设置页与对话 View |

新增宿主只需：补一份清单、写一个满足 `validateAdapterContract` 的安装器、登记到 `adapters/_contract.js`。

### 2.2.1 统一数据目录

所有宿主与 CLI 默认读写同一个 `~/.ldvh`。解析顺序仅为 `LDVH_DATA_DIR` → `~/.ldvh`，**刻意不读取宿主注入的 `PLUGIN_DATA`**：Antigravity 只给 Hook 注入它、不给 MCP 注入，采用它会让同一宿主内的 Hook 与 MCP 分库。测试与沙盒用 `LDVH_DATA_DIR` 隔离。

### 2.2.2 `ldvh host` 命令

```text
ldvh host list
ldvh host inspect --host <antigravity|codex|dsh> [--target PATH]
ldvh host doctor  --host <antigravity|codex|dsh> [--project PATH] [--target PATH]
ldvh host setup   --host <antigravity|codex|dsh> [--apply] [--target PATH]
ldvh recall evaluate [--cases FILE --project PATH] [--json]
```

`setup` 缺省只演练，加 `--apply` 才写盘。

### 2.3 能力的可移植程度

- **完全通用**：Goal 单例与三类目录事实源、Git Gate、CLI、Web 看板、MCP 工具。
- **依赖宿主 Hook**：自主召回注入、Hook 验签 Human Gate 门禁、文件版本守卫。宿主若没有等价 Hook，这几项会降级为“靠 AI 自觉按 Skill 调用”，机械保障变弱。
- **依赖宿主子代理**：经验记录需要宿主能派独立子代理；没有则无法异步沉淀后台经验。

## 3. 架构演进：核心保留、历史清理与机制打通

### 3.1 核心保留

1. Goal 单例与 Intent / Norm / Pitfall 三类目录事实 + CAS 并发保护 + Git Gate 终闸。
2. 高风险写入 Hook 验签 Human Gate 门禁。
3. 经验后台代理记录通道（`ldvh-experience-recorder`）。

### 3.2 已清理的历史包袱

1. 移除 `Milestone` 层级与 `Friction` 业务系统（旧仓残留目录自动忽略，待推进事项收敛至 `Intent`，反复卡点有效规避沉淀为 `Pitfall`），并精简冗余内部工具；移除把关请示、行动前审查请示与联网调查提请（`ldvh_review_ask`、`ldvh_review_ask_card`、`ldvh_research_consult`、`ldvh-post-work-reviewer`、`ldvh-pre-action-reviewer`、`ldvh-researcher`），模型可见 MCP 工具收敛为 **11 个**（Antigravity 另含 app-only `ldvh_app_api_proxy`）。
2. 彻底移除收口前把关请示、静默执行与倒计时相关开关及文案（`postWorkReviewAskEnabled`、`reviewAskSilentRunEnabled`、`reviewAskTimeoutEnabled`、`reviewAskTimeoutSeconds`），统一 Human Gate 提请题面格式。
3. Web 诊断页不再依赖旧宿主的会话压缩日志与 `zstd`，改用单页统一观测面板直读本插件事件账。

### 3.3 已打通的关键闭环

1. **多渠道真实事件账与关联追踪**：`~/.ldvh/ldvh/gate-events.jsonl`（环形保留最近 500 条），聚合 `MCP`、`DSH` 原生工具、`Hook`、`CLI`、`Git Gate`，记录 `turnId`、`agentId`、`objectUid`、`snapshotIdentity`、`reviewContentIdentity` 供诊断页直读筛选。
2. **文件版本基线刷新**：写文件成功后刷新文件版本基线（连续编辑不再被自己拦截）。
3. **经验积累与召回预算拆分**：开关状态随会话注入；设置页将「自主召回预算」与「经验积累」拆分为独立控制卡片，并移除已停用的收口前把关请示系统。
4. **召回可见回显与渐进式精读**：命中召回时附带行内提示；支持按节读取与条款级行号定位。
5. **原生 `skills/`**：`ldvh-onboarding`、`ldvh-controlled-commit`、`ldvh-governance-flow`。
