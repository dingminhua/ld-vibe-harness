import { join } from "node:path";

import { readGoalObject } from "./goal-writer.js";

export const GOAL_ANCHOR_BUDGET_CHARS = 520;

const ANCHOR_HEADER = "【项目目标 · 高优先锚点】";
const ANCHOR_FOOTER = "（全量查询：ldvh_goal_read；仅作方向锚点，不替代行动核对。）";

function clipText(text, maxChars) {
  if (typeof text !== "string") return "";
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxChars - 1))}…`;
}

function firstGoalStatementLine(bodyMarkdown) {
  if (typeof bodyMarkdown !== "string" || bodyMarkdown.trim() === "") return "";
  for (const rawLine of bodyMarkdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    return clipText(line, 100);
  }
  return "";
}

/**
 * 构建极简「项目目标」高优先常驻锚点（仅直读并注入 goal.md 目标陈述）。
 */
export async function buildGoalAnchorForRoot({ root, budgetChars = GOAL_ANCHOR_BUDGET_CHARS } = {}) {
  const limit = Number.isInteger(budgetChars) && budgetChars > 0 ? budgetChars : 0;
  if (typeof root !== "string" || root.trim() === "" || limit <= 0) {
    return { ok: true, text: "", goalPresent: false, truncated: false };
  }

  const factSourceRoot = join(root, "ldvh-base");
  let goalLine = "";
  let goalPresent = false;

  try {
    const goalRes = await readGoalObject({ factSourceRoot });
    if (goalRes?.ok && goalRes.value) {
      const fm = goalRes.value.frontmatter ?? {};
      const title = clipText(fm.title || "项目目标", 64);
      const summary = firstGoalStatementLine(goalRes.value.body_markdown ?? goalRes.value.body ?? "");
      goalLine = summary ? `- [Goal] ${title} — ${summary}（ldvh-base/goal.md）` : `- [Goal] ${title}（ldvh-base/goal.md）`;
      goalPresent = true;
    }
  } catch {
    // 读取 Goal 失败不阻断锚点构建
  }

  if (!goalPresent || !goalLine) {
    return { ok: true, text: "", goalPresent: false, truncated: false };
  }

  const overhead = ANCHOR_HEADER.length + 1 + ANCHOR_FOOTER.length;
  let keptLine = goalLine;
  let truncated = false;
  if (overhead + goalLine.length + 1 > limit) {
    const room = Math.max(24, limit - overhead - 1);
    keptLine = clipText(goalLine, room);
    truncated = true;
  }

  return {
    ok: true,
    text: [ANCHOR_HEADER, keptLine, ANCHOR_FOOTER].join("\n"),
    goalPresent: true,
    truncated,
  };
}
