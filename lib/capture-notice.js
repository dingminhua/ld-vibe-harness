export const CAPTURE_NOTICE_SUMMARY = "经验与摩擦 · 当场判据";

export const CAPTURE_ENTRY_POINTS = Object.freeze({
  experience: "experience-accumulation-system-foundation 的 when-it-applies、entry-prerequisite、context-supply、delegate-draft",
  friction: "friction-settlement-system-foundation 的 discovery-trigger、discovery-context、discovery-closed-set",
  failure: "ldvh-root 的 proxy-auxiliary-failure",
});

export function buildCaptureNotice({ experienceEnabled = false, frictionEnabled = false } = {}) {
  if (experienceEnabled !== true && frictionEnabled !== true) return "";
  const lines = [
    "【经验与摩擦 · 当场判据】",
    "每轮结束把「本轮有无可回指材料（原文＋定位）」作为固定自查项过一遍：有材料就当场处理，不预判它会不会成立、不因「判不准」而跳过；无材料则无需强行记账。自查是每轮都做的本职，不是定时器驱动。",
  ];
  if (experienceEnabled === true) {
    lines.push(
      "",
      "- 经验：每轮自查发现可回指材料（已查明验证、可能重现的失败机制，或非显而易见的避坑方案）时，先调 `ldvh_pitfall_arm_delegate` 授权，再后台派发 `ldvh-experience-recorder` 先查重后创建 Pitfall（只建不改不删）；派完即撒手，收到回执时顺手告知 Human。",
    );
  }
  if (frictionEnabled === true) {
    lines.push(
      "",
      "- 摩擦：每轮自查发现可回指材料（规则冲突、工具卡点、环境阻碍或重复返工的原话＋定位）时，直接调用 `ldvh_friction_record_observation` 记录一条观察（或派发隔离子代理执行该调用，不得要求其直接调 `ldvh_friction_write`）。同一次调用内部会自动查重，并在同类观察累计达 3 次时自动晋升为待修 Friction（返回 `promotion` 字段）。",
    );
  }
  lines.push(
    "",
    "- 失败按默认不放行（fail-closed）：停止该次任务、保留已发生副作用并如实登记，不自行重试，也不把部分写入当作完成（" + CAPTURE_ENTRY_POINTS.failure + "）。",
  );
  return lines.join("\n");
}

export function resolveCaptureSwitches(settings) {
  if (!settings || typeof settings !== "object") {
    return { experienceEnabled: false, frictionEnabled: false };
  }
  const masterOn = settings.proxyAssistEnabled !== false && settings.idleAssistEnabled !== false;
  return {
    experienceEnabled: masterOn && settings.experienceAccumulationEnabled !== false,
    frictionEnabled: masterOn && settings.frictionDiscoveryEnabled !== false,
  };
}
