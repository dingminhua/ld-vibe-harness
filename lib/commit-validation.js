import { createHash } from "node:crypto";
import { CODEX_ROUTE_EVENT, CODEX_ROUTE_SELECTION_RULE } from "./codex-session.js";

export function cleanGitEnvironment(extra = {}) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  for (const key of Object.keys(env)) {
    if (["GIT_COMMON_DIR", "GIT_CONFIG_COUNT", "GIT_DIR", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_WORK_TREE"].includes(key) || key.startsWith("GIT_CONFIG_KEY_") || key.startsWith("GIT_CONFIG_VALUE_")) delete env[key];
  }
  const quotepath = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.quotepath", GIT_CONFIG_VALUE_0: "false" };
  return { ...env, ...quotepath, ...extra };
}

export const SIGNATURES = ["LDVH-Provider", "LDVH-Model"];
export const CJK_CHARACTER_PATTERN = /[\u4e00-\u9fff]/;
export const AUTO_COMMIT_HEADER_PATTERN = /^(?:Merge\b|Revert\b|fixup!|squash!|amend!)/i;
export const ROUTE_SOURCE_RULE = "the authoritative route is the LAST routing event (model/selection or request/context) in the session log";
export const SOURCE_FINGERPRINT = createHash("sha256").update("dsh-ldvh-git-gate-v2", "utf8").digest("hex");

export const GATE_RULES = Object.freeze({
  "validation/commit_message_empty": Object.freeze({ severity: "blocking", description: "提交说明首行不能为空" }),
  "validation/header_not_chinese": Object.freeze({ severity: "blocking", description: "提交说明首行须包含中文描述，便于日常排障与历史追溯" }),
  "validation/signature_provider_mismatch": Object.freeze({ severity: "blocking", description: "trailer LDVH-Provider does not match the authoritative session record" }),
  "validation/signature_model_mismatch": Object.freeze({ severity: "blocking", description: "trailer LDVH-Model does not match the authoritative session record" }),
  "git/index_empty": Object.freeze({ severity: "blocking", description: "candidate Index is empty" }),
  "facts/norm_direction_collision": Object.freeze({ severity: "blocking", description: "two or more ACTIVE Norm objects in ldvh-base/norms/ share one direction_key" }),
  "facts/norm_carrier_unparseable": Object.freeze({ severity: "blocking", description: "a staged ldvh-base/norms/norm-*.md carrier cannot be parsed for the direction_key uniqueness assertion" }),
  "validation/lint_failed": Object.freeze({ severity: "blocking", description: "the pre-commit Hook's lint step refused: either eslint reported findings, or eslint could not run" }),
  "facts/carrier_uid_filename_mismatch": Object.freeze({ severity: "blocking", description: "a staged ldvh-base carrier's filename encodes one identity while its own `object_uid:` declaration states another" }),
  "facts/carrier_uid_duplicate": Object.freeze({ severity: "blocking", description: "two or more staged ldvh-base carriers declare the same `object_uid`" }),
  "facts/carrier_uid_unverifiable": Object.freeze({ severity: "blocking", description: "a staged ldvh-base carrier could not be read or its frontmatter could not be parsed" }),
});

export function newFinding(rule, message, line = null) {
  const entry = GATE_RULES[rule];
  if (entry === undefined) throw new Error(`unregistered gate rule: ${rule}`);
  return { rule, severity: entry.severity, message, line };
}

export function snapshotIdentity(diff, message) {
  const normalized = message.replace(/\r\n/g, "\n").replace(/\n+$/, "");
  return createHash("sha256").update(diff, "utf8").update("\0").update(normalized, "utf8").digest("hex");
}

function routeProvenance(route) {
  const value = route?.value ?? {};
  const parts = [];
  if (typeof value.eventType === "string" && value.eventType.length > 0) parts.push(`event type ${value.eventType}`);
  if (Number.isInteger(value.seq)) parts.push(`seq ${value.seq}`);
  return parts.length > 0 ? ` (taken from ${parts.join(", ")})` : "";
}

/**
 * 在存在活跃 AI 会话时，核对提交说明中的 LDVH-Provider / LDVH-Model 与当前会话一致。
 */
export function checkSignatureAgainstRoute(message, route) {
  if (!route?.ok) return { ok: true, hardFail: false, issues: [] };
  const lines = String(message ?? "").replace(/\r\n/g, "\n").split("\n");
  const providerLine = lines.find((line) => line.startsWith("LDVH-Provider:"));
  const modelLine = lines.find((line) => line.startsWith("LDVH-Model:"));
  const issues = [];
  const provenance = routeProvenance(route);
  const rule = route.value.eventType === CODEX_ROUTE_EVENT ? CODEX_ROUTE_SELECTION_RULE : ROUTE_SOURCE_RULE;
  const actualProvider = providerLine === undefined ? null : providerLine.slice("LDVH-Provider:".length).trim();
  const actualModel = modelLine === undefined ? null : modelLine.slice("LDVH-Model:".length).trim();
  if (actualProvider !== route.value.provider) {
    issues.push(newFinding(
      "validation/signature_provider_mismatch",
      `trailer LDVH-Provider (${actualProvider ?? "missing"}) does not match the authoritative session record (${route.value.provider})${provenance}; rule: ${rule}`,
    ));
  }
  if (actualModel !== route.value.model) {
    issues.push(newFinding(
      "validation/signature_model_mismatch",
      `trailer LDVH-Model (${actualModel ?? "missing"}) does not match the authoritative session record (${route.value.model})${provenance}; rule: ${rule}`,
    ));
  }
  return { ok: issues.length === 0, hardFail: issues.length > 0, issues };
}

export function isGovernedCommitPath(path) {
  return typeof path === "string" && path.startsWith("ldvh-base/");
}

export function touchesGovernedContent(paths) {
  return Array.isArray(paths) && paths.some((path) => isGovernedCommitPath(path));
}

function unquoteGitPathToken(token) {
  if (!token.startsWith('"') || !token.endsWith('"')) return token;
  const inner = token.slice(1, -1);
  const bytes = [];
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch !== "\\") {
      bytes.push(...Buffer.from(ch, "utf8"));
      continue;
    }
    const next = inner[i + 1];
    if (next === undefined) break;
    const oct = inner.slice(i + 1, i + 4);
    if (/^[0-7]{3}$/.test(oct)) {
      bytes.push(Number.parseInt(oct, 8));
      i += 3;
      continue;
    }
    const esc = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", a: "\x07", v: "\v", '"': '"', "\\": "\\" }[next];
    bytes.push(...Buffer.from(esc ?? next, "utf8"));
    i += 1;
  }
  return Buffer.from(bytes).toString("utf8");
}

