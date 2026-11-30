import { join } from "node:path";

import { readGoalObject } from "./goal-writer.js";
import { listMilestoneObjects } from "./milestone-writer.js";

export const GOAL_ANCHOR_BUDGET_CHARS = 520;

const ANCHOR_HEADER = "【项目目标与活跃里程碑 · 高优先锚点】";
const ANCHOR_FOOTER = "（全量查询：ldvh_goal_read / ldvh_milestone_list；仅作方向锚点，不替代行动核对。）";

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
 * 构建极简「项目目标与活跃里程碑」高优先常驻锚点（直读 goal.md 与 active milestones）。
 */
export async function buildGoalAnchorForRoot({ root, budgetChars = GOAL_ANCHOR_BUDGET_CHARS } = {}) {
  const limit = Number.isInteger(budgetChars) && budgetChars > 0 ? budgetChars : 0;
  if (typeof root !== "string" || root.trim() === "" || limit <= 0) {
    return { ok: true, text: "", goalPresent: false, milestoneCount: 0, truncated: false };
  }

  const factSourceRoot = join(root, "ldvh-base");
  const lines = [];
  let goalPresent = false;
  let milestoneCount = 0;

  try {
    const goalRes = await readGoalObject({ factSourceRoot });
    if (goalRes?.ok && goalRes.value) {
      const fm = goalRes.value.frontmatter ?? {};
      const title = clipText(fm.title || "项目目标", 64);
      const summary = firstGoalStatementLine(goalRes.value.body_markdown ?? "");
      lines.push(summary ? `- [Goal] ${title} — ${summary}（ldvh-base/goal.md）` : `- [Goal] ${title}（ldvh-base/goal.md）`);
      goalPresent = true;
    }
  } catch {
    // 读取 Goal 失败不阻断锚点构建
  }

  try {
    const msRes = await listMilestoneObjects({ factSourceRoot, status: "active", limit: 5 });
    const items = Array.isArray(msRes?.value?.items) ? msRes.value.items : [];
    milestoneCount = items.length;
    for (const item of items.slice(0, 3)) {
      const title = clipText(item?.title || item?.object_uid || "Milestone", 56);
      const criterion = clipText(item?.criterion || "", 56);
      const relPath = item?.path || (item?.object_uid ? `ldvh-base/milestones/${item.object_uid}.md` : "");
      const loc = relPath ? `（${relPath}）` : "";
      lines.push(criterion ? `- [Milestone/active] ${title} — 达成条件：${criterion}${loc}` : `- [Milestone/active] ${title}${loc}`);
    }
  } catch {
    // 读取 Milestone 失败不阻断锚点构建
  }

  if (lines.length === 0) {
    return { ok: true, text: "", goalPresent: false, milestoneCount: 0, truncated: false };
  }

  const kept = [];
  let used = ANCHOR_HEADER.length + 1 + ANCHOR_FOOTER.length;
  let truncated = false;
  for (const line of lines) {
    const cost = line.length + 1;
    if (used + cost > limit) {
      if (kept.length === 0) {
        const room = Math.max(24, limit - used - 1);
        kept.push(clipText(line, room));
        truncated = true;
      } else {
        truncated = true;
      }
      break;
    }
    kept.push(line);
    used += cost;
  }

  return {
    ok: true,
    text: [ANCHOR_HEADER, ...kept, ANCHOR_FOOTER].join("\n"),
    goalPresent,
    milestoneCount,
    truncated,
  };
}
