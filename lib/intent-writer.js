import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { parseObjectIdentifier, resolveShortId } from "./object-identifier.js";
import { requireAuthoritativeSignature } from "./signature-channel.js";
import { buildUpdateFrontmatter } from "./after-integrity.js";
import { scanCarrierDirectory } from "./carrier-scan.js";
import { atxHeadings } from "./markdown-structure.js";

const execFileAsync = promisify(execFile);

export const INTENT_DIRECTORY = "intents";
const INTENT_TYPE_KEY = "intent";

export const INTENT_STATUSES = Object.freeze(["active", "parked", "idea", "done", "dropped"]);
export const NON_TERMINAL_STATUSES = new Set(["active", "parked", "idea"]);
export const TERMINAL_STATUSES = new Set(["done", "dropped"]);
export const PRIORITIES = new Set(["P0", "P1", "P2", "P3"]);
export const MAX_TITLE_LENGTH = 50;

export const VALID_FM_KEYS = new Set([
  "object_uid", "fact_type_key", "title", "created_at", "status",
  "priority", "paths", "change_log",
  // 历史只读兼容字段（Intent 2.0 写入不再要求，保留解析能力）
  "summary", "question", "scope_boundary", "purpose", "refs", "evolution", "disposition", "urls",
]);

export const INTENT_REMOVABLE_FIELDS = new Set([
  "priority", "paths", "summary", "question", "scope_boundary", "purpose", "refs", "urls",
]);

const FRONTMATTER_FIELD_ORDER = [
  "title", "status", "priority", "paths",
  "object_uid", "fact_type_key", "created_at",
  "change_log",
];

function failure(code, message, details = {}) {
  return { ok: false, error: { code, message, details } };
}
function success(value) { return { ok: true, value }; }

export function normalizeIntentStatus(status) {
  if (typeof status !== "string") return null;
  const s = status.trim().toLowerCase();
  if (s === "open") return "active";
  if (s === "implemented") return "done";
  if (s === "discarded") return "dropped";
  return INTENT_STATUSES.includes(s) ? s : null;
}

export function isTerminalIntentStatus(status) {
  const norm = normalizeIntentStatus(status);
  return norm !== null && TERMINAL_STATUSES.has(norm);
}

export function isNonTerminalIntentStatus(status) {
  const norm = normalizeIntentStatus(status);
  return norm !== null && NON_TERMINAL_STATUSES.has(norm);
}

export function intentFileName(uid) {
  return `intent-${uid}.md`;
}

function objectFilePath(factSourceRoot, uid) {
  return join(factSourceRoot, INTENT_DIRECTORY, intentFileName(uid));
}

function fileFingerprint(content) {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function splitFrontmatter(raw) {
  const normalized = String(raw ?? "").replace(/\r\n?/g, "\n");
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) return { ok: false, reason: "missing or malformed YAML frontmatter fence" };
  let fm;
  try {
    fm = parseYaml(match[1]);
  } catch (error) {
    return { ok: false, reason: `YAML parse error: ${error.message}` };
  }
  if (!fm || typeof fm !== "object" || Array.isArray(fm)) {
    return { ok: false, reason: "frontmatter must be a YAML mapping" };
  }
  return { ok: true, frontmatter: fm, body: match[2].trim() };
}

function orderFrontmatterFields(frontmatter) {
  const ordered = {};
  for (const key of FRONTMATTER_FIELD_ORDER) {
    if (key in frontmatter) ordered[key] = frontmatter[key];
  }
  for (const key of Object.keys(frontmatter)) {
    if (!(key in ordered)) ordered[key] = frontmatter[key];
  }
  return ordered;
}

function buildFileContent(frontmatter, body) {
  return `---\n${stringifyYaml(orderFrontmatterFields(frontmatter), { lineWidth: 0 })}---\n\n${body.trim()}\n`;
}

async function atomicWriteFile(filePath, content) {
  const tmp = `${filePath}.${crypto.randomUUID().slice(0, 8)}.tmp`;
  await writeFile(tmp, content, "utf8");
  const written = await readFile(tmp, "utf8");
  if (written !== content) {
    await unlink(tmp).catch(() => {});
    throw new Error("atomic write verification failed: written content does not match");
  }
  await rename(tmp, filePath);
}