function stripDiffPrefix(token, prefix) {
  const unquoted = unquoteGitPathToken(token);
  return unquoted.startsWith(prefix) ? unquoted.slice(prefix.length) : unquoted;
}

/**
 * 从 git diff 头部解析变更路径，支持带引号与八进制转义 UTF-8 中文路径。
 */
export function extractDiffPaths(diff) {
  const paths = new Set();
  for (const rawLine of String(diff ?? "").replace(/\r\n?/g, "\n").split("\n")) {
    if (!rawLine.startsWith("diff --git ")) continue;
    const rest = rawLine.slice("diff --git ".length);
    const match = rest.match(/^("(?:[^"\\]|\\.)*"|\S+)\s+("(?:[^"\\]|\\.)*"|\S+)$/);
    if (match !== null) {
      paths.add(stripDiffPrefix(match[1], "a/"));
      paths.add(stripDiffPrefix(match[2], "b/"));
      continue;
    }
    if (rest.startsWith("a/")) {
      const splitIdx = findSymmetricSpaceDiffBoundary(rest);
      if (splitIdx !== -1) {
        paths.add(rest.slice(2, splitIdx));
        paths.add(rest.slice(splitIdx + 3));
        continue;
      }
      const unquoted = rest.match(/^a\/(.+?) b\/(.+)$/);
      if (unquoted !== null) {
        paths.add(unquoted[1]);
        paths.add(unquoted[2]);
      }
    }
  }
  return [...paths];
}

function findSymmetricSpaceDiffBoundary(rest) {
  for (let i = rest.indexOf(" b/", 2); i !== -1; i = rest.indexOf(" b/", i + 1)) {
    if (rest.slice(2, i) === rest.slice(i + 3)) return i;
  }
  return -1;
}

export const NORM_FACT_DIRECTORY = "ldvh-base/norms";

export function checkNormDirectionUniqueness(carriers) {
  const issues = [];
  const active = [];
  for (const carrier of carriers) {
    const parsed = parseNormCarrierFrontmatter(carrier.content);
    if (!parsed.ok) {
      issues.push(newFinding("facts/norm_carrier_unparseable", `${carrier.path}: ${parsed.reason} — cannot prove this carrier conflict-free`, null));
      continue;
    }
    const { status, direction_key: directionKey } = parsed.frontmatter;
    if (status === "active" && typeof directionKey === "string" && directionKey.length > 0) {
      active.push({ path: carrier.path, direction_key: directionKey });
    }
  }

  const byDirection = new Map();
  for (const entry of active) {
    const list = byDirection.get(entry.direction_key) ?? [];
    list.push(entry);
    byDirection.set(entry.direction_key, list);
  }
  for (const [directionKey, group] of byDirection) {
    if (group.length > 1) {
      issues.push(newFinding(
        "facts/norm_direction_collision",
        `${group.length} active Norm objects share direction_key "${directionKey}" — ${group.map((g) => g.path).join(", ")}; retire all but one before committing`,
        null,
      ));
    }
  }
  return { ok: issues.length === 0, issues };
}

