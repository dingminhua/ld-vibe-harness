<p align="center">
  <img src="assets/ldvh-plugin-icon-128.png" width="88" alt="LDVH 图标" />
</p>

<h1 align="center">LDVH · LD Vibe Harness</h1>

<p align="center"><b>把项目目标、意图、长效规范与踩坑经验落盘为随 Git 演进的结构化事实，以路径精准提醒、人工门禁、后台经验沉淀与中文无感 Git Gate 护航 AI 协作。</b></p>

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

| 宿主 | 接入方式 | 核心工具 | Hook 自动注入 | 人工门禁 | 经验子代理 | 内嵌看板 |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| Antigravity | `plugin.json` + `mcp_config.json` + `hooks.json` | ✅ | ✅（兼容直连与 `call_mcp_tool`） | Hook 验签 Human Gate（主对话 2 选项 `ask_question` 审批；侧边/无弹窗聊天正文呈报后凭文字同意 + `human_confirmed=true` 降级放行） | ✅ | ✅（本地 + 远程自包含 MCP App） |
| Codex | 原生本地插件 + `~/.codex/agents` | ✅ | ✅（审核并信任 Hooks 后） | MCP 审批 + 对话文字确认 `human_confirmed=true` / Web / CLI | ✅（独立 Codex 代理） | 浏览器 |
| DSH | `adapters/dsh` + `lib/client.js`（Host + Client 双平面） | ✅ | — | 内嵌交互卡片（侧边/无弹窗聊天正文呈报后凭文字同意 + `human_confirmed=true` 降级放行） | ✅ | ✅（宿主内设置页 + 对话/侧边栏 Tab） |

“—”表示该接入目前没有对应的自动化能力。Codex 会话署名读取本机 Codex 保存的会话与回合记录。

三个宿主默认**共享同一个数据目录 `~/.ldvh`**：在 Antigravity 里记下的目标与经验，换到 Codex 或 DSH 照样能召回。需要隔离时设置环境变量 `LDVH_DATA_DIR`。

## 核心支柱（LDVH 2.0）

| 价值 | 核心机制 | 作用 |
| :--- | :--- | :--- |
| 对齐 Vibe | 目标规划（Goal） | Goal 单例冻结项目长期目标陈述与达成边界 |
| 对齐 Vibe | 意图（Intent 2.0） | 管理 `active` / `parked` / `idea` / `done` / `dropped` 主线，配合免门禁本机收件箱（`propose` / `promote`）与跨分支透视 |
| 对齐 Vibe | 路径精准提醒 & 轻量 Norm 目录 | 仅在读写文件时按 `paths` / `symbols` 精准弹出历史 Pitfall 提醒（零词法噪音），按会话增量推送轻量 Goal / Norm 目录 |
| 协调 Coding | 后台经验沉淀 & 静默对抗复核 | 主控授权后台 `ldvh-experience-recorder` 查重/写入/软退役 Pitfall；高风险改动由只读 `ldvh-reviewer` 静默复核 |

两层防线：主控自查 → 机械校验（CAS 并发保护、写后回读、Git Gate 终闸）。登记/取消管辖、Goal 修改、Intent 正式入库/终态、Norm 创建/修改/退役均走高风险人工门禁（Human 确认后若机械校验失败，授权保留供修正参数直接重试直至落盘）。

## 快速开始

需要 Node.js ≥ 22.15（通过 npm 包安装已预含 `web/dist`、`web/api-js` 与 `web/shared-js`；从源码仓库直接运行需先构建前端看板）。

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
# Antigravity：同步到 ~/.gemini/config/plugins/ldvh，并同步共享 Git Gate 运行时
node cli/ldvh.mjs host setup --host antigravity --apply

# Codex：注册 LDVH Local 插件目录并安装原生代理
node cli/ldvh.mjs host setup --host codex --plugin --apply

