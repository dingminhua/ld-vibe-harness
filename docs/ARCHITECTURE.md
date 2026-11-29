# LDVH 架构说明：核心价值、单核多壳与 v2.0.0 重构

> 本文是 `ld-vibe-harness` v2.0.0 的设计落盘，回答三个问题：LDVH 的价值是什么、哪些部分与宿主无关、本轮删了什么又补了什么。元规范以 `specs/00-理念与构成.md` 为准，本文不新增规则。

**LD Vibe Harness** 是 LaoDing 基于长期 AI 协作开发经验所作的一种探索，为 Human 与 AI 协同推进长期项目提供清晰边界、可靠依据和可复用的经验、规则与能力，帮助工作持续接续，并为项目在实际积累中逐步变得更稳定、更可控、更高效创造条件，简称为 **LDVH**。

## 1. 核心价值：对齐 Vibe、协调 Coding

裸跑 AI 编程会撞上两堵墙：

- **Vibe 漂移**：会话一长或换会话，AI 就忘了项目目标、既定规矩与未决想法，开始凭感觉改代码。
- **Coding 失控**：AI 自己写、自己说“改好了”；踩过的坑下周重踩；反复卡壳的毛病没人记账；关键约定被顺手改掉也没人拦。

LDVH 用一套工程缰绳（Harness）托住 AI：

| 价值 | 含义 | 承接的业务系统 |
| :--- | :--- | :--- |
| 对齐 Vibe | 让人与 AI 对项目的由来、现状、去向保持一致认识 | 目标规划、意图记录、双源召回 |
| 协调 Coding | 权责分明、有防线、越用越稳 | 把关请示、调研吸收、经验积累、摩擦销账 |

### 1.1 七个业务系统

1. **目标规划**：Goal / Milestone 承载长期意图与可核对的达成条件。
2. **意图记录**：Intent 承接值得跨行动推进的想法与未决问题。
3. **双源召回**：每轮动手前，从规范源与事实源召回相关候选并注入上下文。
4. **把关请示**：行动前问是否安排代理审核计划；收口前问是否安排代理复核结果；遇到不掌握的外部信息，先查内部再请示是否联网调查。
5. **调研吸收**：围绕不掌握的问题取证，直到不再产生新认识（`ldvh-researcher`）。
6. **经验积累**：踩坑沉淀为 Pitfall，由后台代理异步记录（`ldvh-experience-recorder`）。
7. **摩擦销账**：系统性阻碍先进缓冲观察，同类累计到阈值后自动晋升为待修的 Friction。

### 1.2 四种交付方式

| 交付方式 | 本仓库承载 |
| :--- | :--- |
| AI 工作引导 | `rules/AGENTS.md`、`skills/`、`PreInvocation` 注入文本、`agents/` |
| 确定性工具 | `server/mcp-server.js` 暴露的 36 个模型可见 MCP 工具（另含 app-only `ldvh_app_api_proxy`）、`cli/ldvh.mjs` |
| Web 呈现 | `web/` 看板（含 5 章节帮助手册 `/help`、跨平台原生目录选择设置页 `/settings`），经 `server/local-daemon.js` 承载；`ui://ldvh/app.html` 单文件自包含打包并通过 `ldvh_app_api_proxy` 隧道代理，兼容本地与远程 `antigravity.google.com` |
| Git 机械守护 | 受管辖仓库内的 `commit-msg` / `pre-commit` Git Gate（仅强拦触及 `ldvh-base/` 或 `specs/` 的受控提交；AI 发起的所有提交按温和引导统一附带 `LDVH-Provider` / `LDVH-Model` 签名） |

### 1.3 四层防线

主控自查 → 机械校验（受控写入、写后回读、Git Gate 终闸）→ 可选独立代理审核（动手前挑刺）→ 可选独立代理复核（收口前核证）。高风险写入（登记/取消管辖、Intent/Norm 创建与终态）始终走 `force_ask` 人工门禁。

## 2. 单核多壳：哪些通用，哪些要按宿主包装

结论：**核心是宿主无关的，换宿主只需写一层很薄的适配壳，不需要重写。**

### 2.1 宿主无关通用层（约九成）

| 目录 | 内容 |
| :--- | :--- |
| `lib/` | 七类事实对象读写与 CAS、Git Gate、双源召回、摩擦晋升、经验授权、事件账 `gate-events.js` |
| `server/mcp-server.js` | 标准 MCP（stdio）服务，任何支持 MCP 的宿主都可直接挂载 |
| `server/local-daemon.js` | 本地/局域网 HTTP 守护服务：Web SPA、设置 API、管辖 API |
| `web/` | React 看板与 Express 业务接口，任何浏览器可直接访问 |
| `cli/` | 独立命令行 |
| `specs/` `skills/` `agents/` | 规范原文与按需加载的操作指引 |

