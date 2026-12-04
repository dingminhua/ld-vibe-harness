# LD Vibe Harness

给 AI 套一副工程缰绳。LDVH 把目标、想法、规范、经验沉淀成**结构化事实**，每轮动手前自动召回，高风险写入必须人工点头，提交前由 Git Gate 机械把关。

## 做什么

- **目标不漂移**：会话一长或换会话，AI 容易忘掉项目目标、既定规矩与未决想法。LDVH 把这些存成 `Goal`、`Intent`、`Norm`、`Report`、`Pitfall` 五类事实，按需召回注入上下文。
- **Coding 不失控**：AI 自己写、自己说「改好了」不算数。高风险写入走人工门禁，提交前由 Git Gate 逐条核对约定。
- **经验能复用**：踩过的坑与工具卡点落成 `Pitfall`，下次同路径触及前定向提醒，不必重踩。

## 用在哪

三个宿主共享同一个数据目录 `~/.ldvh`：在 Antigravity 里记下的目标与经验，换到 Codex 或 DSH 照样能召回。需要隔离时设置环境变量 `LDVH_DATA_DIR`。

| 宿主 | 接入方式 |
| :--- | :--- |
| Antigravity | `plugin.json` + `mcp_config.json` + `hooks.json` |
| Codex | 原生本地插件 + `~/.codex/agents`（`.codex-plugin/plugin.json` + `.mcp.json` + `hooks/codex.json`） |
| DSH | 本包同时承载 Host 与 Client 两个平面 |

在 DSH 里，插件提供三处界面：

- **设置页**：注册在设置面板的独立分节，含 Web 总开关、两个 Tab 挂载开关、召回预算档位、收口前复核、静默执行与倒计时、受管辖项目配色。
- **对话内嵌**：在会话视图里直接打开 LDVH 看板。
- **侧边栏内嵌**：经 `dsh-better-sidebar` 接入；未安装该插件时静默降级，不影响其余功能。

两个内嵌页会跟随当前会话所属的受管辖项目切换：同项目内切会话不重载页面，跨项目才换页。

## 设置存在哪

所有宿主的设置都写在共享数据根的 `~/.ldvh/ldvh/settings.yaml`，DSH 设置页经 `/ldvh/api/plugin-settings` 读写同一份文件。这样 DSH 侧的改动对 Antigravity 与 Codex 同样可见，不会出现两套配置。

## 边界

- 内嵌看板需要先构建前端产物（`web/` 目录下 `pnpm run build:dsh`），否则 `/ldvh` 只显示未构建提示页。
- 倒计时开关依赖宿主提供 `userQuestions.askTimed`，只有 DSH 具备该能力；其它宿主下该开关不生效，请示照常等待人工答复。
- 在侧边聊天等无法弹出交互确认卡片的会话中，高风险写入（管辖登记、Intent/Norm 创建与终态）支持降级为正文呈报并取得 Human 明确文字同意后传 `human_confirmed=true` 放行；主对话仍优先走宿主交互确认，子代理始终禁止绕过。
- 事实源、工具与 Git Gate 不依赖任何宿主的界面能力，宿主界面缺失时这些能力不受影响。

更多设计说明见 `docs/ARCHITECTURE.md`，变更记录见 `CHANGELOG.md`。
