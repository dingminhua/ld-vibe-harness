---
name: ldvh-controlled-commit
description: 在受 LDVH 管辖的仓库中执行受控提交：先机械预检候选提交信息与暂存区，再按中文关键变更与会话签名格式提交。用户要提交代码、写提交说明、或提交被 Git Gate 拦截时使用。
---

# LDVH 受控提交

受管辖仓库的 `git commit` 会被 Git Gate（`commit-msg` / `pre-commit`）校验。先预检再提交，可避免反复被拦。

## 提交信息格式

```text
<type>(<scope>): <中文描述>

关键变更:
- <与本次改动路径/事项一一对应的要点>
- <第二条>

LDVH-Provider: <当前会话的 provider>
LDVH-Model: <当前会话的模型名>
```

- `type` 取常规提交类型（feat、fix、docs、refactor、test、chore 等）。
- 标题描述必须含中文；技术标识符可保留原文。
- `关键变更:` 恰好一节，至少一条，且每条要能对应到暂存区里真实变更的路径或事项（既不虚报也不遗漏）。
- `LDVH-Provider` / `LDVH-Model` 必须与当前会话的真实路由一致，不得编造。

## 步骤

1. `git status` / `git diff --cached` 确认暂存区正是要提交的内容。
2. 起草提交信息，调用 `ldvh_precheck_git_commit`（参数 `message`）。
3. 看 `mechanical_outcome`：
   - `passed`：可以提交，并记下返回的 `snapshot_identity`。
   - `failed`：按 `issues` 逐条修正后重新预检，不要绕过。
   - `unverifiable`：通常是会话签名无法追溯，如实报告，不要手填一个“看起来对”的签名。
4. 用预检通过的原文执行 `git commit`。
5. 提交时 Git Gate 的 stderr 会打印 `snapshot_identity`，与预检结果一致即说明预检与实际提交对应同一份内容。

## 纪律

- 不用 `--no-verify` 绕过 Git Gate。
- 提交只包含本次任务相关文件；触及 `ldvh-base/` 载体的提交会触发更严格的校验。
- 预检通过不等于 Human 授权，也不等于工作已完成；是否推送由 Human 决定。
