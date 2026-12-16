import { createHash } from "node:crypto";
import { join } from "node:path";
import { l0EnumerationOf, loadFacts } from "./source-recall.js";

export const NORM_DIRECTORY_SECTION_NAME = "事实规范目录";

export const NORM_DIRECTORY_BUDGET_CHARS = 1500;

export function normDirectoryDigest(text) {
  return createHash("sha256").update(String(text ?? ""), "utf8").digest("hex").slice(0, 32);
}

const DIRECTORY_HEADER = "【项目规范目录】";

function summarizePaths(paths) {
  if (!Array.isArray(paths) || paths.length === 0) return "全仓";
  const head = paths.slice(0, 2).join(", ");
  return paths.length > 2 ? `${head} 等${paths.length}项` : head;
}

function formatLine(entry) {
  const scopeTag = summarizePaths(entry.paths);
  return `· ${entry.title || "(无标题)"} [${scopeTag}]（${entry.path}）`;
}

export function buildNormDirectory(facts, { budgetChars = NORM_DIRECTORY_BUDGET_CHARS } = {}) {
  const limit = Number.isInteger(budgetChars) && budgetChars > 0 ? budgetChars : 0;
  if (limit <= 0) return { text: "", shown: 0, total: 0, truncated: false, unavailable: 0 };

  const { norms } = l0EnumerationOf(facts);
  const total = norms.length;
  if (total === 0) return { text: "", shown: 0, total: 0, truncated: false, unavailable: 0 };

  const lines = [DIRECTORY_HEADER];
  let used = DIRECTORY_HEADER.length;
  let shown = 0;

  for (const entry of norms) {
    const line = formatLine(entry);
    const remaining = total - (shown + 1);
    const footerReserve = remaining > 0 ? `\n… 另有 ${remaining} 条（ldvh_norm_list）`.length : 0;
    if (used + 1 + line.length + footerReserve > limit) break;
    lines.push(line);
    used += 1 + line.length;
    shown += 1;
  }

  if (shown === 0) {
    return { text: "", shown: 0, total, truncated: total > 0, unavailable: 0 };
  }

  const omitted = total - shown;
  if (omitted > 0) {
    lines.push(`… 另有 ${omitted} 条（ldvh_norm_list）`);
  }

  return {
    text: lines.join("\n"),
    shown,
    total,
    truncated: omitted > 0,
    unavailable: 0,
  };
}

export async function buildNormDirectoryForRoot({ root, budgetChars = NORM_DIRECTORY_BUDGET_CHARS } = {}) {
  if (typeof root !== "string" || root === "" || budgetChars <= 0) {
    return { text: "", shown: 0, total: 0, truncated: false, unavailable: 0 };
  }
  let facts = [];
  try {
    facts = await loadFacts(join(root, "ldvh-base"));
  } catch {
    facts = [];
  }
  return buildNormDirectory(facts, { budgetChars });
}
