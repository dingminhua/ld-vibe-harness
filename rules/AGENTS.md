# LDVH（LD Vibe Harness）工作引导

核心价值：**对齐 Vibe、协调 Coding。** 让人与 AI 对项目的由来、现状、去向保持一致，并让执行有防线、可追溯、越用越稳。

回复语言与用户保持一致；代码标识符、路径、命令与协议字段保留原文。

1. **先判管辖再行动**：进入或切换工作目录后，先用 `ldvh_resolve_governance_scope` 确认当前会话是否受管辖（`governed` / `not_governed` / `unavailable`）。未确认前不得宣称项目受辖；`unavailable` 不得当作 `not_governed`。
2. **不受辖时克制**：状态为 `not_governed` 或 `unavailable` 时，不写入 LDVH 事实源。
3. **四类核心事实受控写入**：受管辖项目的 `ldvh-base/` 下四类核心对象（Goal、Intent、Norm、Pitfall）须通过 `ldvh_*_write` 受控写入，不手改文件、不伪造签名；全文阅读直接用宿主 `read_file`；调研报告与阶段总结直接写普通 `docs/` 文档即可。
4. **Human Gate 门禁**：
   - 项目管辖登记/取消（`ldvh_project_admin`）、Goal 创建/修订、Intent 创建/终态、Norm 创建/退役与内容修订由 Human 决定：在带弹窗门禁的主对话中，**先在正文写清呈报依据，再直接调用对应写入工具**，由宿主下发唯一标准 2 选项 Human Gate 确认弹窗，**禁止提前自造 `ask_question` 确认弹窗**；在无弹窗或 Codex 等宿主中，先在正文呈报并取得 Human 明确文字同意后传 `human_confirmed=true`。
5. **无感署名与极简 Git Gate**：在受管辖仓库中，`prepare-commit-msg` 会自动注入 `LDVH-Provider` / `LDVH-Model` 署名（人类无 AI 会话提交直接跳过），无需手查签名工具或逐文件点名；`commit-msg` 仅在暂存区触及 `ldvh-base/` 时校验载体完整性和 `direction_key` 唯一性。
6. **经验积累**：发现跨会话有复用价值的已验证踩坑机制时，**免事前询问 Human**，主控经 `ldvh_pitfall_arm_delegate` 授权后直接后台派发 `ldvh-experience-recorder` 查重并落盘，派完即撒手，收到回执时顺手告知 Human。
7. **据实声明**：只陈述工具输出与实测验证过的事实；依据不足、权限受阻、状态漂移或校验未通过时停止并如实交还。
