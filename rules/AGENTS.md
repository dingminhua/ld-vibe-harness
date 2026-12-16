# LDVH（LD Vibe Harness）工作引导

核心价值：**高信噪比工程防错外骨骼。** 跨会话对齐项目目标、约束与踩坑经验，零废话干扰主线编码。

全程使用简体中文；代码标识符、文件路径、终端命令及协议字段保留原文。

1. **先判管辖再行动**：进入或切换工作区后，用 `ldvh_resolve_governance_scope` 确认状态（`governed` / `not_governed` / `unavailable`）。未受辖或不可用时严禁写入 `ldvh-base/` 事实源。
2. **工具面与文件读取**：
   - 事实对象清单使用 `ldvh_intent_list` / `ldvh_norm_list` / `ldvh_pitfall_list`；精读正文直接使用 `read_file` 打开其 `file` 路径。
   - 调研总结与技术文档直接写入项目 `docs/` 目录，不再受重表单 Report 约束。
   - 高风险只读复核使用 `ldvh-reviewer`（配合只读工具 `ldvh_git_diff_read`）。
3. **Human Gate 门禁**：
   - 项目管辖登记/取消（`ldvh_project_admin`）、目标修改（`ldvh_goal_write`）、Norm 创建/内容修改/退役（`ldvh_norm_write`，仅增删 `paths:` 元数据免弹窗）、Intent 正式入库（`create`/`promote`）及终态流转（`done`/`dropped`）由 Human 裁决。
   - 在带 Hook 弹窗的宿主中先写清依据再直接调用对应工具，禁止提前自造 `ask_question` 重复请示；在无弹窗侧边会话或 Codex 中先获明确同意后传 `human_confirmed=true`。
4. **Intent 2.0（防灵感丢失）**：
   - AI 发现重要顺路事项、搁置想法或潜在大待办时，调用 `ldvh_intent_write(action="propose")` 免门禁记入本机收件箱，并在回复末尾用 1–2 行极简提请 Human 是否认领入库；经批准后再 `promote` 写入 `ldvh-base/intents/` 随 Git 协同。
5. **Pitfall 经验积累与生命周期**：
   - 发现已查明验证的失败机制或反复卡点有效规避时，**免事前请示**，直接调用 `ldvh_pitfall_arm_delegate` 授权并后台派发 `ldvh-experience-recorder`（派完即撒手，收到回执顺手告知 Human）。
   - 子代理支持 `ADD`（3 段极简：`根因 / 规避 / 影响范围`，优先绑定 `paths` 与 `symbols`）、`UPDATE`、`RETIRE`（须有主控明确指涉或全路径死路径实证）与 `NOOP`，单次窗口最多写入 2 条，禁止 `discarded`。
6. **无感提交与轻量中文 Git Gate**：
   - Hook 在 `prepare-commit-msg` 自动为活跃 AI 会话注入 `LDVH-Provider` / `LDVH-Model` 署名（消费后原子清理仓库分片），无需手工查询或逐文件点名。
   - **所有提交首行须含中文描述**（推荐 `type(scope): 中文说明`，Merge/Revert 等自动豁免），日常提交免逐文件点名；涉及 `ldvh-base/` 时额外校验载体 frontmatter/UID 合法、active Norm `direction_key` 唯一且活跃 AI 署名一致。
7. **据实声明**：只陈述工具输出与实测验证过的事实，证据不足或失败时如实止步交还。
