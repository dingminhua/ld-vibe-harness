# 变更日志

## [0.6.0] - 2026-12-18

**LDVH 2.0 核心价值瘦身重构**：砍掉高噪音的法条编号注入、聊天关键词词法召回、重表单 `Report` 三态状态机与繁琐请示仪式，聚焦高信噪比工程防错——按文件路径/符号精准触发 `Pitfall` 提醒、轻量 `Norm` 增量目录与 `Human Gate`、`Intent 2.0` 意图指挥板与收件箱、后台经验沉淀与静默对抗复核（`ldvh-reviewer`），以及中文无感 `Git Gate 3.1.0`。

### 新增

- **Intent 2.0 意图指挥板与本机收件箱**：新增 `active` / `parked` / `idea` 三非终态与 `done` / `dropped` 终态流转，支持免门禁本机收件箱（`ldvh_intent_write(action="propose")`、`promote`、`dismiss`）防止顺路灵感丢失，并提供跨分支未合入意图只读透视（`listOtherBranchIntents`）。
- **文件路径 / 符号精准提醒（`source-recall.js`）**：按触及源码的 `paths` glob（含 `{a,b}` 展开）与 `symbols` 在读写文件时精准触发 `【LDVH 路径提醒】`，同步记录 `pitfall-stats.json` 命中次数并支持跨回合高危 `pendingRiskReminder` 提醒。
- **静默对抗复核与只读 Git Diff**：新增只读 Git 差异工具 `ldvh_git_diff_read`（含 `--no-textconv`、`staged`/`head_ref` 互斥及 pathspec 注入防护）供 `ldvh-reviewer` 独立复核高风险变更。
- **存量仓平滑迁移工具（`ldvh migrate`）**：一键幂等将旧 `open`/`implemented`/`discarded` Intent 归一至 2.0 状态、自动从 `scope`/`trigger_signal` 提取仓内真实路径补全 `paths`、检测纯字面死路径 Pitfall，并支持 `--archive-reports` 将旧 `ldvh-base/reports/` 归档至 `docs/archived-reports/`。

### 变更

- **Git Gate 升级至 `3.1.0`（中文无感自动署名）**：取消日常源码提交逐文件点名（`关键变更:`）限制，所有提交首行须包含中文描述；`prepare-commit-msg` 自动注入 `LDVH-Provider` / `LDVH-Model` 署名分片并延后至 `commit-msg` 通过后再原子清理；仅暂存 `ldvh-base/` 时执行严格载体完整与 `direction_key` 唯一校验。
- **Hook 上下文极简瘦身**：`PreInvocation` 改为会话首轮极简一行 Intent 计数摘要（`intentSummaryInjected` 独立持久化不重灌）与 Goal / Norm 目录增量推送；`hooks.json` 与 `hooks/hook-engine.js` 补齐 Antigravity 4 种写工具识别与多路径提取；收窄子代理文件限制至高危治理代理，确保普通编码子代理可修改源码。
- **Norm 与 Pitfall 2.0 轻量化**：Norm 支持自由正文（Web 展示层自动派生 `when_to_read`）并支持 `paths:` 绑定与独立元数据增删；Pitfall 支持极简 3 段式（`根因` / `规避` / `影响范围`）及带实证 `retired` 软退役；经验授权账归一化 Windows 路径大小写并在 `hasHookChannel` 下自动重载。
- **DSH 宿主对齐（`1f918f26`）与 Web 看板升级**：DSH 适配层与文档同步清理 `Report` 活跃入口、Hook 版本齐升 `3.1.0`；Web 看板重构意图指挥板与踩坑雷达，新增工作区/提交已删文件虚拟路径 Diff（`resolveProjectVirtualTarget`），统一 2.0 UUID/短前缀引用解析（`parseObjectRefType`），修复空态转圈、浅色 Diff 绿色对比度、MCP App 主题联动（`ldvh:host-theme`）与沙盒剪贴板/外链降级，统一标题为「LDVH 治理看板」。

### 修复

- 修复 `goal-tools.js` 缺失 `hostSeams` 未 fail-closed、`host-seams.js` Norm `update` 门禁文案缺位、`pitfall-writer.js` 围栏代码块与末尾空章误判、`pitfall-stats.js` `projectId` 路径穿越及 `migrate.js` 前缀绕过与 glob 误判死路径问题。
- 修复 `git-gate-runner.js` / `commit-validation.js` 含空格路径与缓存失效漏洞，修复 `intent-tools.js` 跨分支已结项意图复活、`CAS` 后置与 `promote` 标题回退问题。
- 修复看板 `intents/board` 筛选后统计归零、`?project=` 查询参数识别、`Help` `/objects/report` 断链与 `Diagnostics` 过时渠道筛选。