function assembleBody(title, bodyMarkdown) {
  const trimmed = String(bodyMarkdown ?? "").replace(/\r\n?/g, "\n").trim();
  const h1 = `# ${title}`;
  if (trimmed === h1 || trimmed.startsWith(`${h1}\n`)) return trimmed;
  return `${h1}\n\n${trimmed}`;
}

export function validateIntentFrontmatter(frontmatter) {
  const issues = [];
  for (const k of Object.keys(frontmatter)) {
    if (!VALID_FM_KEYS.has(k)) {
      issues.push(`frontmatter: unexpected field "${k}"`);
    }
  }
  if (typeof frontmatter.object_uid !== "string" || frontmatter.object_uid.length === 0) {
    issues.push("object_uid: required non-empty string");
  }
  if (frontmatter.fact_type_key !== INTENT_TYPE_KEY) {
    issues.push(`fact_type_key: must be "${INTENT_TYPE_KEY}"`);
  }
  if (typeof frontmatter.title !== "string" || frontmatter.title.trim().length === 0) {
    issues.push("title: required non-empty string");
  } else if (frontmatter.title.trim().length > MAX_TITLE_LENGTH) {
    issues.push(`title: exceeds ${MAX_TITLE_LENGTH} characters (${frontmatter.title.trim().length})`);
  }
  if (typeof frontmatter.created_at !== "string" || frontmatter.created_at.length === 0) {
    issues.push("created_at: required non-empty string");
  }
  const normalizedStatus = normalizeIntentStatus(frontmatter.status);
  if (!normalizedStatus) {
    issues.push(`status: must be one of ${INTENT_STATUSES.join("/")}`);
  }
  if (frontmatter.priority !== undefined && !PRIORITIES.has(frontmatter.priority)) {
    issues.push("priority: when present must be one of P0/P1/P2/P3");
  }
  if (frontmatter.paths !== undefined) {
    if (!Array.isArray(frontmatter.paths) || !frontmatter.paths.every((p) => typeof p === "string" && p.trim().length > 0)) {
      issues.push("paths: when present must be an array of non-empty strings");
    }
  }
  if (Array.isArray(frontmatter.change_log)) {
    for (const [i, entry] of frontmatter.change_log.entries()) {
      if (entry && typeof entry === "object" && (typeof entry.summary !== "string" || entry.summary.trim().length === 0)) {
        issues.push(`change_log[${i}].summary: required non-empty`);
      }
    }
  }
  return { ok: issues.length === 0, issues };
}

