---
name: ldvh-onboarding
description: 把一个 Git 仓库接入 LDVH 管辖：检查候选仓库、登记并安装 Git Gate、初始化 Goal（按需登记首批 Intent）。用户要“接入 LDVH”“让这个项目受 LDVH 管辖”“初始化项目目标”时使用。
---

# LDVH 项目接入

目标：让仓库进入 `governed` 状态，具备事实源（`ldvh-base/`）与 Git Gate 守卫，并留下可核对的项目目标。

## 步骤

1. **判断现状**：调用 `ldvh_resolve_governance_scope`。
   - `governed`：已接入，直接跳到第 4 步检查目标是否存在。
   - `unavailable`：登记载体不可读，先如实报告原因，不要当作未接入去覆盖。
   - `not_governed`：继续。
2. **检查候选仓库**：确认目录是 Git 根目录（不是子目录、不是 bare 仓库）。可运行 `ldvh governed-project inspect --project <绝对路径>`，或在 LDVH 设置页（`/ldvh/settings`）点「检查候选仓库」。
3. **登记并安装 Git Gate**：这是 Human Gate 事项，必须由 Human 明确确认。
   - 主对话中在正文呈报目标仓库路径与项目 ID 后，直接调用 `ldvh_register_governed_project` 触发唯一标准确认弹窗，勿提前自造 `ask_question`；若当前处于侧边聊天等无弹窗或弹窗失败的会话，先在正文完整呈报并等 Human 在对话中明确文字回复同意后，携带 `human_confirmed=true` 重试；或让 Human 在设置页点「登记并安装 Git Hook」；或使用 `ldvh governed-project install --project <路径> --id <项目ID> --human-confirmed`（仅在 Codex 等无 Hook 确认宿主且 Human 已明确同意时）。
   - 在 Codex 中，MCP 登记只更新管辖名册。完成项目接入时使用设置页或上面的 CLI 安装 Git Hook。
   - 完成后再次调用 `ldvh_resolve_governance_scope`，应为 `governed`。
4. **建立项目目标**：调用 `ldvh_goal_read`。
   - 没有 Goal：与 Human 对话，把长期意图整理成一句话目标，再用 `ldvh_goal_write`（`action=create`）写入。目标的每次修订都需要 Human 确认。
   - 有 Goal：展示给 Human 核对，不擅自改动。
5. **按需登记首批 Intent**：若有待跨行动推进的事项或待决方向线，先用 `ldvh_intent_precheck_create` 预检，在正文呈报查重结论、核心问题与停止边界后，直接调用 `ldvh_intent_write` 触发唯一标准 Human Gate 确认弹窗登记为 `Intent`（勿提前自造 `ask_question` 确认弹窗；若处于侧边聊天等无弹窗会话，正文呈报并待 Human 明确文字回复同意后带 `human_confirmed=true` 重试）。
6. **交付**：说明接入结果、Git Gate 状态与下一步，并提示可用 `ldvh_open_dashboard` 打开看板。

## 纪律

- 登记、取消管辖、Intent/Norm 的创建与终态由 Human 决定，不得替 Human 点头。
- 不手改 `ldvh-base/` 下的文件，一律走 `ldvh_*` 工具。
- 只陈述工具返回与实测验证过的结果。