### 移除

- **彻底移除重治理外壳**：删除 `plugin-specs/`、静态 `specs/`、`lib/*.bundle.json` 与 `build:bundles`、全量聊天词法召回与召回预算挡位（10–50 KB）、`Report` 活跃载体、`ldvh_session_signature` / `ldvh_precheck_git_commit`、`ldvh_review_ask` 请示倒计时仪式与 `ldvh recall evaluate`。

### 升级提示

- **Antigravity**：执行 `node cli/ldvh.mjs host setup --host antigravity --apply` 同步 `~/.gemini/config/plugins/ldvh`、热重载看板并更新共享 Git Gate 运行时，随后在插件管理页刷新 MCP 服务，并在现有仓库运行 `node cli/ldvh.mjs governed-project repair-hooks` 升级托管 Hook 至 `3.1.0`。
- **存量事实源平滑迁移**：在受管辖仓库执行 `node cli/ldvh.mjs migrate --project . --apply --archive-reports`。
- **Codex / DSH**：更新至 `ld-vibe-harness@0.6.0`，分别执行 `node cli/ldvh.mjs host setup --host codex --plugin --apply` 或 `dsh plugin --profile <profile> add .`。

## [0.5.0] - 2026-12-05

精简把关点位至收口前独立复核、统一跨宿主共享 Git Gate 运行时并打通三宿主侧边/无弹窗聊天事实对象写入与经验自动沉淀机械守卫，模型可见 MCP 工具收敛至 27 个。

### 新增

- **跨宿主共享 Git Gate 运行时**：统一提取受管辖项目 Git Gate 运行时及 Node/Shell 解释器能力探活，修复外部宿主覆写钩子后在会话终端无法执行、及跨宿主共享 `~/.ldvh` 时的钩子自修与体检一致性问题。
- **三宿主侧边/无弹窗聊天文字确认降级**：打通 Antigravity、DSH 与 Codex 在侧边聊天或无弹窗会话中的事实对象受控写入（`ldvh_register_governed_project`、`ldvh_unregister_governed_project`、`ldvh_intent_write`、`ldvh_norm_write` 新增可选 `human_confirmed` 参数），主对话仍优先走交互确认，跨回合防自批，子代理严禁降级；同时在 `adapters/dsh/index.js` 补全 `gate-events.jsonl` 的 `codes` 与 `detail` 明细。
- **经验（Pitfall）自动沉淀机械守卫**：在 `lib/ask-text-guard.js`、Antigravity `PreToolUse(ask_question)` 与 DSH `tools.guard` 新增自造「是否沉淀 Pitfall」弹窗拦截，放行既有 Pitfall 废止与归类分流请示，纠偏直接调用 `ldvh_pitfall_arm_delegate` 并后台派发 `ldvh-experience-recorder`。

### 变更

- **全量同步文档、设置页与帮助手册**：同步更新 `README.md`、`README.en.md`、`docs/DETAIL.md`、`docs/ARCHITECTURE.md`、`web/src/pages/Settings.tsx`、`web/src/i18n/locales.ts`、`lib/client.js` 与指引技能文本（修正 27 工具计数、收口前复核开关与 DSH 倒计时说明、侧边聊天降级规则及免事前请示沉淀经验规范）。

### 修复

- **Windows CRLF 换行兼容**：修复 `specs/` 与 `ldvh-base/` 载体在 Windows CRLF 换行下的前言与正文解析错误，消除 Windows CI 失败。
- **经验沉淀规范消歧与陈旧回执**：消除 `plugin-specs/experience-accumulation-system-foundation.yaml` 与 `plugin-specs/gate-consult-system-foundation.yaml` 中泛化措辞对 Pitfall 主动创建的歧义，并同步修正 `ldvh_pitfall_arm_delegate` 的陈旧回读提示。

### 移除

- **移除行动前审查与联网调查提请**：删除 `lib/research-consult.js`、`lib/research-consult-tools.js`、`agents/ldvh-pre-action-reviewer.md`、`agents/ldvh-researcher.md` 与 `test/research-consult.test.mjs`，把关请示聚焦保留收口前复核（`post-work`），模型可见 MCP 工具收敛至 27 个。

