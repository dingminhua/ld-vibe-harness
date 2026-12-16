---
name: ldvh-onboarding
description: 将 Git 仓库接入 LDVH 管辖、初始化目标锚点或执行历史事实源平滑迁移（ldvh migrate）。
---

# LDVH 项目接入与迁移

## 1. 新仓库接入

1. 先在正文呈报仓库路径、拟定项目 `id` 与接入目的。
2. 调用 `ldvh_project_admin(action="register", id, path)` 完成管辖登记与 Git Hook（`prepare-commit-msg` / `pre-commit` / `commit-msg`）安装；Antigravity / DSH 触发标准 2 选项确认弹窗，Codex 在对话确认后传 `human_confirmed=true`。
3. 登记完成后调用 `ldvh_goal_write(action="create", ...)` 建立一句话高价值项目 Goal（同样过 Human Gate），后续通过 `ldvh_norm_write` 沉淀长期项目红线（可绑定 `paths:`）。

## 2. 从旧版 LDVH 仓平滑迁移

对已包含旧版 `intents`（`open`/`implemented`/`discarded`）、7 段 `pitfalls` 或残留 `ldvh-base/reports/` 的老仓库，在仓库目录下运行：
- 干跑预览迁移计划：`ldvh migrate --project <repo>`
- 执行幂等迁移并更新 Hook：`ldvh migrate --project <repo> --apply`
- 将旧 `ldvh-base/reports/` 归档至 `docs/archived-reports/`：`ldvh migrate --project <repo> --apply --archive-reports`
