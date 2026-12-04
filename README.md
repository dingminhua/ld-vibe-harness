<p align="center">
  <img src="assets/ldvh-plugin-icon-128.png" width="88" alt="LDVH 图标" />
</p>

<h1 align="center">LDVH · LD Vibe Harness</h1>

<p align="center"><b>把目标、规范、意图与踩坑经验落成随 Git 演进的结构化事实，用轻量索引召回、人工门禁与 Git Gate 约束 AI 协作。</b></p>

<p align="center">
  <a href="README.en.md">English</a> ·
  <a href="#支持的宿主">支持的宿主</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#web-看板">Web 看板</a> ·
  <a href="CHANGELOG.md">更新日志</a> ·
  <a href="RELEASING.md">发布流程</a> ·
  <a href="https://github.com/dingminhua/ld-vibe-harness/issues">问题反馈</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/ld-vibe-harness"><img src="https://img.shields.io/npm/v/ld-vibe-harness?style=flat-square&label=npm&color=cb3837" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/ld-vibe-harness"><img src="https://img.shields.io/npm/d18m/ld-vibe-harness?style=flat-square&label=downloads&color=cb3837" alt="npm downloads"></a>
  <a href="https://github.com/dingminhua/ld-vibe-harness/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/dingminhua/ld-vibe-harness/ci.yml?branch=main&style=flat-square&label=tests" alt="test status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/dingminhua/ld-vibe-harness?style=flat-square" alt="MIT license"></a>
  <a href="https://github.com/dingminhua/ld-vibe-harness/stargazers"><img src="https://img.shields.io/github/stars/dingminhua/ld-vibe-harness?style=flat-square" alt="GitHub stars"></a>
</p>

**LD Vibe Harness** 是 LaoDing 基于长期 AI 协作开发经验所作的一种探索，为 Human 与 AI 协同推进长期项目提供清晰边界、可靠依据和可复用的经验、规则与能力，帮助工作持续接续，并为项目在实际积累中逐步变得更稳定、更可控、更高效创造条件，简称为 **LDVH**。

AI 编程的两个老问题：

- **Vibe 漂移**：会话一长或换会话，AI 就忘了项目目标、既定规矩与未决想法，开始凭感觉改代码。
- **Coding 失控**：AI 自己写、自己说“改好了”；踩过的坑和工具卡点下周重踩；关键约定被顺手改掉也没人拦。

LDVH 给 AI 套一副工程缰绳：把目标、想法、规范、经验沉淀成**结构化事实**，每轮动手前自动召回，高风险写入必须人工点头，提交前由 Git Gate 机械把关。

## 支持的宿主

| 宿主 | 接入方式 | MCP 工具 | Hook 自动注入 | 人工门禁 | 子代理把关 | 内嵌看板 |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| Antigravity | `plugin.json` + `mcp_config.json` + `hooks.json` | ✅ | ✅（兼容直连与 `call_mcp_tool`） | Hook 验签 Human Gate（主对话 2 选项 `ask_question` 审批；侧边/无弹窗聊天正文呈报后凭文字同意 + `human_confirmed=true` 降级放行） | ✅ | ✅（本地 + 远程自包含 MCP App） |
| Codex | 原生本地插件 + `~/.codex/agents` | ✅ | ✅（审核并信任 Hooks 后） | MCP 审批 + 对话文字确认 `human_confirmed=true` / Web / CLI | ✅（独立 Codex 代理） | 浏览器 |
| DSH | `adapters/dsh` + `lib/client.js`（Host + Client 双平面） | ✅ | — | 内嵌交互卡片（侧边/无弹窗聊天正文呈报后凭文字同意 + `human_confirmed=true` 降级放行） | ✅ | ✅（宿主内设置页 + 对话/侧边栏 Tab） |

“—”表示该接入目前没有对应的自动化能力。Codex 会话署名读取本机 Codex 保存的会话与回合记录。

三个宿主默认**共享同一个数据目录 `~/.ldvh`**：在 Antigravity 里记下的目标与经验，换到 Codex 或 DSH 照样能召回。需要隔离时设置环境变量 `LDVH_DATA_DIR`。

## 六个业务系统