### 升级提示

- **Antigravity**：执行 `node cli/ldvh.mjs host setup --host antigravity --apply` 同步到 `~/.gemini/config/plugins/ldvh` 后，在插件管理页刷新 MCP 服务。
- **Codex**：执行 `node cli/ldvh.mjs host setup --host codex --plugin --apply` 更新本地插件与 `~/.codex/agents`，开启新会话后审核并信任 Hooks。
- **DSH**：从 npm 更新 `ld-vibe-harness@0.5.0` 或本地执行 `dsh plugin --profile <profile> add <repoRoot>`。

## [0.4.0] - 2026-12-02

融合 Codex 原生本地插件与 DSH Host + Client 双平面，收敛为 Antigravity / Codex / DSH 三宿主共享 `~/.ldvh` 体系，扩展至 28 个模型可见 MCP 工具与 30 个公开操作声明，并修复 Antigravity Human Gate 双重请示及跨宿主看板设置一致性问题。

### 新增

- **Codex 原生本地插件接入**：新增 `.codex-plugin/plugin.json`、`hooks/codex.json`、`hooks/codex.mjs`、`~/.codex/agents/` 独立代理以及 `host setup --host codex --plugin --apply` 安装链路；支持读取本机 Codex `rollout-*.jsonl` 验证回合署名与 `server.elicitInput` 审批。
- **复核回执与 Intent 追溯工具**：新增 `ldvh_review_receipt`（绑定暂存内容身份的结构化复核回执）与 `ldvh_trace_intent`（已完成 Intent 的事实引用、断链与 Git 证据只读追溯），模型可见工具扩展至 28 个、公开操作声明扩展至 30 个。
- **经验交接、调研快照、召回评测与宿主体检**：新增 Pitfall 证据回执交接、调研会话快照 `export`/`restore`、召回评测 CLI `recall evaluate` 及宿主体检 CLI `host doctor`。
- **诊断关联追踪与 DSH 事件落账**：Web 诊断页新增跨渠道事件关联追踪（`web/shared/gateCorrelation.ts`），DSH 适配层包装工具执行并自动落入 `source: "dsh"` 事件账。
- **DSH 签名宿主通道接线（恢复旧 dsh-ldvh 做法）**：`adapters/dsh/index.js` 在 `apply()` 声明宿主为 `dsh`，并把 `ctx.get("sessionPersistence")` 交给工具注册——precheck 与受控写入的签名自查在宿主进程内经 DSH 当次会话记录取权威路由；Git Hook 独立进程仍走 DSH_* shell 通道，二者读同一份记录。
- **签名取值的宿主判断**：`lib/session-signature.js` 增加 `setActiveHost` / `isDshHost` / `isDshShellHost`。宿主进程只认显式声明（防继承 DSH_* 的 MCP 工具面误判），独立进程（Git Hook）认 DSH_* 环境信号；判为 DSH 时禁用 Antigravity 的 header / `LDVH_MODEL_NAME` / `active-git-session.json` 兜底，避免 DSH 提交署成 `antigravity/*`；非 DSH 时不再落到 DSH 会话日志，同时保留 Codex `codexSession` 与 `codexRouteFromShell` 优先判定。
- **`session-signature` 公开操作声明补齐**：规范 09 增 §5.4.1/§5.4.2 输入/结果契约与 §5.8 复核回执契约，规范 10 增 §5.9 DSH 签名宿主接缝，规范 22 增 `trace-intent` 声明；`lib/operation-declarations.bundle.json` 同步重生成（30 ops）。
- **DSH Client 平面迁入**：新增 `lib/client.js`，在 DSH Web 表层内注册设置页（`settings.section` 与其导航图标）、对话内嵌（`conversation.view`）与侧边栏内嵌（`betterSidebar.registerTab`，软依赖降级）；`package.json` 补 `dsh.client` 声明与 `./client` 导出。
- **两个挂载开关**：`Config` 新增 `showInConversationTab`、`showInSidebarTab`，从属于 `webEnabled`，与其余设置同源同存。
- **`/ldvh/state/governance` 路由**：按 `sessionId` 查会话所属管辖项目，未登记时回落 `cwd` 解析，供 Client 平面把 iframe 定位到当前会话的项目。
- **`/ldvh/api/health` 回报 `webPort`**：新增 `status: "ok"` 与权威端口字段；`createWebApiProcess` 补 `currentPort()` 访问口，未预热时如实回 `0` 而非省略。

