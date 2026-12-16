---
name: ldvh-controlled-commit
description: 在受 LDVH 管辖的仓库中执行受控提交。Hook 自动注入 AI 署名且日常代码提交免去逐文件点名；涉及 ldvh-base/ 时守好载体完整性。
---

# LDVH 受控提交指南

## 默认无感提交流程

1. 正常使用 `git add ...` 暂存要提交的改动。
2. 直接使用清晰的中文标题与要点执行 `git commit -m "..."`（或多行 `-F` 文件）：
   - **所有提交首行须包含中文描述**（推荐 `feat(模块): 中文说明` 或 `fix: 中文说明`，Git 自动生成的 Merge/Revert 等豁免），日常提交**免去逐文件点名**（K1 已废除）。
   - 当存在活跃 AI 会话（Antigravity 等受支持宿主）时，Git `prepare-commit-msg` Hook 会自动通过 `git interpret-trailers` 注入权威 `LDVH-Provider` / `LDVH-Model` 署名，并在提交校验通过后原子销毁对应仓库临时分片。
   - 若正在对接其他尚未完成自检对齐的宿主机分片（如旧版共享运行时），可通过手工补全或运行 `ldvh host setup --host antigravity --apply` 刷新共享 Git Gate 运行时。

## 涉及高风险更改时的静默复核

当改动涉及鉴权、资金、数据库迁移、权限、核心钩子/门禁或大量源码时，建议先在后台派发只读代理 `ldvh-reviewer`（配合 `ldvh_git_diff_read`）做一轮静默对抗复核：
- 有明确 `Critical / Important` 实证缺陷则修复后再提交；
- 若反馈 `LGTM`，零打扰直接推进提交。

## 涉及 `ldvh-base/` 的红线（`commit-msg` 门禁）

日常提交由 `commit-msg` 校验首行须包含中文描述；**额外**当本次提交暂存了 `ldvh-base/` 下的文件时，`commit-msg` 还会执行以下强校验：
1. YAML frontmatter 与 `object_uid`（且与文件名一致）必须可解析且无重名；
2. 活跃 Norm 的 `direction_key` 全仓唯一；
3. 活跃 AI 会话发起的修改必须带有权威 `LDVH-Provider` / `LDVH-Model` 署名（人类手工终端提交自动放行）。
4. Intent 仅声明 `paths:` 软线索时，无论对应文件是否存在或是否已改，永不阻断提交。
