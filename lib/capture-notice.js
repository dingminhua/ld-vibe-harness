export const CAPTURE_NOTICE_SUMMARY = "经验积累 · 当场判据";

export const CAPTURE_ENTRY_POINTS = Object.freeze({
  experience: "experience-accumulation-system-foundation 的 when-it-applies、entry-prerequisite、context-supply、delegate-draft",
  failure: "ldvh-root 的 proxy-auxiliary-failure",
});

export function buildCaptureNotice({ experienceEnabled = false } = {}) {
  if (experienceEnabled !== true) return "";
  const lines = [
    "【经验积累 · 当场判据】",
    "每轮结束把「本轮有无可回指材料（原文＋定位）」作为固定自查项过一遍：有材料就**当场直接授权并后台派发**独立零上下文代理，**无需事前请示或询问 Human（严禁发 ask_question 或在正文反问“是否要沉淀/记录这条经验”；Human 保留事后废止权）**，**主控不做查重、不做成立预判、不亲自落笔，派完即撒手**，以减少对主控上下文的干扰；无材料则无需强行记账。自查是每轮都做的本职，不是定时器驱动。",
    "",
    "- 经验：发现可回指材料（已查明验证、可能重现的失败机制、反复卡点临时规避或非显而易见的避坑方案）时，**免事前确认**，主控只调 `ldvh_pitfall_arm_delegate` 授权并后台派发 `ldvh-experience-recorder`；由代理查重并直接 `ldvh_pitfall_write(action=\"create\")` 落盘，收到回执时顺手告知 Human。（仅无子代理宿主退化为直接调用；仅废止既有经验或归类存疑时才请示 Human。）",
    "",
    "- 失败按默认不放行（fail-closed）：停止该次任务、保留已发生副作用并如实登记，不自行重试，也不把部分写入当作完成（" + CAPTURE_ENTRY_POINTS.failure + "）。",
  ];
  return lines.join("\n");
}

export function resolveCaptureSwitches(settings) {
  if (!settings || typeof settings !== "object") {
    return { experienceEnabled: false };
  }
  const masterOn = settings.proxyAssistEnabled !== false && settings.idleAssistEnabled !== false;
  return {
    experienceEnabled: masterOn && settings.experienceAccumulationEnabled !== false,
  };
}