### 变更

- **设置真相源统一到共享数据根**：DSH 设置页改走 `/ldvh/api/plugin-settings` 写 `~/.ldvh/ldvh/settings.yaml`，不再用宿主 `configForms.mutate` 写 DSH profile——同一份配置不再有两个真相源，DSH 侧改动对 Antigravity / Codex 可见。
- **Report 精简为三种不可变更形态**：明确为 `research`（外部调研 `urls` 溯源）、`summary`（阶段总结内部锚点逐字摘录，禁 `urls`）、`reference`（未验证外部/对话参考，禁 `urls` 且免内部锚点校验），并在引导文本与看板中补齐选型适配。
- **收口提示与看板页面精简**：取消向 Human 输出「点位排除：…」机器拼接行；Web 帮助页移除顶部空工具栏与多余分隔线并同步 Codex 能力矩阵，设置页移除顶部页面标题并将管辖项目卡片重构为上下分层布局防止窄宽挤压。
- **设置面按本仓实现收敛**：移除 `idleCaptureEnabled`、`frictionDiscoveryEnabled` 与整组 `IDLE_LIMITS`——这些在 dsh-ldvh 有开关但本仓无实现，迁入即为空开关。倒计时两项保留并接上实现，见下条。
- **术语随事实模型对齐**：文案中的「火花」改为「意图」、「发现摩擦」随 `Friction` 系统移除一并删除。
- **把关倒计时接上实现（DSH 独有）**：`reviewAskTimeoutEnabled` / `reviewAskTimeoutSeconds` 原本只有设置项与结果消费，缺中间生产者；现补齐 `review-ask.js` 的配置解析、`review-ask-tool.js` 的透传与 `host-seams.js` 的 `askTimed` 调用。该能力依赖宿主 `userQuestions.askTimed`，只有 DSH 提供；其它宿主接缝返回 `null`，请求原样退回普通 `ask`，行为不变。

### 修复

- **消除 Antigravity Human Gate 双重请示**：禁止提前自造 `ask_question` 确认弹窗，在 `hooks/hook-engine.js` 新增 `isCustomHumanGateAsk` 前置拦截并同步 `rules/AGENTS.md`、引导文案与工具提示。
- **Human Gate 失败授权保留与经验跨进程绑定**：Human Gate 写入或机械校验失败时保留授权直至成功落盘后再消费；修复 Antigravity `hasHookChannel` 下跨进程经验授权绑定自动重载兜底。
- **DSH 对话 Tab「Web 当前不可用」**：`/ldvh/api/health` 在返回前 `await ensureReady()` 触发一次预热（幂等，已有进程时立即返回），首次请求即返回真实 `webPort`。
- **三端管辖项目列表与颜色同源**：Web API 补齐 `/api/governed-projects` 与 `/api/governed-projects/with-colors` 两条同源路由，前端 `Settings.tsx` 统一走 `/governed-projects/with-colors` 并兼容两种响应包裹，在 DSH Host、local-daemon 与独立 Web API 三端均能读取同一份 `~/.ldvh/ldvh/governed-projects.yaml` 与项目颜色偏好。

### 移除

- **移除 Claude Code 支持**：从支持宿主清单、文档、插件配置与项目目标中移除 Claude Code，聚焦 Antigravity、Codex 与 DSH 三宿主。

### 打包与规范

- **补 DSH bundle 与安装指引资源**：新增 `locale/zh.json`、`locale/en.json`（`meta.title` / `meta.description` / `meta.detail`）与 `docs/DETAIL.md`，在 `package.json` 导出 `./locale/*.json` 与 `./icon` 并列入 `files`；修正 `adapters/dsh/installer.js` 本地安装命令指向仓库根或 npm 包 `ld-vibe-harness` 以启用 Host + Client 双平面。
- **共享设置默认值补齐两个 Tab 键**：`DEFAULT_PLUGIN_SETTINGS` 增 `showInConversationTab`、`showInSidebarTab`，与 `Config` 默认值对齐，避免首次读取时缺键。
- **规范同步**：`specs/10-DSH 环境接入与插件发布规范.md` 新增 §5.5.1 Client 平面与 §5.9 DSH 签名宿主接缝。