| 价值 | 业务系统 | 作用 |
| :--- | :--- | :--- |
| 对齐 Vibe | 目标规划 | Goal 承载项目长期目标陈述与达成边界 |
| 对齐 Vibe | 意图记录 | Intent 承接项目跨行动要推进的事情与待决方向线 |
| 对齐 Vibe | 双源召回 | 每轮动手前按预算从规范源与事实源注入轻量候选索引、常驻 Goal 锚点与同回合路径上下文提醒，支持按节渐进式精读 |
| 协调 Coding | 把关请示 | 统一收口前把关提请题面（`代理复核 / 主控自查 / 直接推进` 三选一，支持静默执行模式） |
| 协调 Coding | 调研吸收 | 主控先内查再按需收集外部或代码证据，按内容性质沉淀三形态 Report（`research` 外部调研 `urls` 溯源 / `summary` 阶段总结禁 `urls` 内部锚点逐字摘录 / `reference` 未验证信息禁 `urls` 免内部锚点校验，创建后不可变更） |
| 协调 Coding | 经验积累 | 已验证失败机制与反复卡点有效临时规避统一沉淀为 Pitfall，由后台代理异步查重创建 |

三层防线：主控自查 → 机械校验（受控写入、写后回读、Git Gate）→ 可选代理复核（收口前）。登记/取消管辖、Intent/Norm 创建与终态等高风险写入始终走人工门禁（Human 确认后若机械校验失败，授权保留供修正参数直接重试，直至落盘成功才失效）。

## 快速开始

需要 Node.js ≥ 22.15（通过 npm 包安装已预含 `web/dist`、`web/api-js`、`web/shared-js` 与 `lib/*.bundle.json`；从源码仓库直接运行需先构建前端看板）。

```bash
git clone https://github.com/dingminhua/ld-vibe-harness.git
cd ld-vibe-harness
npm install
(cd web && pnpm install && pnpm run build:dsh)   # 构建 Web 看板（web/dist 不入库）
```

查看支持的宿主与接入状态：

```bash
node cli/ldvh.mjs host list
node cli/ldvh.mjs host inspect --host antigravity
```

各宿主接入（不加 `--apply` 只演练、不写盘）：

```bash
# Antigravity：同步到 ~/.gemini/config/plugins/ldvh
node cli/ldvh.mjs host setup --host antigravity --apply

# Codex：注册 LDVH Local 插件目录并安装原生代理
node cli/ldvh.mjs host setup --host codex --plugin --apply

# DSH：用 DSH 自带命令登记
dsh plugin --profile <profile> add ./adapters/dsh
```

Codex 安装后开一条本地会话，在桌面端的「设置 → Hooks」或 CLI 的 `/hooks` 中审核并信任 LDVH 的插件 Hooks。安装器为本机生成绝对运行入口。移动源码或 npm 安装目录后重新运行安装命令。省略 `--plugin` 可使用 MCP 直连和技能，自动召回与代理授权绑定由原生插件 Hooks 提供。

登记一个受管辖项目（需要你明确确认）：

```bash
node cli/ldvh.mjs governed-project install --project /abs/path/to/repo --id my-repo --human-confirmed
```

### 跨宿主复核与诊断

- `ldvh_review_receipt` 可生成、交还和核对带暂存内容身份的复核回执。收口请示携带 `bind_staged_content=true` 和待核对的 `claims` 时，独立复核任务书会附上内容身份。预检可显式带入回执，查看它与当前暂存区是否相符。
- `ldvh_trace_intent` 使用已完成 Intent 的 UID 定位当前项目 Goal、明示的 Norm / Report 引用、断链和本地 Git 证据。
- `ldvh_report_session` 用 `export` 交出版本化证据快照，再在另一会话用 `restore` 恢复。`ldvh_pitfall_arm_delegate` 的可选 `evidence` 包含失败输出、复现位置与步骤、验证方法及结果，随回执交给已授权记录代理。
- `node cli/ldvh.mjs recall evaluate` 运行固定召回基线。需要测自己的仓库时，传 `--cases FILE --project PATH`，JSON 用例格式可从默认评测的 `--json` 输出中查看每项 `input`。
- `node cli/ldvh.mjs host doctor --host codex --project .` 只读检查接入状态，也可指定 `antigravity` 或 `dsh`。看板「诊断」页可按会话、回合、代理、事实或快照查找关联事件。

## Web 看板