### 2.2 宿主薄适配层（约一成）

行业清单都放在仓库根，宿主按各自规范直接识别；`adapters/` 提供统一契约（`_contract.js`）与安装器。

| 宿主 | 清单 | 适配点 |
| :--- | :--- | :--- |
| Antigravity | `plugin.json`、`mcp_config.json`、`hooks.json`、`rules/AGENTS.md` | Hook 载荷翻译（`hooks/*.mjs`，同时兼容直连工具与懒加载 `call_mcp_tool` / `mcp_tool` 解包及 `overwrite.Arguments._ldvh_context` 注入）、会话签名、`SessionStart` / `PreInvocation` 记账入 `gate-events.jsonl`、MCP App 内嵌看板；安装器同步到 `~/.gemini/config/plugins/ldvh`（必须是真实目录，Junction 会被加载器跳过） |
| Codex | `.codex-plugin/plugin.json`、`.mcp.json`、`skills/` | 无 Hook 与子代理接口，三把关退化为按 skills 自觉执行；安装器可把 `[mcp_servers.ldvh]`（绝对路径）写入 `~/.codex/config.toml` |
| DSH | `adapters/dsh/{package.json,cordis.patch.yml,index.js}` | Cordis 插件：注册核心工具、装宿主接缝、挂载 `/ldvh/api` 与 `/ldvh` |
| Claude Code（预留） | `.claude-plugin/plugin.json`，复用 `.mcp.json` | 暂无专用适配代码 |

新增宿主只需：补一份清单、写一个满足 `validateAdapterContract` 的安装器、登记到 `adapters/_contract.js`。

### 2.2.1 统一数据目录

所有宿主与 CLI 默认读写同一个 `~/.ldvh`。解析顺序仅为 `LDVH_DATA_DIR` → `~/.ldvh`，**刻意不读取宿主注入的 `PLUGIN_DATA`**：Antigravity 只给 Hook 注入它、不给 MCP 注入，采用它会让同一宿主内的 Hook 与 MCP 分库。测试与沙盒用 `LDVH_DATA_DIR` 隔离。

### 2.2.2 `ldvh host` 命令

```text
ldvh host list
ldvh host inspect --host <antigravity|codex|dsh> [--target PATH]
ldvh host setup   --host <antigravity|codex|dsh> [--apply] [--target PATH]
```

`setup` 缺省只演练，加 `--apply` 才写盘。

### 2.3 能力的可移植程度

- **完全通用**：七类事实源、Git Gate、CLI、Web 看板、MCP 工具。
- **依赖宿主 Hook**：自主召回注入、`force_ask` 门禁、文件版本守卫。宿主若没有等价 Hook，这几项会降级为“靠 AI 自觉按 Skill 调用”，机械保障变弱。
- **依赖宿主子代理**：三把关与经验记录需要宿主能派独立子代理；没有则只能由主控自查。

## 3. 本轮重构：三保留、三清理、五打通

### 3.1 三保留

1. 七类事实对象 + CAS 并发保护 + Git Gate 终闸。
2. 高风险写入 `force_ask` 门禁 + 三处把关请示。
3. 经验后台代理记录通道与摩擦缓冲自动晋升漏斗。

### 3.2 三清理（已移除的历史包袱）

1. 删除 `ldvh_probe_host_automation`、`ldvh_inspect_loaded_modules`、`ldvh_collect_subagent_results` 三个工具，工具总数由 38 降至 35（后续新增只读工具 `ldvh_session_signature` 后为 36）。
2. 删除倒计时自动放行相关设置与文案（`reviewAskTimeoutEnabled`、`reviewAskTimeoutSeconds`），精简把关工具说明。
3. Web 诊断页不再依赖旧宿主的会话压缩日志与 `zstd`，改读本插件自己的事件账。

### 3.3 五打通

1. **真实事件账**：`~/.ldvh/ldvh/gate-events.jsonl`（环形保留最近 500 条），诊断页直读。
2. **两处缺陷修复**：写文件成功后刷新文件版本基线（连续编辑不再被自己拦截）；摩擦晋升改用当前会话签名。
3. **三把关与两积累协同**：开关状态用一行提示注入会话；`ldvh_review_ask` 支持显式留痕。
4. **召回可见回显**：命中召回时附带一行用户可见提示。
5. **原生 `skills/`**：`ldvh-onboarding`、`ldvh-controlled-commit`、`ldvh-governance-flow`。
