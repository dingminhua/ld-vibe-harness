
export const GUIDANCE_SECTION_NAME = "ldvh:minimal-guidance";
export const GUIDANCE_SECTION_ORDER = 1550;

export function noticeTextFor(scope) {
  const state = scope?.state;
  const line = judgmentLineFor(state);
  if (state !== "governed") return scope?.detail ? `${line}\n原因：${scope.detail}` : line;
  const project = scope.project ?? {};
  const rows = [
    line,
    "",
    `项目：${project.name ?? project.id ?? "（未命名）"}（${project.path ?? "路径未知"}）`,
    `判定依据：会话工作目录命中登记项目（ldvh/governed-projects.yaml）`,
    `登记指纹：${scope.registrationFingerprint ?? "未知"}`,
    "",
    "管辖效果：",
    "- ldvh_* 工具已注册（管辖判定 / 能力发现 / 提交预检 / 五类事实读写 / 把关与调研）",
    "- 运行期规则载体随包（plugin-specs/*.yaml），每轮行动前按场景自动召回",
    "- 受控提交经 Git Gate 机械校验",
    "- 规则正文以随包 plugin-specs/*.yaml 与项目 ldvh-base/norms/ 为准（specs/ 仅为开发需求文档）"
  ];
  if (project.description) rows.splice(2, 0, `描述：${project.description}`);
  return rows.join("\n");
}

export function noticeSummaryFor(state) {
  if (state === "governed") return "本会话受 LDVH 管辖";
  if (state === "unavailable") return "管辖登记不可读";
  return "本会话不受 LDVH 管辖";
}

export function judgmentLineFor(state) {
  if (state === "governed") return "【LDVH 管辖判定】governed —— 本会话受 LDVH 管辖。";
  if (state === "unavailable") return "【LDVH 管辖判定】unavailable —— 登记不可读，按不受辖处理。";
  return "【LDVH 管辖判定】not_governed —— 本会话不受 LDVH 管辖，LDVH 工具不注册。";
}

export function migrationLineFor(fromState, toState) {
  return `【LDVH 管辖状态变更】${fromState ?? "未知"} → ${toState} —— 本回合起按新状态执行，此前上下文中的 LDVH 信息可能已失效。`;
}

