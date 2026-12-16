const HIGH_RISK_KEYWORDS = [
  "auth", "security", "permission", "acl", "token", "secret", "password", "credential",
  "payment", "billing", "wallet", "ledger", "balance", "refund", "settle",
  "migration", "schema", "deploy", "release", "prod",
  "hook-engine", "mcp-server", "git-gate", "human-gate", "experience-arming",
];

const IGNORE_PREFIXES = ["test/", "docs/", "ldvh-base/"];

function normalizePath(p) {
  return String(p ?? "").replace(/\\/g, "/").replace(/^\.\//, "");
}

function isNonTestCodeFile(relPath) {
  const norm = normalizePath(relPath);
  if (!norm) return false;
  return !IGNORE_PREFIXES.some((prefix) => norm.startsWith(prefix));
}

/**
 * 评估一次提交或变更集合是否属于高风险改动；仅用于静态提醒主控静默派发 ldvh-reviewer，不阻断提交。
 */
export function assessCommitRisk({ stagedPaths = [], diffLines = 0 } = {}) {
  const cleanPaths = (Array.isArray(stagedPaths) ? stagedPaths : [])
    .map(normalizePath)
    .filter(Boolean);
  const codePaths = cleanPaths.filter(isNonTestCodeFile);
  const reasons = [];

  const sensitiveHits = [];
  for (const rel of codePaths) {
    const lower = rel.toLowerCase();
    if (HIGH_RISK_KEYWORDS.some((kw) => lower.includes(kw))) {
      sensitiveHits.push(rel);
    }
  }
  if (sensitiveHits.length > 0) {
    reasons.push(`命中高风险路径：${sensitiveHits.slice(0, 3).join("、")}${sensitiveHits.length > 3 ? ` 等${sensitiveHits.length}项` : ""}`);
  }

  if (codePaths.length >= 8) {
    reasons.push(`改动范围较大（${codePaths.length} 个源码/配置路径）`);
  }

  const lines = Number(diffLines);
  if (Number.isFinite(lines) && lines >= 300) {
    reasons.push(`净变更行数较多（${Math.trunc(lines)} 行）`);
  }

  const highRisk = reasons.length > 0;
  const reminder = highRisk
    ? `【静默复核建议】本次变更属高风险范围（${reasons.join("；")}），建议提交前后台静默派发 ldvh-reviewer 只读过一遍 diff（有 Critical/Important 实证缺陷再修，无则跳过）。`
    : "";

  return {
    highRisk,
    reasons,
    codeFileCount: codePaths.length,
    sensitiveFiles: sensitiveHits,
    reminder,
  };
}
