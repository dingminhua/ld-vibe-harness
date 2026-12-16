
export const GUIDANCE_SECTION_NAME = "ldvh:minimal-guidance";
export const GUIDANCE_SECTION_ORDER = 1550;

export function noticeTextFor(scope) {
  const state = scope?.state;
  const line = judgmentLineFor(state);
  if (state !== "governed") return scope?.detail ? `${line}\n原因：${scope.detail}` : line;
  const project = scope.project ?? {};
  const rows = [
    line,
    `项目：${project.name ?? project.id ?? "（未命名）"}（${project.path ?? "路径未知"}）`,
  ];
  if (project.description) rows.push(`描述：${project.description}`);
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

const GOVERNED_GUIDANCE = `遵守 ldvh-base/norms/ 与路径命中的 pitfalls/。
- 管辖/Goal/Norm 写入：正文呈报依据后直调写入工具，禁自造弹窗；无弹窗先获文字同意再传 human_confirmed=true。
- 坑点沉淀：查明可复现机制免请示，直调 ldvh_pitfall_arm_delegate 派发 ldvh-experience-recorder。
- 意图提请：遇搁置项、域外隐患或灵感，文末简明提请；未验证不宣称。`;

const UNAVAILABLE_GUIDANCE = `LDVH 管辖登记当前不可读取，暂按不受辖处理，但不得认定本项目不受辖：不启用 LDVH 受控写入，也不宣称受辖；请检查 PLUGIN_DATA 下的 ldvh/governed-projects.yaml 或在设置页查看详情。`;

const NOT_GOVERNED_GUIDANCE = `本会话无 LDVH 工作要求；如被问及 LDVH，据实回答本会话不受管辖。`;

export function guidanceTextFor(state) {
  const line = judgmentLineFor(state);
  if (state === "governed") return `${line}\n${GOVERNED_GUIDANCE}`;
  if (state === "unavailable") return `${line}\n${UNAVAILABLE_GUIDANCE}`;
  return `${line}\n${NOT_GOVERNED_GUIDANCE}`;
}