const GOVERNED_GUIDANCE = `本会话工作锚点（specs/00-理念与构成.md）：
1. 身份块——每个 specs/ 载体首部 ldvh_spec/ldvh_attachment 声明身份、依据与关系
2. §1 核心价值——对齐 Vibe（让人与 AI 对项目由来、现状、去向一致）与协调 Coding（明晰权责、记录意图、确立规范、构建报告、积累经验）；价值纪律见 §5
3. §2 方法与构成——根方案六条（§2.1）+ 能力承载（LDVH CLI 确定性服务/宿主原生机制，§2.3）+ 规范源与事实源（元规范与事实规范两级承载，§2.4）+ 检查机制（主控自查/机械校验/代理审核/代理复核，§2.5）+ 业务系统（目标规划/意图记录/把关请示/调研吸收/双源召回/经验积累，§2.6 名录）+ 技术与机械保障（§2.7）+ 插件四种价值交付（§2.8）+ 下位承接（§2.9）
4. §3 Human 权利——根决定清单（§3.2）、Human Gate、受保护内容（§3.3）、可决提请与回应效力（§3.4）
5. §4 AI 责任与义务——主控发起的行动由单一主控 AI 最终负责、代理辅助任务由机械校验保障（00 §4.5）、非全知、委派不转责（代理辅助任务除外，00 §4.3）、反稀释（01 §5 第 13 项）；§4.6 据实声明、§4.7 必停情形与恢复、§4.8 交还与撤回
6. §5 价值纪律——机制准入（§5.1）、价值不因材料存在而成立（§5.2）、冲突与变更（§5.3）
规则定位：行动前召回段给出本轮相关的随包运行时机制载体（plugin-specs/*.yaml）与项目事实规范（ldvh-base/norms/）；需要条目正文时直接按给出的可读路径按需读取（specs/ 只是开发需求文档，不构成运行期规则）。
能力发现：ldvh_discover_capabilities；受控提交前：ldvh_precheck_git_commit；
把关请示：在行动前与收口前两处向 Human 请示是否安排一次独立核对（三选一），主控自查认为问题复杂、内部未调查过且联网调查更有帮助时第三处主动向 Human 请示「联网调查／不调查」（二选一，获准后由主控亲自执行完整调研工序；Human 主动要求调研时先查内部、免请示直接由主控调研），请示答复都留痕、不构成授权凭据、也不使行动在取得答复前暂停（§2.5）；三处各有开关，缺省关闭；前两处关着只保证「不问」，不禁止 AI 按 04 §6.1 自行安排隔离视角，第三处关着则 AI 既不主动提请也不自行发起外部取证（不限制 Human 主动要求）；第三处先查内部事实源，只有实质命中才拦下、命中只是候选不证明适用，「未命中」只表示按机制查过而未命中、不等于内部没有（34 §12）；前两处另有执行档位（征询／静默，缺省征询），静默时该处不逐次征询、按 Human 的预先答复直接安排那次核对并留执行痕迹，它只免征询不免核对、不越过该处的询问开关，且不外推到意图／管辖项目等 Human Gate 的提请；「算不算复杂」与「该不该联网」都由 AI 判断，机械层不判定，故这不构成机械保障；
模型面提请：转调 ldvh_review_ask／ldvh_research_consult 返回的题面调用宿主 ask_question 时须原样传入 question 与 options、不自行改写或截断且不带 detail；自由发起 ask_question 时保持题面简明、判断依据写进对话正文；此为对 AI 的指令、无机械保障；
创建确认不重复：当写入工具需 Human 确认（登记/取消管辖、Intent 22 §16、Norm 23 §15）时，在 Antigravity 等带 Hook 门禁宿主中先在对话正文逐项写清呈报依据，再**直接调用**对应受控写入工具（ldvh_intent_write / ldvh_norm_write / ldvh_register_governed_project / ldvh_unregister_governed_project），由 Hook 下发唯一标准 2 选项 LDVH Human Gate 弹窗，**禁止提前自造 ask_question 确认弹窗**（Codex 等无 Hook 确认宿主才先在对话确认后传 human_confirmed=true）。本行免除同一动作的重复弹窗，不减任何类型的确认义务；合并/拆分等组合处置按 22 §16 归属，逐步骤多出的询问属已知实现限制，须如实披露。此为对 AI 的指令、无机械保障；32 号两处把关请示是 Human Gate 之外的征询、由 ldvh_review_ask 承载，不是写入确认，不构成重复；
失败留痕：待处置队列已删除（Human 2026-11-17，00 §4.7）——代理辅助任务失败由执行体当次回执承载（主控按 00 §4.6 如实转述），另以运行痕迹跨会话可查（诊断页只读呈现）；不再有「接管前先读账」的义务，也不再有结案通道。
经验主动记录：主控在当次行动中发现已查明验证的失败机制或反复卡点有效临时规避时，调 ldvh_pitfall_arm_delegate 授权并把所需上下文材料交给零上下文派生的代理（ldvh-experience-recorder）查重后经受控入口直接创建 Pitfall（只允许 create，禁止改旧或终态）；**不继承主控对话**——材料由主控按该机制挑选，派完即撒手，收到回执顺手转告 Human。
报告记录引导：仅保留三种报告形态（创建后不可变更），按触发内容选用——完成外部技术/资料调研且需跨会话复用时经 ldvh_report_session + ldvh_report_write 写调研报告（research，必填 urls）；一系列工作或阶段完成后梳理成果、证据与遗留时直接写总结报告（summary，禁 urls，须内部摘录与锚点）；获得 Human 对话提供或转述的未核实/不确定外部参考信息需备查时直接写参考报告（reference，禁 urls，confirmed_statements 必空、禁 sufficient，不做来源锚点校验）；细则与骨架见 plugin-specs/report-fact-type.yaml。
管辖状态：ldvh_resolve_governance_scope。完整规则以规范源原文为准，本引导不复制规则正文。`;

const UNAVAILABLE_GUIDANCE = `LDVH 管辖登记当前不可读取。本项目暂按不受管辖处理（与 not_governed 一致），但状态确为「不可用」而非「不受辖」，不得据此认定本项目不受辖。
- 行动：与不受辖一致——不启用 LDVH 受控操作，不声明本项目受辖；
- 原因与处理：检查 PLUGIN_DATA 下的 ldvh/governed-projects.yaml 是否可读且格式正确（可能原因见 specs/07 §5.3：配置根不可用、登记载体不可读、权限未核验、访问被拒或 Schema 无效），或在 LDVH 设置页的管辖项目页查看具体原因。
完整规则以规范源原文为准，本引导不复制规则正文。`;

const NOT_GOVERNED_GUIDANCE = `本会话无 LDVH 工作要求；如被问及 LDVH，据实回答本会话不受管辖。`;

export function guidanceTextFor(state) {
  const line = judgmentLineFor(state);
  if (state === "governed") return `${line}\n${GOVERNED_GUIDANCE}`;
  if (state === "unavailable") return `${line}\n${UNAVAILABLE_GUIDANCE}`;
  return `${line}\n${NOT_GOVERNED_GUIDANCE}`;
}