- **多端访问**：本地守护服务默认监听 `0.0.0.0:3299`（端口冲突自动顺延），本机与局域网设备均可访问 `http://127.0.0.1:3299/ldvh/`。Antigravity 面板内的 MCP App（`ui://ldvh/app.html`）采用单文件自包含打包并通过 `ldvh_app_api_proxy` 隧道代理请求，在远程 `antigravity.google.com` 同样全功能直连可用；插件同步或异常关闭时支持热重载与并发自愈。
- **核心页面**：聚焦（项目/分支两级视角、Goal 目标陈述、Intent 健康度与近期动态）、五类事实对象看板、目录、变更、提交、诊断（单页统一观测面板，直读 `~/.ldvh/ldvh/gate-events.jsonl`，聚合 `MCP` / `DSH` / `Hook` / `CLI` / `Git Gate` 渠道并区分异常拦截与待确认流程中，支持按会话、回合、代理、事实、提交快照与复核内容追踪关联事件）、设置（独立的「自主召回预算」`10–50 KB`、「经验积累」、「收口前复核与静默执行开关」与「管辖项目与 Git Gate 管理」，支持系统原生目录选择框及三层垂直布局的管辖项目卡片以适配窄侧栏）以及 5 章节帮助手册（`/help`）。
- **预编译直跑**：前端构建产物包含 `web/api-js` 与 `web/shared-js` 预编译后端，免实时转译启动。

| 聚焦总览（Goal / 意图健康度 / 近期动态） | 结构化事实看板（五类对象管理） |
| :---: | :---: |
| ![聚焦总览](docs/screenshots/01-focus.png) | ![结构化事实看板](docs/screenshots/02-facts.png) |
| **诊断与事件账（MCP / DSH / Hook / CLI / Git Gate）** | **五章节交互式帮助手册** |
| ![诊断与事件账](docs/screenshots/03-diagnostics.png) | ![帮助手册](docs/screenshots/04-help.png) |

## 受控提交与统一署名

- 仓库提供 **27 个模型可见 MCP 工具**（含只读路由自查工具 `ldvh_session_signature`、复核回执 `ldvh_review_receipt` 与已完成 Intent 追溯 `ldvh_trace_intent`）及 app-only 隧道工具 `ldvh_app_api_proxy`。
- 在受管辖仓库中，AI 发起任何 `git commit` 均统一先查询 `ldvh_session_signature`，使用中文标题、`关键变更:` 以及 `LDVH-Provider` / `LDVH-Model` trailer 署名；Git Gate 仅在暂存区触及 `ldvh-base/`、`specs/` 或 `plugin-specs/` 时强拦，不阻碍人类手工提交与 `git merge`。
- **术语提示**：v2 已将 `Spark → Intent`（`ldvh-base/intents/`），并移除 `Milestone` 与 `Friction` 层级（旧仓残留目录自动忽略，推进事项统一收敛至 `Intent`，反复卡点有效临时规避沉淀为 `Pitfall`）；Report 已精简为 `research` / `summary` / `reference` 三形态（移除 `audit` 与 `action`，历史文件可归档至 `docs/`），并已移除行动前审查请示与联网调查提请（`ldvh_research_consult`、`ldvh-pre-action-reviewer`、`ldvh-researcher`），仅保留收口前独立复核请示，旧仓迁移指引见看板帮助页「自检与排错」。

## 目录结构

```text
plugin.json  mcp_config.json  hooks.json        Antigravity 清单
.codex-plugin/plugin.json  .mcp.json  hooks/codex.json  Codex 清单
lib/ server/ hooks/ cli/                        宿主无关核心：事实源、MCP 服务、Hook 引擎、命令行
adapters/                                       多宿主薄适配层与安装器
skills/ agents/ rules/                          操作指引、子代理与治理锚点
plugin-specs/                                   随包内置的运行时结构化规范（16 份 YAML）
web/                                            React 看板与 Express 接口
specs/                                          开发期完整中文规范原文（不随 npm 包分发）
```

更多设计见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)，版本变化见 [CHANGELOG.md](CHANGELOG.md)。

## 开发

```bash
npm run check   # 依次执行 build:bundles + lint + build:web + check:pii + test
npm run lint
npm test
```

## 隐私、发布与许可

- **隐私与数据边界**：全本地运行、零遥测，详见 [docs/PRIVACY.md](docs/PRIVACY.md)。
- **发布流程**：详见 [RELEASING.md](RELEASING.md)。
- **开源许可**：[MIT](LICENSE)（Copyright (c) 2026 LaoDing）。旧版代码归档在分支 `backup/main-legacy`。
