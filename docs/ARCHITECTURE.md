# LDVH 架构说明：核心价值、单核多壳与运行期架构

> 本文是 `ld-vibe-harness` 当前（2.0）架构的工程说明，回答三个问题：LDVH 的价值是什么、哪些部分与宿主无关、Goal 单例与三类目录事实如何组织。

**LD Vibe Harness** 是 LaoDing 基于长期 AI 协作开发经验所作的一种探索，为 Human 与 AI 协同推进长期项目提供清晰边界、可靠依据和可复用的经验、规则与能力，帮助工作持续接续，并为项目在实际积累中逐步变得更稳定、更可控、更高效创造条件，简称为 **LDVH**。

## 1. 核心价值：对齐 Vibe、协调 Coding

裸跑 AI 编程会撞上两堵墙：

- **Vibe 漂移**：会话一长或换会话，AI 就忘了项目目标、既定规矩与未决想法，开始凭感觉改代码。
- **Coding 失控**：AI 自己写、自己说“改好了”；踩过的坑和工具卡点下周重踩；关键约定被顺手改掉也没人拦。

LDVH 用一套轻盈的高信噪比工程防错外骨骼（Harness）托住 AI：

| 价值 | 含义 | 承接的业务系统 |
| :--- | :--- | :--- |
| 对齐 Vibe | 让人与 AI 对项目的由来、现状、去向保持一致认识 | 目标规划（Goal）、意图指挥板（Intent 2.0） |
| 协调 Coding | 权责分明、精准防错、对抗抓盲区 | 路径精准提醒、轻量规范目录、后台经验沉淀与静默对抗复核 |

### 1.1 核心业务系统

1. **目标规划**：Goal 单例承载项目长期目标陈述（≤ 200 字）与达成边界。
2. **意图指挥板**：Intent 2.0 管理 `active` / `parked` / `idea` / `done` / `dropped` 主线，配合免门禁本机收件箱（`propose` / `promote`）防灵感丢失，支持跨分支未合入意图透视。
3. **路径精准提醒与轻量规范目录**：放弃易产生噪音的全量聊天关键词召回，仅在读写文件时基于 `paths` / `symbols` 精准弹出 Pitfall【LDVH 路径提醒】，并按会话增量注入轻量 Goal / Norm 目录。
4. **后台经验沉淀与静默对抗复核**：主控发现已验证坑点后通过 `ldvh_pitfall_arm_delegate` 授权后台 `ldvh-experience-recorder`（支持 `ADD / UPDATE / RETIRE`）；高风险修改由只读 `ldvh-reviewer`（配合 `ldvh_git_diff_read`）做静默对抗复核。

### 1.2 四种交付方式

| 交付方式 | 本仓库承载 |
| :--- | :--- |
| AI 工作引导 | `rules/AGENTS.md`、`skills/`、`PreInvocation` 增量注入文本、`agents/` |
| 确定性工具 | `server/mcp-server.js` 暴露的 **11 个**模型可见核心治理工具（另含 `ldvh_open_dashboard` 与 Antigravity app-only `ldvh_app_api_proxy`）、`cli/ldvh.mjs`（含 `ldvh migrate`） |
| Web 呈现 | `web/` 看板（意图指挥板、规范与目标、踩坑雷达、目录、变更与提交、单页诊断 `/diagnostics`、设置 `/settings` 及 5 章节帮助手册 `/help`），经 `server/local-daemon.js` 承载；`ui://ldvh/app.html` 单文件自包含打包（`< 1.5 MiB` 守卫）并通过 `ldvh_app_api_proxy` 隧道代理，兼容本地与远程 `antigravity.google.com` 并支持热重载与自愈 |
| Git 机械守护 | 受管辖仓库内的 `prepare-commit-msg` / `commit-msg` / `pre-commit` Git Gate（`3.1.0`，`prepare-commit-msg` 自动注入署名并在 `commit-msg` 通过后清理分片；校验所有提交首行中文，仅在暂存 `ldvh-base/` 时强验载体与 `direction_key` 唯一） |

### 1.3 两层防线

主控自查 → 机械校验（受控写入、写后回读、Git Gate 终闸）。高风险写入（登记/取消管辖、Intent 创建与终态、Norm 创建/修改/退役）始终走 Hook 验签 Human Gate（2 选项中文审批，统一题面 `LDVH Human Gate - 是否<动作>：<对象>？`）人工门禁。

## 2. 单核多壳：哪些通用，哪些要按宿主包装

结论：**核心是宿主无关的，换宿主只需写一层很薄的适配壳，不需要重写。**

### 2.1 宿主无关通用层（约九成）

| 目录 | 内容 |
| :--- | :--- |
| `lib/` | Goal 单例与 Intent / Norm / Pitfall 三类目录事实读写与 CAS、路径/符号精准召回（`source-recall.js`）、本机收件箱（`intent-inbox.js`）、Git Gate 校验与运行期快照、经验授权与命中统计、事件账 `gate-events.js`、存量迁移 `migrate.js` |
| `server/mcp-server.js` | 标准 MCP（stdio）服务，任何支持 MCP 的宿主都可直接挂载 |
| `server/local-daemon.js` | 本地/局域网 HTTP 守护服务：Web SPA、设置 API、管辖 API（支持 `/admin/reload-web` 热重载） |
| `web/` | React 看板与 Express 业务接口（含预编译 `web/api-js` 与 `web/shared-js`），任何浏览器可直接访问 |
| `cli/` | 独立命令行（`governed-project`、`host`、`migrate`） |
| `skills/` `agents/` `rules/` | 工作指引、后台子代理定义与治理准则 |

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
ldvh migrate      [--project PATH] [--apply] [--archive-reports] [--json]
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

1. 移除 `Milestone`、`Friction`、`Report`（历史 `ldvh-base/reports/` 仅由 `ldvh migrate --archive-reports` 迁出至 `docs/archived-reports/`），以及 `plugin-specs/` / `specs/` 法条编号与静态 YAML 规范包，模型可见治理工具精简收敛至 **11 个**（另含 `ldvh_open_dashboard` 与 Antigravity app-only `ldvh_app_api_proxy`）。
2. 彻底移除收口前把关请示系统、聊天关键词词法召回与自主召回预算开关，避免高频噪音与 Token 挤占，统一 Human Gate 两选项中文题面。
3. Web 诊断页采用单页统一观测面板直读本插件事件账，并取消日常代码提交的逐文件点名要求。

### 3.3 已打通的关键闭环

1. **多渠道真实事件账与关联追踪**：`~/.ldvh/ldvh/gate-events.jsonl`（环形保留最近 500 条），聚合 `MCP`、`DSH` 原生工具、`Hook`、`CLI`、`Git Gate`，记录 `turnId`、`agentId`、`objectUid`、`snapshotIdentity`、`reviewContentIdentity` 供诊断页直读筛选。
2. **文件版本基线与读写边界**：写文件成功后刷新文件版本基线；普通编码子代理可正常修改源码，仅高危治理代理（`ldvh-reviewer` / `ldvh-experience-recorder`）受读写隔离保护。
3. **无感中文 Git Gate（`3.1.0`）**：`prepare-commit-msg` 自动注入权威会话署名并在 `commit-msg` 通过后原子清理分片；支持含空格路径及自由正文 Norm / 3 段式轻量 Pitfall。
4. **轻量目录增量推送**：`PreInvocation` 仅在首次注入一行 Intent 摘要，并基于摘要指纹增量推送变更后的 Goal 与 Norm 目录。
5. **原生 `skills/`**：`ldvh-onboarding`、`ldvh-controlled-commit`、`ldvh-governance-flow`。
