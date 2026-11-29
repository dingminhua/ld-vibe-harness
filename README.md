# LDVH · LD Vibe Harness

> **对齐 Vibe，协调 Coding** —— 开源的多宿主 AI 编程治理插件。

AI 编程的两个老问题：

- **Vibe 漂移**：会话一长或换会话，AI 就忘了项目目标、既定规矩与未决想法，开始凭感觉改代码。
- **Coding 失控**：AI 自己写、自己说“改好了”；踩过的坑下周重踩；反复卡壳的毛病没人记账；关键约定被顺手改掉也没人拦。

LDVH 给 AI 套一副工程缰绳：把目标、想法、规范、经验、摩擦沉淀成**结构化事实**，每轮动手前自动召回，高风险写入必须人工点头，提交前由 Git Gate 机械把关。

## 支持的宿主

| 宿主 | 接入方式 | MCP 工具 | Hook 自动注入 | 子代理把关 | 内嵌看板 |
| :--- | :--- | :---: | :---: | :---: | :---: |
| Antigravity | `plugin.json` + `mcp_config.json` + `hooks.json` | ✅ | ✅ | ✅ | ✅ |
| Codex | `.codex-plugin/plugin.json` + `.mcp.json` | ✅ | — | — | 浏览器 |
| DSH | `adapters/dsh`（Cordis 插件） | ✅ | — | ✅ | ✅ |
| Claude Code | `.claude-plugin/plugin.json`（预留） | ✅ | — | — | 浏览器 |

“—”表示该宿主暂无等价接口，对应能力退化为按 `skills/` 指引由主控自觉执行；事实源、工具与 Git Gate 不受影响。

三个宿主默认**共享同一个数据目录 `~/.ldvh`**：在 Antigravity 里记下的目标与经验，换到 Codex 或 DSH 照样能召回。需要隔离时设置环境变量 `LDVH_DATA_DIR`。

## 七个业务系统

| 价值 | 业务系统 | 作用 |
| :--- | :--- | :--- |
| 对齐 Vibe | 目标规划 | Goal / Milestone 承载长期意图与可核对的达成条件 |
| 对齐 Vibe | 意图记录 | Intent 承接值得跨行动推进的想法与未决问题 |
| 对齐 Vibe | 双源召回 | 每轮动手前从规范源与事实源召回相关候选 |
| 协调 Coding | 把关请示 | 行动前审方案、收口前复核结果、不掌握时先内查再请示联网 |
| 协调 Coding | 调研吸收 | 零上下文调研子代理联网取证并沉淀报告 |
| 协调 Coding | 经验积累 | 踩坑沉淀为 Pitfall，由后台代理异步记录 |
| 协调 Coding | 摩擦销账 | 系统性阻碍先进缓冲，累计到阈值自动晋升为待修 Friction |

四层防线：主控自查 → 机械校验（受控写入、回读、Git Gate）→ 可选代理审核 → 可选代理复核。登记/取消管辖、Intent/Norm 创建与终态等高风险写入始终走人工门禁。

## 快速开始

需要 Node.js ≥ 22.15。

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

# Codex：写入 ~/.codex/config.toml 的 [mcp_servers.ldvh] 并同步 skills
node cli/ldvh.mjs host setup --host codex --apply

# DSH：用 DSH 自带命令登记
dsh plugin --profile <profile> add ./adapters/dsh
```

登记一个受管辖项目（需要你明确确认）：

```bash
node cli/ldvh.mjs governed-project install --project /abs/path/to/repo --id my-repo --human-confirmed
```

## Web 看板

本地 Web 看板与设置页默认监听 `0.0.0.0:3299`（端口被占用时回退到随机空闲端口），本机与局域网设备都能访问：`http://127.0.0.1:3299/ldvh/`。诊断页读取插件自己的事件账 `~/.ldvh/ldvh/gate-events.jsonl`，展示真实的工具调用与拦截情况。

## 目录结构

```text
plugin.json  mcp_config.json  hooks.json        Antigravity 清单
.codex-plugin/plugin.json  .mcp.json            Codex 清单（.mcp.json 同时供 Claude Code 使用）
.claude-plugin/plugin.json                      Claude Code 清单
lib/ server/ hooks/ cli/                        宿主无关核心：事实源、MCP 服务、Hook 引擎、命令行
adapters/                                       三宿主薄适配层与安装器
skills/ agents/ rules/                          操作指引、子代理与治理锚点
web/                                            React 看板与 Express 接口
specs/                                          规范原文
```

更多设计见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)，版本变化见 [CHANGELOG.md](CHANGELOG.md)。

## 开发

```bash
npm run lint
npm test
```

## 许可

MIT。旧版代码保留在分支 `backup/main-legacy`。
