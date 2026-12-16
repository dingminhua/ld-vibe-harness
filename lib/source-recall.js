import { createHash } from "node:crypto";
import { access, readdir, readFile, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { recordPitfallHits } from "./pitfall-stats.js";

export const REGISTERED_FACT_TYPES = Object.freeze(["goal", "intent", "norm", "pitfall"]);
export const DEFAULT_STATUSES_BY_TYPE = Object.freeze({
  goal: ["active"],
  intent: ["active", "parked", "idea", "open"],
  norm: ["active"],
  pitfall: ["active"],
});
export const FACT_TYPE_PRIORITY = Object.freeze({ norm: 0, pitfall: 1, goal: 2, intent: 3 });

const SUBDIR_TO_TYPE = Object.freeze({ norms: "norm", pitfalls: "pitfall", intents: "intent" });
const GENERIC_BASENAMES = new Set([
  "index.js", "index.ts", "index.jsx", "index.tsx", "index.mjs", "index.cjs",
  "main.js", "main.ts", "main.py", "main.go", "main.rs", "app.js", "app.ts", "app.py",
  "utils.js", "utils.ts", "helpers.js", "helpers.ts", "types.ts", "config.js", "config.json",
  "package.json", "tsconfig.json", "readme.md", "changelog.md", "__init__.py", "mod.rs",
]);
const factsCache = new Map();

export function factTypePriority(type) { return FACT_TYPE_PRIORITY[type] ?? 99; }
export function statusRank(status) {
  return status === "active" || status === "open" || status === "parked" || status === "idea" ? 0 : 1;
}
export function compareFactHits(a, b) {
  const ta = factTypePriority(a.type);
  const tb = factTypePriority(b.type);
  if (ta !== tb) return ta - tb;
  const sa = statusRank(a.status);
  const sb = statusRank(b.status);
  if (sa !== sb) return sa - sb;
  return String(a.path ?? "").localeCompare(String(b.path ?? ""));
}

export function parseObjectFrontmatter(text) {
  const normalized = String(text ?? "").replace(/\r\n?/g, "\n");
  const match = normalized.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  if (!match) return { data: {}, body: normalized, yamlError: null };
  try {
    const data = parseYaml(match[1]);
    return { data: data && typeof data === "object" ? data : {}, body: normalized.slice(match[0].length), yamlError: null };
  } catch (error) {
    return { data: {}, body: normalized.slice(match[0].length), yamlError: error.message };
  }
}

function sha256Short(text) { return createHash("sha256").update(String(text ?? ""), "utf8").digest("hex").slice(0, 8); }
function normalizePosixPath(p) { return String(p ?? "").replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\.\//, ""); }
function toProjectRelPath(rawPath, root) {
  const raw = String(rawPath ?? "").trim();
  if (!raw) return "";
  const normRaw = normalizePosixPath(raw);
  if (root) {
    const normRoot = normalizePosixPath(resolve(root)).replace(/\/$/, "");
    if (normRaw.toLowerCase().startsWith(`${normRoot.toLowerCase()}/`)) return normRaw.slice(normRoot.length + 1);
  }
  return normRaw.replace(/^\//, "");
}

function expandBraces(pattern) {
  const results = [];
  const queue = [pattern];
  while (queue.length > 0 && results.length < 64) {
    const cur = queue.shift();
    let depth = 0;
    let open = -1;
    let close = -1;
    const commas = [];
    for (let i = 0; i < cur.length; i += 1) {
      const ch = cur[i];
      if (ch === "\\") { i += 1; continue; }
      if (ch === "{") {
        if (depth === 0) open = i;
        depth += 1;
      } else if (ch === ",") {
        if (depth === 1) commas.push(i);
      } else if (ch === "}") {
        depth -= 1;
        if (depth === 0 && open !== -1) { close = i; break; }
      }
    }
    if (open !== -1 && close !== -1 && commas.length > 0) {
      const prefix = cur.slice(0, open);
      const suffix = cur.slice(close + 1);
      const splits = [open, ...commas, close];
      for (let k = 0; k < splits.length - 1; k += 1) {
        const part = cur.slice(splits[k] + 1, splits[k + 1]);
        queue.push(`${prefix}${part}${suffix}`);
      }
    } else {
      results.push(cur);
    }
  }
  return results.length > 0 ? results : [pattern];
}

function singleGlobBody(clean) {
  let regexStr = "";
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (ch === "*") {
      if (clean[i + 1] === "*") {
        if (clean[i + 2] === "/") { regexStr += "(?:.+/)?"; i += 2; } else { regexStr += ".*"; i += 1; }
      } else { regexStr += "[^/]*"; }
    } else if (ch === "?") {
      regexStr += "[^/]";
    } else {
      regexStr += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return regexStr;
}

function globToRegex(pattern) {
  const clean = normalizePosixPath(pattern).replace(/^\//, "");
  const branches = expandBraces(clean).map(singleGlobBody);
  return new RegExp(`^(?:${branches.join("|")})$`, "i");
}

function matchesDeclaredPath(relPath, pattern) {
  const normRel = normalizePosixPath(relPath).replace(/^\//, "");
  const normPat = normalizePosixPath(pattern).replace(/^\//, "");
  if (!normRel || !normPat) return false;
  if (/[*?{]/.test(normPat)) {
    const re = globToRegex(normPat);
    return re.test(normRel) || (!normPat.includes("/") && re.test(basename(normRel)));
  }
  const dirPat = normPat.replace(/\/$/, "");
  if (normRel.toLowerCase() === dirPat.toLowerCase() || normRel.toLowerCase().startsWith(`${dirPat.toLowerCase()}/`)) return true;
  if (normPat.includes("/")) return normRel.toLowerCase().endsWith(`/${dirPat.toLowerCase()}`);
  const baseLower = basename(normRel).toLowerCase();
  return !GENERIC_BASENAMES.has(baseLower) && baseLower === normPat.toLowerCase();
}

function extractBodyHighEntropyPaths(text) {
  const results = [];
  const matches = String(text ?? "").matchAll(/(?<![:/A-Za-z0-9_])((?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+(?:\.[A-Za-z0-9]{1,12})?)/g);
  for (const m of matches) {
    const cand = normalizePosixPath(m[1]).replace(/\.+$/, "");
    if (cand.startsWith("http") || cand.startsWith("ldvh-base/")) continue;
    if (GENERIC_BASENAMES.has(basename(cand).toLowerCase()) && !cand.includes("/")) continue;
    if (!results.includes(cand)) results.push(cand);
  }
  return results;
}

function extractNormField(body, label) {
  const m = String(body ?? "").match(new RegExp(`\\*\\*${label}\\*\\*[：:]\\s*(.+)`));
  return m ? m[1].trim() : "";
}

export async function loadFacts(baseDir, { cache = true } = {}) {
  if (typeof baseDir !== "string" || baseDir.trim() === "") return [];
  const absBase = resolve(baseDir);
  try { await access(absBase); } catch { factsCache.delete(absBase); return []; }

  const loaded = [];
  const nextCache = new Map();
  const prevCache = cache ? (factsCache.get(absBase) ?? new Map()) : new Map();
  for (const [subdir, factType] of Object.entries(SUBDIR_TO_TYPE)) {
    const dirPath = join(absBase, subdir);
    let entries;
    try { entries = await readdir(dirPath, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
      const fullPath = join(dirPath, entry.name);
      let st;
      try { st = await stat(fullPath); } catch { continue; }
      const sig = `${st.mtimeMs}:${st.size}`;
      const cached = cache ? prevCache.get(fullPath) : null;
      if (cached && cached.sig === sig) { loaded.push(cached.fact); nextCache.set(fullPath, cached); continue; }
      let raw;
      try { raw = await readFile(fullPath, "utf8"); } catch { continue; }
      const { data, body, yamlError } = parseObjectFrontmatter(raw);
      const type = typeof data.fact_type_key === "string" && REGISTERED_FACT_TYPES.includes(data.fact_type_key) ? data.fact_type_key : factType;
      const fact = {
        objectUid: typeof data.object_uid === "string" ? data.object_uid : entry.name.replace(/\.md$/, ""),
        type,
        title: typeof data.title === "string" ? data.title : "",
        status: typeof data.status === "string" ? data.status : "",
        scope: typeof data.scope === "string" ? data.scope : "",
        paths: Array.isArray(data.paths) ? data.paths.filter((p) => typeof p === "string" && p.trim()) : [],
        symbols: Array.isArray(data.symbols) ? data.symbols.filter((s) => typeof s === "string" && s.trim()) : [],
        directionKey: typeof data.direction_key === "string" ? data.direction_key : "",
        priority: typeof data.priority === "string" ? data.priority : "",
        whenToRead: extractNormField(body, "何时查阅"),
        governs: extractNormField(body, "管什么"),
        body,
        path: `ldvh-base/${subdir}/${entry.name}`,
        contentFingerprint: sha256Short(raw),
        updatedAt: typeof data.updated_at === "string" ? data.updated_at : (typeof data.created_at === "string" ? data.created_at : ""),
        yamlError,
      };
      loaded.push(fact);
      nextCache.set(fullPath, { sig, fact });
    }
  }
  if (cache) factsCache.set(absBase, nextCache);
  loaded.sort(compareFactHits);
  return loaded;
}

export function l0EnumerationOf(facts) {
  const norms = [];
  let activePitfallCount = 0;
  let activeIntentCount = 0;
  for (const fact of Array.isArray(facts) ? facts : []) {
    if (fact.yamlError) continue;
    if (fact.type === "norm" && fact.status === "active") {
      norms.push({
        objectUid: fact.objectUid, title: fact.title, directionKey: fact.directionKey,
        paths: fact.paths ?? [], whenToRead: fact.whenToRead, governs: fact.governs, path: fact.path,
      });
    } else if (fact.type === "pitfall" && fact.status === "active") {
      activePitfallCount += 1;
    } else if (fact.type === "intent" && ["active", "parked", "idea", "open"].includes(fact.status)) {
      activeIntentCount += 1;
    }
  }
  return { norms, activePitfallCount, activeIntentCount };
}

function matchSymbolInSnippets(symbol, snippets) {
  if (!symbol || snippets.length === 0) return false;
  const escaped = symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?<![A-Za-z0-9_$])${escaped}(?![A-Za-z0-9_$])`);
  return snippets.some((snippet) => re.test(snippet));
}

function matchFactForPathsAndSnippets(fact, relPaths, snippets) {
  if (fact.paths.length > 0) {
    for (const rel of relPaths) {
      if (fact.paths.some((pat) => matchesDeclaredPath(rel, pat))) return `paths 命中：${rel}`;
    }
  }
  if (fact.type === "pitfall" && fact.symbols.length > 0 && snippets.length > 0) {
    const hitSym = fact.symbols.find((sym) => matchSymbolInSnippets(sym, snippets));
    if (hitSym) return `symbols 命中：${hitSym}`;
  }
  if (fact.paths.length === 0) {
    const scopePaths = extractBodyHighEntropyPaths(fact.scope);
    for (const rel of relPaths) {
      if (scopePaths.some((pat) => matchesDeclaredPath(rel, pat))) return `scope 路径命中：${rel}`;
    }
    const bodyPaths = extractBodyHighEntropyPaths(fact.body);
    for (const rel of relPaths) {
      if (bodyPaths.some((pat) => matchesDeclaredPath(rel, pat))) return `正文路径命中：${rel}`;
    }
  }
  return null;
}

export async function recallByFilePaths({
  root, paths, filePaths, contentSnippets = [], excludeUids = [], includeIntents = true, statsCtx = null,
} = {}) {
  const rawList = Array.isArray(paths) ? paths : (Array.isArray(filePaths) ? filePaths : []);
  const relPaths = [...new Set(rawList.map((p) => toProjectRelPath(p, root)).filter((p) => p && !p.startsWith("ldvh-base/")))];
  const snippets = (Array.isArray(contentSnippets) ? contentSnippets : []).filter((s) => typeof s === "string" && s.trim().length > 0);
  if (!root || (relPaths.length === 0 && snippets.length === 0)) {
    return { ok: true, text: "", matchedUids: [], pitfallUids: [], normUids: [], intentUids: [], totalHits: 0, shown: 0 };
  }

  const facts = await loadFacts(join(resolve(root), "ldvh-base"));
  const excluded = new Set(excludeUids);
  const pitfallHits = [];
  const normHits = [];
  const intentHits = [];
  for (const fact of facts) {
    if (fact.yamlError || excluded.has(fact.objectUid)) continue;
    const isPitfall = fact.type === "pitfall" && fact.status === "active";
    const isNorm = fact.type === "norm" && fact.status === "active";
    const isIntent = includeIntents && fact.type === "intent" && ["active", "parked", "idea", "open"].includes(fact.status) && fact.paths.length > 0;
    if (!isPitfall && !isNorm && !isIntent) continue;

    let reason = null;
    if (isIntent) {
      const hitRel = relPaths.find((rel) => fact.paths.some((pat) => matchesDeclaredPath(rel, pat)));
      if (hitRel) reason = `顺路软线索：${hitRel}`;
    } else {
      reason = matchFactForPathsAndSnippets(fact, relPaths, snippets);
    }
    if (!reason) continue;
    if (isPitfall) pitfallHits.push({ fact, reason });
    else if (isNorm) normHits.push({ fact, reason });
    else intentHits.push({ fact, reason });
  }

  const allHits = [...pitfallHits, ...normHits, ...intentHits].slice(0, 8);
  if (allHits.length === 0) {
    return { ok: true, text: "", matchedUids: [], pitfallUids: [], normUids: [], intentUids: [], totalHits: 0, shown: 0 };
  }

  const labelPaths = relPaths.slice(0, 3).join("、") || "代码片段";
  const lines = [`【LDVH 路径提醒 · ${labelPaths}】`];
  for (const { fact, reason } of allHits) {
    const tag = fact.type === "intent" ? `intent/${fact.status === "open" ? "active" : fact.status}` : `${fact.type}/${fact.status}`;
    lines.push(`- [${tag}] ${fact.title} — ${reason}（${fact.path}）`);
  }

  const pitfallUids = allHits.filter((h) => h.fact.type === "pitfall").map((h) => h.fact.objectUid);
  const normUids = allHits.filter((h) => h.fact.type === "norm").map((h) => h.fact.objectUid);
  const intentUids = allHits.filter((h) => h.fact.type === "intent").map((h) => h.fact.objectUid);
  if (pitfallUids.length > 0 && statsCtx?.dataPath && statsCtx?.projectId) {
    await recordPitfallHits({ dataPath: statsCtx.dataPath, projectId: statsCtx.projectId, uids: pitfallUids }).catch(() => {});
  }
  return {
    ok: true, text: lines.join("\n"),
    matchedUids: [...pitfallUids, ...normUids, ...intentUids],
    pitfallUids, normUids, intentUids,
    totalHits: pitfallHits.length + normHits.length + intentHits.length,
    shown: allHits.length,
  };
}
