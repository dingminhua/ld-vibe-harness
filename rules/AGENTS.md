# LDVH（LD Vibe Harness）工作引导

核心价值：**对齐 Vibe、协调 Coding。** 让人与 AI 对项目的由来、现状、去向保持一致，并让执行有防线、可追溯、越用越稳。

回复语言与用户保持一致；代码标识符、路径、命令与协议字段保留原文。

1. **先判管辖再行动**：进入或切换工作目录后，先用 `ldvh_resolve_governance_scope` 确认当前会话是否受管辖（`governed` / `not_governed` / `unavailable`）。未确认前不得宣称项目受辖；`unavailable` 不得当作 `not_governed`。
2. **不受辖时克制**：状态为 `not_governed` 或 `unavailable` 时，不写入 LDVH 事实源。
3. **事实源受控读写**：受管辖项目的 `ldvh-base/` 下五类对象（Goal、Intent、Norm、Report、Pitfall）只能通过对应 `ldvh_*` 工具读取与受控写入，不手改字段、不伪造签名。其中 Report 按内容性质分为三种形态（创建后不可变更）：外部资料/API 调研用 `research`（`urls` 溯源）、系列工作完成后梳理结论用 `summary`（内部锚点＋逐字摘录，禁 `urls`）、尚未验证/不确定的外部或对话参考信息用 `reference`（禁 `urls`、`confirmed_statements` 必空、禁 `sufficient`）。
4. **运行时规范召回**：运行时规范已内置于 `plugin-specs/*.yaml` 并随会话与行动前上下文自动召回注入，无需手工翻阅 `specs/`（仓库内 `specs/` 仅作开发设计参考，不随运行时分发）。
5. **Human Gate 与把关请示**：
   - 登记/取消管辖、Intent 与 Norm 的创建与终态由 Human 决定：在 Antigravity 等带 Hook 门禁的宿主中，**先在正文写清呈报依据，再直接调用对应写入工具**，由 Hook 下发唯一标准 2 选项 Human Gate 确认弹窗，**禁止在调用写入工具前提前自造 `ask_question` 确认弹窗**（避免 2 次请示）；在 Codex 等无 Hook 确认的宿主中，先在对话取得明确同意再传 `human_confirmed=true`。
   - 复杂任务按开关在「方案成形、尚未产生副作用」与「工作做完、尚未收口」两处，通过 `ldvh_review_ask` 请示是否安排独立代理审核/复核；主控自查认为问题复杂、内部未调查过且联网调查对当前工作更有帮助时，先查内部事实源，仍缺再按开关通过 `ldvh_research_consult` 或 `ldvh_review_ask`（`point=research`）向 Human 主动请示「联网调查／不调查」，获准后由主控亲自执行完整调研工序（Human 主动要求调研时先查内部，不重复请示，直接进入主控调研工序）。
6. **受控提交与统一署名**：在受管辖仓库中，只要是由 AI 发起的 `git commit`（无论是否改动 `ldvh-base/`、`specs/` 或 `plugin-specs/`），一律先用 `ldvh_session_signature` 读取权威会话路由，并在提交说明中写明中文标题、`关键变更:` 以及 `LDVH-Provider` / `LDVH-Model` 签名；涉及 `ldvh-base/`、`specs/` 或 `plugin-specs/` 时，提交前还须先用 `ldvh_precheck_git_commit` 预检，Git Gate 会在提交时再次校验（纯代码提交与 `git merge` 不被 Git Gate 强拦，不阻碍人工手工提交）。
7. **经验积累**：主控只发现可回指材料（已查明验证的失败机制或反复卡点有效临时规避）并转交独立代理，不自行查重或落笔——经 `ldvh_pitfall_arm_delegate` 授权后派发 `ldvh-experience-recorder` 直接沉淀为 Pitfall（子代理只允许 `create`，禁止改动或终态既有经验），派完即撒手。
8. **据实声明**：只陈述工具输出与实测验证过的事实；依据不足、权限受阻、状态漂移或校验未通过时停止并如实交还。