### 升级提示

- **Antigravity**：执行 `node cli/ldvh.mjs host setup --host antigravity --apply` 同步到 `~/.gemini/config/plugins/ldvh` 后，在插件管理页刷新 MCP 服务。
- **Codex**：执行 `node cli/ldvh.mjs host setup --host codex --plugin --apply` 更新本地插件与 `~/.codex/agents`，开启新会话后审核并信任 Hooks。
- **DSH**：从 npm 更新 `ld-vibe-harness@0.4.0` 或本地执行 `dsh plugin --profile <profile> add <repoRoot>` 启用 Host + Client 双平面。

## [0.3.0] - 2026-12-02

收敛五类事实模型与 26 个模型可见 MCP 工具，升级两选项中文 Human Gate 与全产品统一提请题面格式，改版联网调查为主控二选一与亲自调研闭环，并完善单页四渠道诊断、内嵌看板热重载/自愈与设置页独立卡片体验。

### 新增

- **单页四渠道诊断面板**：诊断页取消旧分页标签，扩展采集并聚合 `MCP`、`Hook`、`CLI`、`Git Gate` 四渠道事件账，区分「实际异常/拦截」与「待确认/半程流转」。
- **内嵌看板热重载与并发自愈**：新增 `POST /admin/reload-web` 热重载端点（`host setup --apply` 自动触发，不再误杀守护进程），支持 `/admin/shutdown` 后并发代理自动拉起自愈。
- **实战踩坑经验沉淀**：在 `ldvh-base/pitfalls/` 沉淀 4 条排障经验（Git Hook 迁移路径比对、Windows 尾反斜杠解析、内嵌 daemon 被 shutdown 失联、`webApiProcess.dispose` 不可逆 503）。

### 变更

- **五类事实模型与 26 工具收敛**：统一收敛为 `Goal`、`Intent`、`Norm`、`Report`、`Pitfall` 五类结构化事实与 26 个模型可见 MCP 工具（另含 app-only `ldvh_app_api_proxy`）；随包运行期规范收口为 16 份 `plugin-specs/*.yaml`。
- **Human Gate 与全产品提请题面统一**：升级高风险写入门禁为 Hook 验签两选项中文审批（`确认执行` / `拒绝取消`）并自动补全对象标题；统一全产品 Human Gate、行动前/收口前把关与联网调查提请题面为 `LDVH <类别> - 是否<动作>：<对象>？`。
- **联网调查闭环改版**：遇复杂外部难题时由主控先检索内部事实源，仍缺再以二选一请示「联网调查 / 不调查」（人主动要求时不重复请示），获准后由主控亲自执行完整调研工序（`ldvh-researcher` 作为可选局部辅助）。
- **设置页卡片拆分与窄宽修复**：将「自主召回预算」与「经验积累」拆分为独立控制卡片，修复受管辖项目卡片在窄宽度下的挤压折行异常。
- **文档、帮助手册与截图同步**：全面更新 `README.md`、`README.en.md`、`RELEASING.md`、`docs/ARCHITECTURE.md`、`docs/PRIVACY.md`、多宿主清单描述、看板 5 章节帮助页及 4 张看板截图。

### 修复

- **Hook 门禁与冷启动状态修复**：修复 `ask_question` 识别 `questions: [...]` 与 `A1: 确认执行` 时触发的死循环，同步修复同类 `PostToolUse` 与冷启动状态判定问题。
- **本地看板 `fetch failed` 与 503 根治**：修复陈旧指纹淘汰、`webApiProcess.dispose` 不可逆与守护进程同步关停导致的看板失联。
- **Git Hook 迁移路径误判**：修复插件安装目录迁移或升级且旧目录仍留在磁盘时 `hook-manager` 误判 `managed` 跳过升级的问题。

### 移除

- **移除 `Friction` 业务系统与 `Milestone` 层级**：全产品彻底清除摩擦账本与里程碑层级，待推进事项收敛至 `Intent`，反复卡点有效临时规避沉淀为 `Pitfall`。

### 升级提示

- **旧仓目录兼容与插件刷新**：旧仓库内残留的 `ldvh-base/milestones/` 与 `ldvh-base/frictions/` 目录会自动忽略不报错（建议清理或将未完事项迁入 `Intent`）；同步插件（`host setup --host antigravity --apply`）后请在宿主管理页刷新 MCP 服务。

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