# DSH：用 DSH 自带命令登记
dsh plugin --profile <profile> add .
```

Codex 安装后开一条本地会话，在桌面端的「设置 → Hooks」或 CLI 的 `/hooks` 中审核并信任 LDVH 的插件 Hooks。安装器为本机生成绝对运行入口。移动源码或 npm 安装目录后重新运行安装命令。省略 `--plugin` 可使用 MCP 直连和技能，自动召回与代理授权绑定由原生插件 Hooks 提供。

登记受管辖项目（需人工确认）或平滑升级存量 1.0 仓库至 2.0：

```bash
node cli/ldvh.mjs governed-project install --project /abs/path/to/repo --id my-repo --human-confirmed
node cli/ldvh.mjs migrate --project /abs/path/to/repo --apply --archive-reports
```

### 跨宿主复核与诊断

- **11 个核心治理工具**：覆盖管辖解析与登记（`ldvh_resolve_governance_scope` / `ldvh_project_admin`）、Goal / Intent / Norm / Pitfall 读写（`ldvh_goal_write`、`ldvh_intent_list/write`、`ldvh_norm_list/write`、`ldvh_pitfall_list/write`）、经验授权（`ldvh_pitfall_arm_delegate`）与 Git 只读差异（`ldvh_git_diff_read`）；Antigravity 另提供 `ldvh_open_dashboard` 与 app-only 代理 `ldvh_app_api_proxy`。
- `ldvh_pitfall_arm_delegate` 的可选 `evidence` 携带失败输出、复现步骤与验证结果交给后台记录代理；需要软退役已失效 Pitfall 时支持死路径实证校验。
- `node cli/ldvh.mjs host doctor --host antigravity --project .` 只读核对接入状态，也可指定 `codex` 或 `dsh`。看板「诊断」页可按会话、回合、代理、事实或快照查找关联事件。

## Web 看板

- **多端访问**：本地守护服务默认监听 `0.0.0.0:3299`（端口冲突自动顺延），本机与局域网设备均可访问 `http://127.0.0.1:3299/ldvh/`。Antigravity 面板内的 MCP App（`ui://ldvh/app.html`）采用单文件自包含打包并通过 `ldvh_app_api_proxy` 隧道代理请求，在远程 `antigravity.google.com` 同样全功能直连可用；插件同步或异常关闭时支持热重载与并发自愈。
- **核心页面**：意图（活跃 / 搁置 / 灵感三态流转、本机收件箱认领与跨分支意图透视）、规范（生效规范清单与 Goal 边界）、经验（`paths` / `symbols` 绑定与命中统计）、目录、变更与提交（工作区/暂存区与历史已删文件 Diff 查看、中文提交与署名审计）、诊断（单页统一观测面板直读 `~/.ldvh/ldvh/gate-events.jsonl`，聚合 `MCP` / `Hook` / `CLI` / `Git Gate` 多渠道，支持关联追踪）、设置（「经验积累」开关、原生目录选择框与三层垂直布局的管辖项目卡片）以及精简 3 视图帮助速查（`/help`）。
- **预编译直跑**：前端构建产物包含 `web/api-js` 与 `web/shared-js` 预编译后端，免实时转译启动。

| 意图（Goal 锚点 / 待认领 / 推进中） | 经验（paths/symbols 绑定与命中统计） |
| :---: | :---: |
| ![意图](docs/screenshots/01-focus.png) | ![经验](docs/screenshots/02-facts.png) |
| **诊断与事件账（MCP / Hook / CLI / Git Gate）** | **3 视图工程速查帮助页** |
| ![诊断与事件账](docs/screenshots/03-diagnostics.png) | ![帮助](docs/screenshots/04-help.png) |

## 中文无感 Git Gate 与自动署名

- 仓库提供 **11 个模型可见核心治理工具**，Antigravity 另含 `ldvh_open_dashboard` 与 app-only 代理 `ldvh_app_api_proxy`。
- 托管 Git Hook（`3.1.0`）实现了**无感自动署名与温和中文门禁**：
  - `prepare-commit-msg` 在存在活跃 AI 会话分片时自动通过 `git interpret-trailers` 注入权威 `LDVH-Provider` / `LDVH-Model` trailer，并延后至 `commit-msg` 校验通过后才原子清理分片；
  - 所有提交（Merge / Revert 除外）首行须包含中文描述，**日常源码提交免逐文件点名**；仅在暂存区触及 `ldvh-base/` 时额外校验 frontmatter/UID、活跃 Norm `direction_key` 唯一性与活跃 AI 署名。
- **术语提示**：当前事实模型为 `Goal` 单例与 `ldvh-base/intents/`、`ldvh-base/norms/`、`ldvh-base/pitfalls/` 三类目录事实；历史 `ldvh-base/reports/` 已从活跃载体移除，仅作 `ldvh migrate` 迁移输入归档至 `docs/archived-reports/`。

## 目录结构

```text
plugin.json  mcp_config.json  hooks.json                 Antigravity 清单
.codex-plugin/plugin.json  .mcp.json  hooks/codex.json   Codex 清单
package.json  cordis.patch.yml  adapters/dsh/            DSH Host + Client 双平面与适配层
lib/  server/  hooks/  cli/                              宿主无关核心：事实源、MCP 服务、Hook 引擎、命令行
adapters/                                                多宿主薄适配层与安装器
skills/  agents/  rules/                                 操作指引、后台子代理与治理锚点
web/                                                     React 看板与 Express 业务接口（含预编译产物）
docs/                                                    架构说明、隐私声明、发布文档与脱敏截图
```

更多设计见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)，版本变化见 [CHANGELOG.md](CHANGELOG.md)。

## 开发

```bash
npm run check   # 依次执行 lint + build:web + check:pii + test
npm run lint
npm test
```

## 隐私、发布与许可

- **隐私与数据边界**：全本地运行、零遥测，详见 [docs/PRIVACY.md](docs/PRIVACY.md)。
- **发布流程**：详见 [RELEASING.md](RELEASING.md)。
- **开源许可**：[MIT](LICENSE)（Copyright (c) 2026 LaoDing）。旧版代码归档在分支 `backup/main-legacy`。
