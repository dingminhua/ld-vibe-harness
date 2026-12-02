import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { scanCarrierDirectory } from "./carrier-scan.js";
import { cleanGitEnvironment } from "./commit-validation.js";
import { defineTool } from "./define-tool.js";
import { validateGoalBodyStructure, validateGoalFrontmatter } from "./goal-writer.js";
import { resolveGovernanceScope } from "./governance-scope.js";
import { resolveGitRoot } from "./governed-projects.js";
import { resolveIntentObjectUid, validateIntentBodyStructure } from "./intent-writer.js";
import { normalizeNewlines, sectionContent } from "./markdown-structure.js";
import { FACT_TYPE_DIRECTORIES, parseObjectIdentifier } from "./object-identifier.js";
import { toParameterSpec } from "./parameter-spec-adapter.js";
import { validateInternalSourceAnchors, validateResearchRelations } from "./report-writer.js";
import { parseObjectFrontmatter } from "./source-recall.js";

const execFileAsync = promisify(execFile);
const OPERATION = "trace-intent";
const GOAL_PATH = "ldvh-base/goal.md";
const MAX_GIT_RECORDS = 50;
const GIT_FORMAT = "%H%x00%cI%x00%s%x00%B";
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const FACT_TYPE = "(?:intent|norm|report|pitfall)";
const EXPLICIT_FACT_REF = new RegExp(`(?<![\\w@-])(?:[\\w.:-]+@)?(?:${FACT_TYPE}-(?:${UUID}|[0-9a-f]{8})|${UUID})(?![\\w@-])`, "gi");
const EXPLICIT_COMMIT_REF = /(?:\bcommit\b|提交)\s*[:：（(]?\s*`?([0-9a-f]{7,64})(?![\w-])/gi;
const GIT_HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

function issue(code, message, source) {
  return { code, message, ...(source ? { source } : {}) };
}

function evidence(kind, path, location, reference) {
  return { kind, path, location, reference };
}

function traceEnvelope(requested, outcome, { result = null, gaps = [], sources = [], completed = [] } = {}) {
  return {
    operation_key: OPERATION,
    outcome,
    result,
    scope: { requested, completed, not_completed: gaps.map(({ code }) => code) },
    sources,
    gaps,
    verification: { checks: completed, passed: outcome === "completed" },
    follow_up: [],
  };
}

function locatorTypeIs(frontmatter, type) {
  return frontmatter.fact_type_key === type || (type === "report" && frontmatter.fact_type_key === "research");
}

function isNormOrReport(type) {
  return type === "norm" || type === "report";
}

function parseCarrier(raw) {
  const content = normalizeNewlines(raw);
  const block = /^---\n[\s\S]*?\n---\n/.exec(content);
  if (!block) return null;
  const { data: frontmatter, yamlError } = parseObjectFrontmatter(content);
  if (yamlError) return null;
  return { frontmatter, body: content.slice(block[0].length), bodyStart: block[0].split("\n").length };
}

async function regular(path, type) {
  try {
    const stat = await lstat(path);
    return type === "directory" ? stat.isDirectory() && !stat.isSymbolicLink() : stat.isFile() && !stat.isSymbolicLink();
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

async function loadFactCatalog(factRoot, gaps) {
  const groups = await Promise.all(Object.entries(FACT_TYPE_DIRECTORIES).map(async ([type, directory]) => {
    const directoryPath = join(factRoot, directory);
    const sourcePath = `ldvh-base/${directory}`;
    const issues = [];
    const records = [];
    try {
      const exists = await regular(directoryPath, "directory");
      if (exists === null) return { type, records, issues };
      if (!exists) throw new Error("事实目录不可作为常规目录读取");
      const { carriers, invalid } = await scanCarrierDirectory(directoryPath, type, {
        read: async (file, encoding) => normalizeNewlines(await readFile(file, encoding)),
      });
      for (const { file, reason } of invalid) issues.push(issue("fact_carrier_invalid", reason, { path: `${sourcePath}/${file}` }));
      for (const { file, nameUid, content } of carriers) {
        const path = `${sourcePath}/${file}`;
        const parsed = parseObjectIdentifier(nameUid);
        const uid = parsed.ok ? parsed.value.objectUid : undefined;
        const carrier = parseCarrier(content);
        if (!uid || typeof carrier?.frontmatter.object_uid !== "string"
          || carrier.frontmatter.object_uid.toLowerCase() !== uid || !locatorTypeIs(carrier.frontmatter, type)) {
          issues.push(issue("fact_identity_invalid", "事实标识、类型或载体名无法核对", { path }));
          continue;
        }
        records.push({ uid, type, path, ...carrier });
      }
    } catch (error) {
      issues.push(issue("fact_catalog_unavailable", String(error?.message ?? error), { path: sourcePath }));
    }
    return { type, records, issues };
  }));
  for (const group of groups) gaps.push(...group.issues);
  return {
    records: groups.flatMap(({ records }) => records).sort((a, b) => a.path.localeCompare(b.path)),
    incomplete: new Set(groups.filter(({ issues }) => issues.length > 0).map(({ type }) => type)),
  };
}

function locateFact(catalog, ref, projectId) {
  const parsed = parseObjectIdentifier(ref);
  if (!parsed.ok) return { reason: parsed.error.code };
  const { objectUid, shortId, declaredType, projectId: declaredProject } = parsed.value;
  if (declaredProject !== undefined && declaredProject !== projectId) return { reason: "foreign_project" };
  const found = catalog.records.filter(({ uid, type }) => (declaredType === undefined || declaredType === type)
    && (objectUid === uid || (shortId !== undefined && uid.startsWith(shortId))));
  if (found.length > 1) return { reason: "ambiguous" };
  const incomplete = declaredType === undefined ? catalog.incomplete.size > 0 : catalog.incomplete.has(declaredType);
  if (found.length === 0) return { reason: incomplete ? "unavailable" : "not_found" };
  if (shortId !== undefined && incomplete) return { reason: "unavailable" };
  return { hit: found[0] };
}

function* bodyLines(record) {
  let fence = null;
  for (const [index, line] of record.body.split("\n").entries()) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (fence === null) fence = marker;
      else if (marker.startsWith(fence)) fence = null;
    } else if (fence === null) {
      yield { line, location: `L${record.bodyStart + index}` };
    }
  }
}

function factMatches(text) {
  return typeof text === "string" ? [...text.matchAll(EXPLICIT_FACT_REF)].map(([ref]) => ref) : [];
}

function commitMatches(text) {
  return typeof text === "string" ? [...text.matchAll(EXPLICIT_COMMIT_REF)].map(([, hash]) => hash.toLowerCase()) : [];
}

function collectFactLinks(intent, intentPath, catalog, projectId) {
  const { frontmatter, object_uid: intentUid } = intent;
  const facts = new Map();
  const gitAnchors = new Map();
  const broken = [];
  const refersToIntent = (ref) => {
    const { hit } = locateFact(catalog, ref, projectId);
    return hit?.type === "intent" && hit.uid === intentUid;
  };
  const add = (record, source) => {
    if (!facts.has(record.path)) facts.set(record.path, { record, evidence: [] });
    facts.get(record.path).evidence.push(source);
  };
  const follow = (source, citationOnly = false) => {
    const { hit, reason } = locateFact(catalog, source.reference, projectId);
    if (!hit) {
      broken.push({ kind: "fact", reason, source });
      return;
    }
    if (hit.uid === intentUid && hit.type === "intent") return;
    if (!citationOnly || isNormOrReport(hit.type)) add(hit, source);
  };
  const addCommit = (source) => {
    if (!gitAnchors.has(source.reference)) gitAnchors.set(source.reference, []);
    gitAnchors.get(source.reference).push(source);
  };

  for (const [index, ref] of (Array.isArray(frontmatter.refs) ? frontmatter.refs : []).entries()) {
    const locator = typeof ref === "string" ? ref : ref?.object_uid;
    const source = evidence("intent_ref", intentPath, `refs[${index}].object_uid`, locator ?? null);
    follow(source);
  }
  const summaries = Array.isArray(frontmatter.change_log) ? frontmatter.change_log.map((entry, index) => [`change_log[${index}].summary`, entry?.summary]) : [];
  for (const [field, text] of [["disposition", frontmatter.disposition], ...summaries]) {
    for (const ref of new Set(factMatches(text))) follow(evidence("intent_fact_reference", intentPath, field, ref));
    for (const hash of new Set(commitMatches(text))) addCommit(evidence("intent_commit_reference", intentPath, field, hash));
  }

  for (const record of catalog.records) {
    if (!isNormOrReport(record.type)) continue;
    const report = record.type === "report";
    const related = record.frontmatter.relations;
    if (report && Array.isArray(related)) {
      for (const [index, relation] of related.entries()) {
        const ref = relation?.target?.object_uid;
        if (!["informs", "inspired-by"].includes(relation?.relation_key) || !refersToIntent(ref)
          || !validateResearchRelations({ relations: [relation] }).ok) continue;
        add(record, { ...evidence("report_relation", record.path, `relations[${index}].target.object_uid`, ref), relation_key: relation.relation_key });
      }
    }
    for (const { line, location } of bodyLines(record)) {
      if (report && record.frontmatter.report_form === "summary") {
        const parsed = validateInternalSourceAnchors(line);
        if (parsed.anchors.length > 0) {
          const [{ kind, locator }] = parsed.anchors;
          if (parsed.ok && kind === "object" && refersToIntent(locator)) add(record, evidence("report_object_anchor", record.path, location, locator));
          continue;
        }
      }
      for (const ref of new Set(factMatches(line))) {
        if (refersToIntent(ref)) add(record, evidence(report ? "report_mentions_intent" : "norm_mentions_intent", record.path, location, ref));
      }
    }
  }

  for (const { record } of facts.values()) {
    if (record.type !== "report" || record.frontmatter.report_form !== "summary") continue;
    for (const { line, location } of bodyLines(record)) {
      const parsed = validateInternalSourceAnchors(line);
      for (const { kind, locator } of parsed.anchors) {
        if (kind !== "object" && kind !== "commit") continue;
        const source = evidence(`report_${kind}_anchor`, record.path, location, locator);
        if (!parsed.ok) broken.push({ kind: kind === "object" ? "fact" : "commit", reason: "invalid_anchor", source });
        else if (kind === "commit") addCommit(source);
        else follow(source, true);
      }
    }
  }

  return {
    facts: [...facts.values()].map(({ record: { uid, type, path, frontmatter: fm }, evidence: links }) => ({
      object_uid: uid, fact_type_key: type, title: fm.title ?? null, status: fm.status ?? null, path, evidence: links,
    })),
    gitAnchors,
    broken,
    refersToIntent,
  };
}

async function git(root, ...args) {
  const env = cleanGitEnvironment({ GIT_NO_LAZY_FETCH: "1", GIT_OPTIONAL_LOCKS: "0" });
  for (const key of ["GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE", "GIT_CONFIG_PARAMETERS"]) delete env[key];
  const result = await execFileAsync("git", ["--no-pager", "--no-replace-objects", "--literal-pathspecs", "-C", root, ...args], {
    env, encoding: "utf8", windowsHide: true, timeout: 8_000, maxBuffer: 8 * 1024 * 1024,
  });
  return result.stdout;
}

function parseGitRecords(output) {
  const fields = output.split("\0");
  const records = [];
  for (let i = 0; i + 3 < fields.length; i += 4) {
    const [hash, date, subject, message] = fields.slice(i, i + 4);
    if (GIT_HASH.test(hash)) records.push({ hash, date, subject, message });
  }
  return records;
}

async function resolveCommitAnchor(root, hash) {
  const matches = (await git(root, "rev-parse", `--disambiguate=${hash}`)).trim().split(/\s+/).filter((id) => GIT_HASH.test(id));
  if (matches.length === 0) return { reason: "not_found" };
  if (matches.length > 1) return { reason: "ambiguous" };
  if ((await git(root, "cat-file", "-t", matches[0])).trim() !== "commit") return { reason: "not_a_commit" };
  const [record] = parseGitRecords(await git(root, "show", "-s", "-z", "--no-notes", "--no-show-signature", `--format=${GIT_FORMAT}`, matches[0], "--"));
  return record ? { record } : { reason: "unavailable" };
}

async function traceGitHistory(root, { intentUid, intentPath, gitAnchors, refersToIntent, broken, gaps }) {
  const history = { state: "available", scope: "local_refs_and_HEAD", searchLimit: MAX_GIT_RECORDS, commits: [] };
  const commits = new Map();
  const add = ({ hash, date, subject }, source) => {
    if (!commits.has(hash)) commits.set(hash, { hash, date, subject, evidence: [] });
    commits.get(hash).evidence.push(source);
  };
  try {
    await resolveGitRoot(root);
    const tip = await git(root, "rev-list", "--all", "--max-count=1");
    if (tip.trim() === "") {
      history.state = "no_history";
      gaps.push(issue("git_no_history", "本地 refs 和 HEAD 下没有提交"));
    } else {
      const args = ["log", "--all", "-z", "--no-notes", "--no-show-signature", `--format=${GIT_FORMAT}`, `--max-count=${MAX_GIT_RECORDS + 1}`];
      const searches = await Promise.allSettled([
        git(root, ...args, "--", intentPath),
        git(root, ...args, "--regexp-ignore-case", "--fixed-strings", `--grep=${intentUid.slice(0, 8)}`, "--"),
      ]);
      for (const [index, search] of searches.entries()) {
        const byPath = index === 0;
        const kind = byPath ? "intent_carrier_history" : "git_message_intent_reference";
        if (search.status === "rejected") {
          history.state = "partial";
          gaps.push(issue("git_search_unavailable", `${kind}：${search.reason?.message ?? search.reason}`));
          continue;
        }
        const records = parseGitRecords(search.value);
        if (records.length > MAX_GIT_RECORDS) {
          history.state = "partial";
          gaps.push(issue("git_search_limit", `${kind} 只核对最近 ${MAX_GIT_RECORDS} 条 Git 搜索结果`));
        }
        for (const record of records.slice(0, MAX_GIT_RECORDS)) {
          if (byPath) add(record, evidence(kind, intentPath, null, record.hash));
          else {
            for (const [index, line] of record.message.split("\n").entries()) {
              const ref = factMatches(line).find(refersToIntent);
              if (!ref) continue;
              add(record, evidence(kind, null, `commit message L${index + 1}`, ref));
              break;
            }
          }
        }
      }
    }
  } catch (error) {
    history.state = "unavailable";
    gaps.push(issue("git_history_unavailable", String(error?.message ?? error)));
  }

  for (const [hash, sources] of gitAnchors) {
    let result = { reason: "unavailable" };
    if (history.state !== "unavailable") {
      try { result = await resolveCommitAnchor(root, hash); } catch { /* leave this anchor unverifiable */ }
    }
    for (const source of sources) {
      if (result.record) add(result.record, source);
      else broken.push({ kind: "commit", reason: result.reason, source });
    }
  }
  history.commits = [...commits.values()].sort((a, b) => Date.parse(b.date) - Date.parse(a.date) || a.hash.localeCompare(b.hash));
  if (history.state === "available" && history.commits.length === 0) {
    gaps.push(issue("no_linked_commit", "未找到承载 Intent 文件或明确引用本线索的 Git 提交"));
  }
  return history;
}

async function readCurrentGoal(factRoot, gaps) {
  const source = { path: GOAL_PATH };
  try {
    const file = join(factRoot, "goal.md");
    if (!(await regular(file, "file"))) throw new Error("当前 Goal 载体不可读取");
    const goal = parseCarrier(await readFile(file, "utf8"));
    if (!goal) throw new Error("当前 Goal 载体头部无法解析");
    const { frontmatter: fm, body } = goal;
    const statement = sectionContent(body, "目标陈述");
    for (const message of [...validateGoalFrontmatter(fm).issues, ...validateGoalBodyStructure(body).issues]) {
      gaps.push(issue("goal_carrier_issue", message, source));
    }
    return { path: GOAL_PATH, goal_key: fm.goal_key ?? null, title: fm.title ?? null, status: fm.status ?? null, statement, role: "current_project_context" };
  } catch (error) {
    gaps.push(issue("goal_unavailable", String(error?.message ?? error), source));
    return null;
  }
}

export async function traceIntent(args, { dshHomePath, cwd } = {}) {
  const objectUid = args?.object_uid;
  if (typeof objectUid !== "string" || objectUid.trim() === "") {
    return traceEnvelope(null, "invalid_request", { gaps: [issue("object_uid_required", "需要指定 Intent 的 object_uid")] });
  }
  try {
    const governed = await resolveGovernanceScope(dshHomePath, cwd);
    if (governed.state !== "governed") {
      return traceEnvelope(objectUid, "unavailable", { gaps: [issue(governed.state, governed.detail)] });
    }
    const project = governed.project;
    const factRoot = join(project.path, "ldvh-base");
    if (!(await regular(factRoot, "directory")) || !(await regular(join(factRoot, "intents"), "directory"))) {
      return traceEnvelope(objectUid, "unavailable", { gaps: [issue("intent_directory_unavailable", "管辖项目的 Intent 目录不可读取")] });
    }
    const resolution = await resolveIntentObjectUid(factRoot, objectUid, project.id);
    if (!resolution.ok) return traceEnvelope(objectUid, "rejected", { gaps: [issue(resolution.error.error.code, resolution.error.error.message)] });
    const intentUid = resolution.objectUid;
    const path = `ldvh-base/intents/intent-${intentUid}.md`;
    const file = join(project.path, path);
    if (!(await regular(file, "file"))) {
      return traceEnvelope(objectUid, "rejected", { gaps: [issue("intent_carrier_unavailable", "Intent 载体不可读取", { path })] });
    }
    const raw = await readFile(file, "utf8");
    const carrier = parseCarrier(raw);
    const fm = carrier?.frontmatter;
    if (fm?.fact_type_key !== "intent" || typeof fm.object_uid !== "string" || fm.object_uid.toLowerCase() !== intentUid) {
      return traceEnvelope(objectUid, "rejected", { gaps: [issue("intent_identity_invalid", "Intent 载体身份与请求不符", { path })] });
    }
    const gaps = [];
    const sources = [{ kind: "fact-object", path, content_fingerprint: createHash("sha256").update(raw).digest("hex") }];
    const completed = ["governance-scope", "intent-carrier-identity"];
    const result = {
      project_id: project.id,
      intent: { object_uid: intentUid, title: fm.title ?? null, status: fm.status ?? null, disposition: fm.disposition ?? null, path },
      goal: null,
      linked_facts: [],
      git: null,
      broken_references: [],
    };
    if (fm.status !== "implemented") {
      gaps.push(issue("intent_not_implemented", `Intent 当前状态为 ${fm.status ?? "未知"}，完成追溯尚未建立`, { path }));
      return traceEnvelope(objectUid, "partial", { result, gaps, sources, completed });
    }
    if (typeof fm.disposition !== "string" || fm.disposition.trim() === "") gaps.push(issue("disposition_missing", "implemented Intent 缺少终态去向说明", { path }));
    const bodyCheck = validateIntentBodyStructure(carrier.body.trim(), fm.title ?? "", Array.isArray(fm.evolution) ? fm.evolution.length : 0);
    for (const detail of bodyCheck.issues) gaps.push(issue("intent_body_issue", detail, { path }));
    const goalGaps = [];
    const catalogGaps = [];
    const [goal, catalog] = await Promise.all([readCurrentGoal(factRoot, goalGaps), loadFactCatalog(factRoot, catalogGaps)]);
    gaps.push(...goalGaps, ...catalogGaps);
    result.goal = goal;
    if (goal !== null) {
      completed.push("current-project-goal");
      sources.push({ kind: "fact-object", path: goal.path });
    }
    const links = collectFactLinks({ frontmatter: fm, object_uid: intentUid }, path, catalog, project.id);
    result.linked_facts = links.facts;
    result.broken_references = links.broken;
    if (catalog.incomplete.size === 0) completed.push("current-fact-links");
    for (const type of ["norm", "report"]) {
      if (!links.facts.some(({ fact_type_key }) => fact_type_key === type)) {
        gaps.push(issue(`no_${type}_link`, `未找到可定位的 ${type === "norm" ? "Norm" : "Report"} 关联`));
      }
    }
    for (const fact of links.facts) sources.push({ kind: "fact-object", path: fact.path });
    result.git = await traceGitHistory(project.path, {
      intentUid, intentPath: path, gitAnchors: links.gitAnchors,
      refersToIntent: links.refersToIntent, broken: links.broken, gaps,
    });
    if (result.git.state === "available") completed.push("local-git");
    for (const commit of result.git.commits) sources.push({ kind: "git-commit", hash: commit.hash });
    for (const { kind, reason, source } of result.broken_references) {
      gaps.push(issue("reference_unresolved", `${kind} 引用 ${source.reference ?? "缺少定位符"}：${reason}`, source));
    }
    return traceEnvelope(objectUid, gaps.length > 0 ? "partial" : "completed", { result, gaps, sources, completed });
  } catch (error) {
    return traceEnvelope(objectUid, "unavailable", { gaps: [issue("trace_unavailable", String(error?.message ?? error))] });
  }
}

function showEvidence({ kind, path, location, reference, relation_key: relation }) {
  return `${kind}${relation ? ` (${relation})` : ""} ${[path, location, reference].filter(Boolean).join(" · ")}`;
}

export function renderIntentTrace(envelope) {
  const lines = [`LDVH Intent 追溯 ${envelope.outcome}`];
  const result = envelope.result;
  if (result?.intent) {
    const { intent, goal, linked_facts: facts, git: history } = result;
    lines.push(`Intent ${intent.title ?? ""} [${intent.status ?? "状态未知"}] ${intent.object_uid}（${intent.path}）`);
    if (intent.disposition) lines.push(`去向 ${intent.disposition}`);
    if (goal) lines.push(`当前项目 Goal ${goal.title ?? ""} [${goal.status ?? "状态未知"}]（${goal.path}）${goal.statement ? `\n${goal.statement}` : ""}`);
    for (const fact of facts) {
      lines.push(`- ${fact.fact_type_key} ${fact.title ?? ""} [${fact.status ?? "状态未知"}] ${fact.object_uid}（${fact.path}）`);
      for (const source of fact.evidence) lines.push(`  ${showEvidence(source)}`);
    }
    if (history) lines.push(`Git ${history.state}，检查本地 refs 和 HEAD，共 ${history.commits.length} 个可定位的提交`);
    for (const commit of history?.commits ?? []) {
      lines.push(`- ${commit.hash} ${commit.date} ${commit.subject}`);
      for (const source of commit.evidence) lines.push(`  ${showEvidence(source)}`);
    }
  }
  for (const gap of envelope.gaps) {
    const at = [gap.source?.path, gap.source?.location].filter(Boolean).join(" · ");
    lines.push(`- 缺口 ${gap.message}${at ? `（${at}）` : ""}`);
  }
  if (result?.git) lines.push("关联只表明可回指的记录，可用作进一步核对下游成果的线索。");
  return lines.join("\n");
}

export function registerIntentTraceTools(ctx, { dshHomePath } = {}) {
  return ctx.tools.register(defineTool({
    name: "ldvh_trace_intent",
    description: "只读追溯已落实（implemented）的 Intent。读取当前项目 Goal，定位事实引用、Norm / Report 反向引用及本地 Git 证据，列出缺口和断链。",
    parameters: toParameterSpec({
      type: "object",
      properties: { object_uid: { type: "string", description: "当前管辖项目的 Intent UID，接受 ldvh_intent_read 支持的引用形式" } },
      required: ["object_uid"],
      additionalProperties: false,
    }),
    timeoutMs: 30_000,
    async execute(args, exec) {
      return { envelope: await traceIntent(args, { dshHomePath, cwd: exec?.agent?.session?.header?.cwd }) };
    },
    output: {
      schema: { type: "object", additionalProperties: true },
      render: (_args, value) => [{ type: "text", text: renderIntentTrace(value.envelope) }],
    },
  }));
}