export function validateIntentBodyStructure(body, title) {
  const normalized = String(body ?? "").replace(/\r\n?/g, "\n");
  const issues = [];
  const h1Titles = atxHeadings(normalized, 1);
  if (h1Titles.length !== 1) {
    issues.push(`body: expected exactly 1 H1 heading, found ${h1Titles.length}`);
  } else if (h1Titles[0] !== String(title ?? "").trim()) {
    issues.push("body: H1 must mirror the title");
  }
  const withoutH1 = normalized.replace(/^# [^\n]*(?:\n+|$)/, "").trim();
  if (withoutH1.length === 0) {
    issues.push("body: content after H1 heading must be non-empty");
  }
  return { ok: issues.length === 0, issues };
}

export function validateCarrierCoherence() {
  return { ok: true, issues: [], warnings: [] };
}

function cleanPathsField(paths) {
  if (!Array.isArray(paths)) return undefined;
  const clean = [...new Set(paths.filter((p) => typeof p === "string" && p.trim().length > 0).map((p) => p.trim()))];
  return clean.length > 0 ? clean : undefined;
}

export async function createIntentObject(args) {
  const { factSourceRoot, frontmatterDraft, bodyMarkdown, sessionSignature = null } = args;
  const sig = requireAuthoritativeSignature(sessionSignature);
  if (!sig.ok) return failure(sig.code, sig.message);
  if (typeof factSourceRoot !== "string" || factSourceRoot.length === 0) {
    return failure("invalid_request", "factSourceRoot is required");
  }
  if (!frontmatterDraft || typeof frontmatterDraft !== "object") {
    return failure("invalid_request", "frontmatterDraft is required");
  }
  if (typeof bodyMarkdown !== "string" || bodyMarkdown.trim().length === 0) {
    return failure("intent/body_invalid", "bodyMarkdown must be non-empty");
  }

  const uid = crypto.randomUUID();
  const now = new Date().toISOString();
  const { change_summary: changeSummary, ...draftFields } = frontmatterDraft;
  const frontmatter = { ...draftFields };

  if (frontmatter.status === undefined) {
    frontmatter.status = "active";
  } else {
    const normStatus = normalizeIntentStatus(frontmatter.status);
    if (!normStatus) {
      return failure("intent/frontmatter_invalid", `invalid initial status ${JSON.stringify(frontmatter.status)}`, {
        issues: [`status: must be active/parked/idea`],
      });
    }
    if (TERMINAL_STATUSES.has(normStatus)) {
      return failure("intent/status_terminal", `cannot create an Intent directly in terminal status "${normStatus}"`);
    }
    frontmatter.status = normStatus;
  }

  if (frontmatter.paths !== undefined) {
    const cleaned = cleanPathsField(frontmatter.paths);
    if (cleaned) frontmatter.paths = cleaned;
    else delete frontmatter.paths;
  }

  frontmatter.object_uid = uid;
  frontmatter.fact_type_key = INTENT_TYPE_KEY;
  frontmatter.created_at = now;
  frontmatter.change_log = [{
    at: now,
    ...sig.signature,
    summary: typeof changeSummary === "string" && changeSummary.trim().length > 0 ? changeSummary.trim() : "创建意图",
  }];

  const fmCheck = validateIntentFrontmatter(frontmatter);
  if (!fmCheck.ok) {
    return failure("intent/frontmatter_invalid", "frontmatter failed mechanical checks", { issues: fmCheck.issues });
  }

  const body = assembleBody(frontmatter.title.trim(), bodyMarkdown);
  const bodyCheck = validateIntentBodyStructure(body, frontmatter.title);
  if (!bodyCheck.ok) {
    return failure("intent/body_invalid", "body failed structure checks", { issues: bodyCheck.issues });
  }

  await mkdir(join(factSourceRoot, INTENT_DIRECTORY), { recursive: true });
  const filePath = objectFilePath(factSourceRoot, uid);
  const content = buildFileContent(frontmatter, body);
  await atomicWriteFile(filePath, content);
  return success({ object_uid: uid, file: filePath, fingerprint: fileFingerprint(content), status: frontmatter.status });
}

export async function resolveIntentObjectUid(factSourceRoot, input, currentProjectId = null) {
  const parsed = parseObjectIdentifier(input);
  if (!parsed.ok) {
    return { ok: false, error: failure("intent/invalid_uid", `${parsed.error.code}: ${parsed.error.message}`) };
  }
  const { objectUid, shortId, declaredType, projectId } = parsed.value;
  if (projectId !== undefined && currentProjectId !== null && projectId !== currentProjectId) {
    return { ok: false, error: failure("intent/invalid_uid", `foreign_project: targets "${projectId}", current "${currentProjectId}"`) };
  }
  if (objectUid !== undefined) {
    if (declaredType !== undefined && declaredType !== "intent") {
      return { ok: false, error: failure("intent/invalid_uid", `type_prefix_mismatch: expected "intent", got "${declaredType}"`) };
    }
    return { ok: true, objectUid };
  }
  const resolved = await resolveShortId({ factSourceRoot, shortId, declaredType: declaredType ?? "intent" });
  if (!resolved.ok) {
    const extra = resolved.error.candidates === undefined ? "" : `; candidates: ${resolved.error.candidates.join(", ")}`;
    return { ok: false, error: failure("intent/invalid_uid", `${resolved.error.code}: ${resolved.error.message}${extra}`) };
  }
  return { ok: true, objectUid: resolved.value.objectUid };
}

export async function readIntentObject(args) {
  const { factSourceRoot, objectUid: objectUidInput, currentProjectId = null } = args;
  if (typeof factSourceRoot !== "string" || factSourceRoot.length === 0) {
    return failure("invalid_request", "factSourceRoot is required");
  }
  const uidResolution = await resolveIntentObjectUid(factSourceRoot, objectUidInput, currentProjectId);
  if (!uidResolution.ok) return uidResolution.error;
  const objectUid = uidResolution.objectUid;
  const filePath = objectFilePath(factSourceRoot, objectUid);
  let raw;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return failure("intent/not_found", `no Intent carrier at ${filePath}`);
    return failure("intent/read_failed", String(error?.message || error));
  }
  const parsed = splitFrontmatter(raw);
  if (!parsed.ok) return failure("intent/carrier_invalid", `${filePath}: ${parsed.reason}`);
  const frontmatter = { ...parsed.frontmatter };
  const rawStatus = frontmatter.status;
  const normalizedStatus = normalizeIntentStatus(rawStatus);
  if (normalizedStatus) frontmatter.status = normalizedStatus;
  const fmCheck = validateIntentFrontmatter(frontmatter);
  const bodyCheck = validateIntentBodyStructure(parsed.body, frontmatter.title);
  return success({
    object_uid: objectUid,
    file: filePath,
    fingerprint: fileFingerprint(raw),
    frontmatter,
    raw_status: rawStatus,
    body: parsed.body,
    mechanical_issues: [...fmCheck.issues, ...bodyCheck.issues],
    body_valid: bodyCheck.ok,
  });
}