function parseNormCarrierFrontmatter(content) {
  const match = String(content ?? "").match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return { ok: false, reason: "missing YAML frontmatter fence" };
  const frontmatter = {};
  for (const line of match[1].replace(/\r\n/g, "\n").split("\n")) {
    const field = line.match(/^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/);
    if (field === null) continue;
    let value = field[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    frontmatter[field[1]] = value;
  }
  return { ok: true, frontmatter };
}

export function isNormCarrierPath(path) {
  return path.startsWith(`${NORM_FACT_DIRECTORY}/`) && /\/norm-[^/]+\.md$/.test(path);
}

const CARRIER_ID_SEGMENT =
  "(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\\d{4,}|[0-7][0-9A-HJKMNP-TV-Z]{25})";

const FACT_TYPE_PREFIXES = Object.freeze({
  "ldvh-base/norms": "norm",
  "ldvh-base/pitfalls": "pitfall",
  "ldvh-base/reports": "report",
  "ldvh-base/intents": "intent",
});

export function factCarrierType(path) {
  for (const [directory, prefix] of Object.entries(FACT_TYPE_PREFIXES)) {
    if (!path.startsWith(`${directory}/`)) continue;
    const base = path.slice(directory.length + 1);
    if (!base.endsWith(".md")) return null;
    return { directory, prefix, base };
  }
  return null;
}

function declaredObjectUidLine(content) {
  const normalized = String(content ?? "").replace(/\r\n?/g, "\n");
  const fm = /^---\n([\s\S]*?)\n---(?:\n|$)/m.exec(normalized);
  const block = fm ? fm[1] : null;
  if (block === null) return { ok: false, reason: "no YAML frontmatter block" };
  const line = /^object_uid:[ \t]*["']?([^"'\s]+)["']?[ \t]*$/m.exec(block);
  if (line === null) return { ok: false, reason: "no top-level object_uid declaration" };
  return { ok: true, uid: line[1] };
}

export function checkFactCarrierIdentity(carriers) {
  const issues = [];
  const claims = new Map();
  const pattern = new RegExp(`^(${Object.values(FACT_TYPE_PREFIXES).join("|")})-(${CARRIER_ID_SEGMENT})\\.md$`, "i");

  for (const carrier of carriers) {
    const type = factCarrierType(carrier.path);
    if (type === null) continue;
    if (typeof carrier.content !== "string" || carrier.content.length === 0) {
      issues.push(newFinding("facts/carrier_uid_unverifiable", `${carrier.path}: staged bytes are unreadable`, null));
      continue;
    }
    const declared = declaredObjectUidLine(carrier.content);
    if (!declared.ok) {
      issues.push(newFinding("facts/carrier_uid_unverifiable", `${carrier.path}: ${declared.reason}`, null));
      continue;
    }
    const nameMatch = pattern.exec(type.base);
    if (nameMatch === null) {
      const key = declared.uid.toLowerCase();
      const group = claims.get(key) ?? [];
      group.push(carrier.path);
      claims.set(key, group);
      continue;
    }
    const nameUid = nameMatch[2];
    if (declared.uid.toLowerCase() !== nameUid.toLowerCase()) {
      issues.push(newFinding(
        "facts/carrier_uid_filename_mismatch",
        `${carrier.path}: filename encodes ${JSON.stringify(nameUid)} but frontmatter declares object_uid ${JSON.stringify(declared.uid)}`,
        null,
      ));
    }
    const key = declared.uid.toLowerCase();
    const group = claims.get(key) ?? [];
    group.push(carrier.path);
    claims.set(key, group);
  }

  for (const [uid, paths] of claims) {
    if (paths.length < 2) continue;
    issues.push(newFinding(
      "facts/carrier_uid_duplicate",
      `${paths.length} staged carriers declare duplicate object_uid ${JSON.stringify(uid)} — ${paths.join(", ")}`,
      null,
    ));
  }

  return { ok: issues.length === 0, issues, carriers: claims.size };
}

/**
 * 校验提交说明首行（跳过空行与 # 注释行）必须包含中文描述；
 * 放行 Git 自动生成的 Merge/Revert/fixup/squash/amend 提交。
 */
export function checkCommitMessageChinese(message) {
  const lines = String(message ?? "").replace(/\r\n?/g, "\n").split("\n");
  const subject = lines.map((line) => line.trim()).find((line) => line.length > 0 && !line.startsWith("#"));
  if (!subject) {
    return {
      ok: false,
      issues: [newFinding("validation/commit_message_empty", "提交说明不能为空，请填写清晰的中文提交描述", 1)],
    };
  }
  if (AUTO_COMMIT_HEADER_PATTERN.test(subject)) {
    return { ok: true, issues: [] };
  }
  if (!CJK_CHARACTER_PATTERN.test(subject)) {
    return {
      ok: false,
      issues: [newFinding(
        "validation/header_not_chinese",
        "提交说明首行须包含中文描述（推荐如 feat(模块): 中文说明），便于排障与历史回看；无需逐文件点名",
        1,
      )],
    };
  }
  return { ok: true, issues: [] };
}