function statusSortOrder(status) {
  switch (normalizeIntentStatus(status)) {
    case "active": return 0;
    case "parked": return 1;
    case "idea": return 2;
    case "done": return 3;
    case "dropped": return 4;
    default: return 5;
  }
}

function prioritySortOrder(priority) {
  switch (priority) {
    case "P0": return 0;
    case "P1": return 1;
    case "P2": return 2;
    case "P3": return 3;
    default: return 9;
  }
}

export async function listIntentObjects(args) {
  const { factSourceRoot, status = "open", includeTerminal, keyword, priorities, limit = 200 } = args;
  if (typeof factSourceRoot !== "string" || factSourceRoot.length === 0) {
    return failure("invalid_request", "factSourceRoot is required");
  }
  const showAll = includeTerminal === true || status === "all";
  const typeDir = join(factSourceRoot, INTENT_DIRECTORY);
  let scanned;
  try {
    scanned = await scanCarrierDirectory(typeDir, "intent");
  } catch (error) {
    return failure("intent/directory_unavailable", `cannot read intents directory: ${error.message}`);
  }
  if (scanned.missing) {
    return success({ items: [], total: 0, complete: true, invalid: [], all_uids: [] });
  }

  const kwLower = typeof keyword === "string" && keyword.trim() ? keyword.trim().toLowerCase() : null;
  const prioSet = Array.isArray(priorities) && priorities.length > 0 ? new Set(priorities) : null;
  const invalid = [...scanned.invalid];
  const allUids = [];
  const items = [];

  for (const carrier of scanned.carriers) {
    allUids.push(carrier.uid);
    const parsed = splitFrontmatter(carrier.content);
    if (!parsed.ok) {
      invalid.push({ file: carrier.file, reason: parsed.reason });
      continue;
    }
    const fm = parsed.frontmatter;
    const rawStatus = fm.status;
    const normStatus = normalizeIntentStatus(rawStatus);
    if (!normStatus) {
      invalid.push({ file: carrier.file, reason: `invalid status ${JSON.stringify(rawStatus)}` });
      continue;
    }
    if (!showAll && TERMINAL_STATUSES.has(normStatus)) continue;
    const title = typeof fm.title === "string" ? fm.title : "";
    const priority = PRIORITIES.has(fm.priority) ? fm.priority : undefined;
    if (prioSet && (!priority || !prioSet.has(priority))) continue;
    if (kwLower) {
      const hay = `${title}\n${fm.question ?? ""}\n${parsed.body}`.toLowerCase();
      if (!hay.includes(kwLower)) continue;
    }
    items.push({
      object_uid: carrier.uid,
      fact_type_key: INTENT_TYPE_KEY,
      file: carrier.file,
      fingerprint: fileFingerprint(carrier.content),
      title,
      status: normStatus,
      raw_status: rawStatus,
      ...(priority ? { priority } : {}),
      ...(Array.isArray(fm.paths) && fm.paths.length > 0 ? { paths: fm.paths } : {}),
      created_at: typeof fm.created_at === "string" ? fm.created_at : "",
    });
  }

  items.sort((a, b) => {
    const sr = statusSortOrder(a.status) - statusSortOrder(b.status);
    if (sr !== 0) return sr;
    const pr = prioritySortOrder(a.priority) - prioritySortOrder(b.priority);
    if (pr !== 0) return pr;
    return a.created_at < b.created_at ? 1 : (a.created_at > b.created_at ? -1 : 0);
  });

  const complete = items.length <= limit;
  const projected = complete ? items : items.slice(0, limit);
  return success({ items: projected, total: items.length, complete, invalid, all_uids: allUids });
}

export async function updateIntentObject(args) {
  const {
    factSourceRoot, objectUid: objectUidInput, expectedFingerprint,
    frontmatterAfter = {}, frontmatterRemovals = null, bodyMarkdownAfter, changeSummary,
    sessionSignature = null, currentProjectId = null,
  } = args;

  const sig = requireAuthoritativeSignature(sessionSignature);
  if (!sig.ok) return failure(sig.code, sig.message);
  if (typeof changeSummary !== "string" || changeSummary.trim().length === 0) {
    return failure("intent/change_summary_required", "changeSummary is required for update");
  }
  const uidResolution = await resolveIntentObjectUid(factSourceRoot, objectUidInput, currentProjectId);
  if (!uidResolution.ok) return uidResolution.error;
  const objectUid = uidResolution.objectUid;

  const current = await readIntentObject({ factSourceRoot, objectUid });
  if (!current.ok) return current;
  if (typeof expectedFingerprint !== "string" || current.value.fingerprint !== expectedFingerprint) {
    return failure("intent/cas_conflict", "expectedFingerprint does not match the current carrier");
  }

  const prevStatus = normalizeIntentStatus(current.value.frontmatter.status);
  const built = buildUpdateFrontmatter({
    currentFrontmatter: current.value.frontmatter,
    frontmatterAfter: frontmatterAfter ?? {},
    frontmatterRemovals,
    removableFields: INTENT_REMOVABLE_FIELDS,
    typeLabel: "intent",
    validFields: VALID_FM_KEYS,
  });
  if (!built.ok) return failure(built.error.code, built.error.message);

  const fm = built.value;
  fm.object_uid = objectUid;
  fm.fact_type_key = INTENT_TYPE_KEY;
  fm.created_at = current.value.frontmatter.created_at;

  const nextStatus = normalizeIntentStatus(fm.status ?? prevStatus);
  if (!nextStatus) {
    return failure("intent/frontmatter_invalid", `status must be one of ${INTENT_STATUSES.join("/")}`);
  }
  if (TERMINAL_STATUSES.has(prevStatus) && prevStatus !== nextStatus) {
    return failure("intent/status_terminal", `cannot transition terminal Intent out of "${prevStatus}"`);
  }
  fm.status = nextStatus;

  if (fm.paths !== undefined) {
    const cleaned = cleanPathsField(fm.paths);
    if (cleaned) fm.paths = cleaned;
    else delete fm.paths;
  }

  const now = new Date().toISOString();
  const prevLog = Array.isArray(current.value.frontmatter.change_log) ? current.value.frontmatter.change_log : [];
  fm.change_log = [...prevLog, { at: now, ...sig.signature, summary: changeSummary.trim() }];

  const fmCheck = validateIntentFrontmatter(fm);
  if (!fmCheck.ok) {
    return failure("intent/frontmatter_invalid", "updated frontmatter failed mechanical checks", { issues: fmCheck.issues });
  }

  const bodyAfter = bodyMarkdownAfter ?? current.value.body.replace(/^# [^\n]*(?:\n+|$)/, "").trim();
  const body = assembleBody(fm.title.trim(), bodyAfter);
  const bodyCheck = validateIntentBodyStructure(body, fm.title);
  if (!bodyCheck.ok) {
    return failure("intent/body_invalid", "updated body failed structure checks", { issues: bodyCheck.issues });
  }

  const filePath = objectFilePath(factSourceRoot, objectUid);
  const content = buildFileContent(fm, body);
  await atomicWriteFile(filePath, content);
  return success({
    object_uid: objectUid,
    file: filePath,
    fingerprint: fileFingerprint(content),
    status: fm.status,
    transition: prevStatus !== nextStatus ? `${prevStatus}->${nextStatus}` : "update",
  });
}

/**
 * 跨本地 Git 分支只读透视：扫描其他分支上存在但当前分支不存在的非终态意图，附带 branch_badge。
 */
export async function listOtherBranchIntents({ projectRoot, currentUids = [] } = {}) {
  if (typeof projectRoot !== "string" || projectRoot.trim() === "") return [];
  const known = new Set((Array.isArray(currentUids) ? currentUids : []).map((u) => String(u).toLowerCase()));
  try {
    const { stdout: headOut } = await execFileAsync(
      "git", ["--no-optional-locks", "-C", projectRoot, "rev-parse", "--abbrev-ref", "HEAD"],
      { timeout: 1500, windowsHide: true },
    );
    const currentBranch = headOut.trim();
    const { stdout: branchesOut } = await execFileAsync(
      "git", ["--no-optional-locks", "-C", projectRoot, "for-each-ref", "--format=%(refname:short)", "refs/heads/"],
      { timeout: 1500, windowsHide: true },
    );
    const otherBranches = branchesOut
      .split(/\r?\n/)
      .map((b) => b.trim())
      .filter((b) => b && b !== currentBranch)
      .slice(0, 15);

    const hits = [];
    for (const branch of otherBranches) {
      let treeOut = "";
      try {
        ({ stdout: treeOut } = await execFileAsync(
          "git", ["--no-optional-locks", "-C", projectRoot, "ls-tree", "-r", "--name-only", branch, "--", "ldvh-base/intents"],
          { timeout: 1500, windowsHide: true },
        ));
      } catch {
        continue;
      }
      const files = treeOut.split(/\r?\n/).map((f) => f.trim()).filter((f) => f.endsWith(".md"));
      for (const relPath of files) {
        const uidMatch = relPath.match(/intent-([0-9a-f-]{36})\.md$/i);
        const uid = uidMatch ? uidMatch[1].toLowerCase() : null;
        if (!uid || known.has(uid)) continue;
        let raw = "";
        try {
          ({ stdout: raw } = await execFileAsync(
            "git", ["--no-optional-locks", "-C", projectRoot, "show", `${branch}:${relPath}`],
            { timeout: 1500, windowsHide: true },
          ));
        } catch {
          continue;
        }
        const parsed = splitFrontmatter(raw);
        if (!parsed.ok) continue;
        const status = normalizeIntentStatus(parsed.frontmatter.status);
        if (!status || TERMINAL_STATUSES.has(status)) continue;
        known.add(uid);
        hits.push({
          object_uid: uid,
          title: typeof parsed.frontmatter.title === "string" ? parsed.frontmatter.title : "",
          status,
          ...(PRIORITIES.has(parsed.frontmatter.priority) ? { priority: parsed.frontmatter.priority } : {}),
          ...(Array.isArray(parsed.frontmatter.paths) && parsed.frontmatter.paths.length > 0 ? { paths: parsed.frontmatter.paths } : {}),
          created_at: typeof parsed.frontmatter.created_at === "string" ? parsed.frontmatter.created_at : "",
          branch_badge: branch,
          file: relPath,
        });
      }
    }
    return hits;
  } catch {
    return [];
  }
}
