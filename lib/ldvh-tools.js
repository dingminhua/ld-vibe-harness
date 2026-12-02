
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { defineTool } from "./define-tool.js";
import { toParameterSpec } from "./parameter-spec-adapter.js";
import { parseSpecDocument, resolveHeadingPath, contentFingerprint, parseOperationDeclarations as parseDeclarationTable, loadOperationDeclarationsBundle } from "./spec-registry.js";
import { resolveGovernanceScope } from "./governance-scope.js";
import { evaluateRegistrationEntry, registerProjectFromEntry, unregisterProject } from "./governed-projects.js";
import { currentRouteValues, currentRouteValuesFromShellEnvironment, ROUTE_SELECTION_RULE } from "./session-signature.js";
import { CODEX_ROUTE_SELECTION_RULE } from "./codex-session.js";
import { validateMessage, checkKeyChangesAgainstDiff, snapshotIdentity, SOURCE_FINGERPRINT, cleanGitEnvironment, newFinding, checkDocsReferences, isSpecOrFactCarrierPath, checkFactCarrierIdentity, factCarrierType, checkSignatureAgainstRoute } from "./commit-validation.js";
import { REVIEW_ASK_OPERATION, reviewAskParameterSchema, executeReviewAsk } from "./review-ask-tool.js";
import { REVIEW_RECEIPT_OPERATION, executeReviewReceipt, inspectReviewReceipt, readStagedContent, resolveReviewWorktree, reviewReceiptParameterSchema, reviewReceiptSchema } from "./review-receipt-tools.js";
import { registerReportTools, OPERATIONS as REPORT_OPERATIONS } from "./report-tools.js";
import { registerResearchConsultTools, OPERATIONS as RESEARCH_CONSULT_OPERATIONS } from "./research-consult-tools.js";
import { OPERATIONS as GOAL_OPERATIONS } from "./goal-tools.js";
import { OPERATIONS as INTENT_OPERATIONS } from "./intent-tools.js";
import { OPERATIONS as PITFALL_OPERATIONS } from "./pitfall-tools.js";
import { OPERATIONS as NORM_OPERATIONS } from "./norm-tools.js";
import { registerIntentTools } from "./intent-tools.js";
import { registerIntentTraceTools } from "./intent-trace-tools.js";
import { registerPitfallTools } from "./pitfall-tools.js";
import { registerNormTools } from "./norm-tools.js";
import { registerGoalTools } from "./goal-tools.js";

const execFileAsync = promisify(execFile);

const OPERATIONS = {
  "resolve-governance-scope": {
    toolName: "ldvh_resolve_governance_scope",
    summary: "Resolve the LDVH governance state (governed/not_governed/unavailable) for the current session working directory",
    effect: "read"
  },
  "discover-ldvh-capabilities": {
    toolName: "ldvh_discover_capabilities",
    summary: "Discover every LDVH public capability (all registered LDVH tools) with declared/implemented/callable availability (specs/05 §6.2); a capability that is implemented but absent from the 05 §6.1 declaration table is reported as 已实现 with its service contract, never as 当次可调用",
    effect: "read"
  },
  "precheck-git-commit": {
    toolName: "ldvh_precheck_git_commit",
    summary: "Run the read-only mechanical precheck over a controlled-commit candidate message and the current staged Index (specs/06 §6.2)",
    effect: "read"
  },
  "review-receipt": REVIEW_RECEIPT_OPERATION,
  "session-signature": {
    toolName: "ldvh_session_signature",
    summary: "Read the authoritative commit signature (LDVH-Provider / LDVH-Model) from both host and shell channels before composing a controlled-commit message",
    effect: "read"
  },
  "register-governed-project": {
    toolName: "ldvh_register_governed_project",
    summary: "Register a Git project as LDVH-governed through the 07 §5.4 AI entry (preconditions checked; atomic write + read-back). In Hook-gated hosts (Antigravity), present the target in conversation body and call this tool directly to trigger the single standard Human Gate prompt — do not pre-ask with a custom ask_question.",
    effect: "may_change_state",
    awaitsHumanDecision: true
  },
  "unregister-governed-project": {
    toolName: "ldvh_unregister_governed_project",
    summary: "Remove a project's LDVH governance registration through the 07 §5.7 AI entry (07 §5.4 preconditions checked). In Hook-gated hosts (Antigravity), present the target in conversation body and call this tool directly to trigger the single standard Human Gate prompt — do not pre-ask with a custom ask_question.",
    effect: "may_change_state",
    awaitsHumanDecision: true
  }
};

const TOOL_LAYER_CATALOG = Object.freeze([
  { layer: "goal", operations: GOAL_OPERATIONS, spec_key: "goal-fact-type", source_path: "specs/20-Goal-项目目标.md", arguments: "13. 受控操作" },
  { layer: "intent", operations: INTENT_OPERATIONS, spec_key: "intent-fact-type", source_path: "specs/22-Intent-意图.md", arguments: "13. 受控操作" },
  {
    layer: "intent-trace",
    operations: { "trace-intent": { toolName: "ldvh_trace_intent", summary: "Trace the references and Git evidence for an implemented Intent", effect: "read" } },
    spec_key: "intent-fact-type", source_path: "specs/22-Intent-意图.md", arguments: "13. 受控操作",
  },
  { layer: "norm", operations: NORM_OPERATIONS, spec_key: "norm-fact-type", source_path: "specs/23-Norm-事实规范.md", arguments: "11. 受控操作" },
  { layer: "report", operations: REPORT_OPERATIONS, spec_key: "report-fact-type", source_path: "specs/24-Report-报告.md", arguments: "13. 受控操作" },
  { layer: "pitfall", operations: PITFALL_OPERATIONS, spec_key: "pitfall-fact-type", source_path: "specs/25-Pitfall-踩坑经验.md", arguments: "13. 受控操作" },
  { layer: "research-consult", operations: RESEARCH_CONSULT_OPERATIONS, spec_key: "gate-consult-system-foundation", source_path: "specs/32-把关请示系统规范.md", arguments: "7. 输入与前置条件" },
]);

const COMMON_RESPONSE_CONTRACT = "helper-service-contract::8. 最小共同响应语义";

function envelope(operationKey, outcome, fields) {
  return {
    operation_key: operationKey,
    outcome,
    ...fields
  };
}

function sources(entry) {
  return [entry];
}

const EXCLUDED_NAME_MARKER = /\.(draft|tmp|temp|bak|backup|orig|swp|swo)$|~$|\.draft\.|\.tmp\.|\.temp\.|\.bak\.|\.orig\./;

function isExcludedCarrierName(name) {
  const withoutExtension = name.endsWith(".md") ? name.slice(0, -3) : name;
  return EXCLUDED_NAME_MARKER.test(name) || EXCLUDED_NAME_MARKER.test(withoutExtension);
}

function detectCandidateCollisions(members) {
  const collisions = new Map();
  const addTo = (key, kind, member) => {
    if (!collisions.has(key)) collisions.set(key, { kind, key, paths: [] });
    const group = collisions.get(key);
    if (!group.paths.includes(member.repoPath)) group.paths.push(member.repoPath);
  };
  for (const member of members) {
    const { repoPath, identity } = member;
    addTo(`spec_id\u0000${identity?.specId ?? ""}`, "duplicate_spec_id", member);
    addTo(`key\u0000${identity?.responsibilityKey ?? ""}`, "duplicate_responsibility_key", member);
    addTo(`path\u0000${identity?.canonicalPath ?? ""}`, "duplicate_canonical_path", member);
    const folded = repoPath.normalize("NFC").toLowerCase();
    addTo(`folded\u0000${folded}`, "approximate_path_collision", member);
  }
  return [...collisions.values()].filter((group) => group.paths.length > 1);
}

const SPEC_ROOT_CARRIER = "00-理念与构成.md";

async function isExistingDirectory(path) {
  try {
    const info = await stat(path);
    return info.isDirectory();
  } catch {
    return false;
  }
}

async function pathExists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function resolveSpecSourceRoot(projectRoot, workspaceRoot) {
  const probed = [];
  if (typeof projectRoot === "string" && projectRoot.length > 0) {
    const specsDir = join(projectRoot, "specs");
    probed.push(`governed-project ${specsDir}`);
    if (await isExistingDirectory(specsDir)) return { ok: true, kind: "governed-project", specsDir };
  }
  if (typeof workspaceRoot === "string" && workspaceRoot.length > 0) {
    let packageRoot = workspaceRoot;
    try {
      packageRoot = await realpath(workspaceRoot);
    } catch {
    }
    const bundleSpecs = join(packageRoot, "specs");
    probed.push(`plugin-bundle ${bundleSpecs}`);
    if (await pathExists(join(bundleSpecs, SPEC_ROOT_CARRIER))) {
      return { ok: true, kind: "plugin-bundle", specsDir: bundleSpecs };
    }
    if (await isExistingDirectory(bundleSpecs)) return { ok: true, kind: "plugin-bundle", specsDir: bundleSpecs };
    const devSpecs = join(dirname(packageRoot), "specs");
    probed.push(`dev-checkout ${devSpecs}`);
    if (await pathExists(join(devSpecs, SPEC_ROOT_CARRIER))) {
      return { ok: true, kind: "dev-checkout", specsDir: devSpecs };
    }
  }
  return { ok: false, reason: `specs/ directory not found in the governed project or the plugin corpus (probed: ${probed.join("; ")})` };
}

async function scanSpecCandidates(projectRoot, workspaceRoot) {
  const source = await resolveSpecSourceRoot(projectRoot, workspaceRoot);
  if (!source.ok) return { ok: false, reason: source.reason };
  const specsRoot = source.specsDir;
  const corpusRoot = dirname(specsRoot);
  let entries;
  try {
    entries = await readdir(specsRoot, { withFileTypes: true });
  } catch (error) {
    return { ok: false, reason: String(error?.message ?? error) };
  }
  const excluded = [];
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || entry.isSymbolicLink()) continue;
    if (!/^[0-9]{2,}-[^/]+\.md$/.test(entry.name)) continue;
    const repoPath = `specs/${entry.name}`;
    if (isExcludedCarrierName(entry.name)) {
      excluded.push({ canonical_path: repoPath, reason: "excluded_name_marker: draft/temp/backup marker in file name" });
      continue;
    }
    files.push(repoPath);
  }
  const attachmentsRoot = join(specsRoot, "attachments");
  try {
    const attachments = await readdir(attachmentsRoot, { withFileTypes: true });
    for (const entry of attachments) {
      if (!entry.isFile() || entry.isSymbolicLink()) continue;
      if (!/^[0-9]{2,}\.Att\.[0-9]{2,}-[^/]+\.md$/.test(entry.name)) continue;
      const repoPath = `specs/attachments/${entry.name}`;
      if (isExcludedCarrierName(entry.name)) {
        excluded.push({ canonical_path: repoPath, reason: "excluded_name_marker: draft/temp/backup marker in file name" });
        continue;
      }
      files.push(repoPath);
    }
  } catch {
  }
  const members = [];
  const gaps = [];
  for (const repoPath of files.sort()) {
    let text;
    try {
      text = await readFile(join(corpusRoot, repoPath), "utf8");
    } catch (error) {
      gaps.push({ responsibility_key: null, canonical_path: repoPath, reason: `unreadable: ${String(error?.message ?? error)}` });
      continue;
    }
    const parsed = parseSpecDocument(text, repoPath);
    if (!parsed.ok) {
      gaps.push({ responsibility_key: null, canonical_path: repoPath, reason: `${parsed.error.code}: ${parsed.error.message}` });
      continue;
    }
    members.push({ identity: parsed.value.identity, markdownText: text, repoPath });
  }
  const collisions = detectCandidateCollisions(members);
  const withheld = new Set(collisions.flatMap((collision) => collision.paths));
  const admissible = members.filter((member) => !withheld.has(member.repoPath));
  const snapshot = {
    worktree_root: corpusRoot,
    candidate_count: members.length,
    candidate_set_fingerprint: contentFingerprint([...members].map((m) => m.repoPath).sort().join("\n")),
    content_fingerprints: Object.fromEntries(
      [...members].map((m) => [m.repoPath, contentFingerprint(m.markdownText)]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    )
  };
  return {
    ok: true,
    source: { kind: source.kind, corpus_root: corpusRoot },
    members: admissible,
    gaps,
    excluded,
    collisions,
    withheld: [...withheld].sort(),
    snapshot
  };
}

function makeExecute(deps) {
  const { dshHomePath, workspaceRoot } = deps;

  async function requestConsent(depsRef, { action, projectId, projectPath, agent, signal }) {
    const gate = depsRef?.hostSeams;
    if (gate === undefined || typeof gate.requestRegistrationConsent !== "function") {
      return { granted: false, reason: "no host seam registry is wired, so 07 §5.6 consent cannot be obtained" };
    }
    return gate.requestRegistrationConsent({ action, projectId, projectPath, agent, signal });
  }

  async function executeResolveGovernanceScope(args, exec) {
    const cwd = exec?.agent?.session?.header?.cwd;
    const scope = await resolveGovernanceScope(dshHomePath, cwd);
    return envelope("resolve-governance-scope", "completed", {
      result: { state: scope.state, ...(scope.project !== undefined ? { project: scope.project } : {}), ...(scope.detail !== undefined ? { detail: scope.detail } : {}) },
      scope: { requested: cwd ?? null, completed: cwd !== undefined, not_completed: cwd === undefined ? ["session working directory"] : [] },
      sources: sources({ kind: "registration", path: "ldvh/governed-projects.yaml", fingerprint: scope.registrationFingerprint ?? null }),
      gaps: [],
      verification: { checks: ["registration-read", "cwd-realpath", "root-containment"], passed: true },
      follow_up: scope.state === "governed" ? ["discover-ldvh-capabilities"] : []
    });
  }

  async function executeDiscoverCapabilities(args, exec) {
    const requestedOperation = typeof args?.operation_key === "string" && args.operation_key.length > 0 ? args.operation_key : null;
    const governed = await resolveGovernanceScope(dshHomePath, exec?.agent?.session?.header?.cwd);
    const declarations = await parseOperationDeclarations(governed.state === "governed" ? governed.project.path : null, workspaceRoot);
    const declarationReporter = [];
    const catalog = [
      ...Object.entries(OPERATIONS)
        .map(([key, operation]) => ({ key, operation, implemented: typeof handlers[key] === "function", contract: null })),
      {
        key: "review-ask",
        operation: { toolName: REVIEW_ASK_OPERATION.toolName, summary: REVIEW_ASK_OPERATION.summary, effect: REVIEW_ASK_OPERATION.effect },
        implemented: true,
        contract: {
          spec_key: "gate-consult-system-foundation",
          source_path: "specs/32-把关请示系统规范.md",
          arguments_contract: "gate-consult-system-foundation::7. 输入与前置条件",
          result_contract: COMMON_RESPONSE_CONTRACT
        }
      },
      ...TOOL_LAYER_CATALOG.flatMap((entry) => Object.entries(entry.operations).map(([key, operation]) => ({
        key,
        operation,
        implemented: true,
        contract: {
          spec_key: entry.spec_key,
          source_path: entry.source_path,
          arguments_contract: `${entry.spec_key}::${entry.arguments}`,
          result_contract: COMMON_RESPONSE_CONTRACT
        }
      })))
    ];
    const undeclared = [];
    const entries = catalog
      .filter((item) => requestedOperation === null || item.key === requestedOperation)
      .map((item) => {
        const key = item.key;
        const operation = item.operation;
        const declaration = declarations.get(key) ?? null;
        const declared = declaration !== null;
        const implemented = item.implemented;
        const callableHere = governed.state === "governed";
        const anchorsOk = declared && declaration.anchor_errors.length === 0;
        if (!declared) {
          undeclared.push(key);
          declarationReporter.push({
            operation_key: key,
            reason: declarations.reason ?? "no declaration table found in the declaring source",
            detail: "per 05 §6.1 an operation with an unparsable or missing declaration must be reported as a diagnostic, not returned as declared"
          });
        } else if (!anchorsOk) {
          declarationReporter.push({
            operation_key: key,
            reason: `declared contract anchor(s) do not resolve: ${declaration.anchor_errors.join("; ")}`,
            detail: "05 §6.1: a contract that cannot be resolved mechanically equals an undeclared operation"
          });
        }
        const availability = !anchorsOk
          ? "不可用"
          : (implemented ? (callableHere ? "当次可调用" : "不可用") : "已声明");
        const availabilityDetail = !anchorsOk
          ? (declarationReporter[declarationReporter.length - 1]?.reason ?? "declaration could not be parsed")
          : (callableHere ? null : `session governance state is ${governed.state}; this operation serves governed sessions`);
        return {
          operation_key: key,
          dsh_tool_name: operation.toolName,
          summary: operation.summary,
          effect: operation.effect,
          availability,
          availability_detail: availabilityDetail,
          declaration: anchorsOk
            ? { source: declaration.source, source_path: declaration.source_path, arguments_contract: declaration.arguments_contract, result_contract: declaration.result_contract }
            : null,
          service_contract: anchorsOk ? null : item.contract
        };
      });
    if (requestedOperation !== null && entries.length === 0) {
      return envelope("discover-ldvh-capabilities", "rejected", {
        result: null,
        scope: { requested: requestedOperation, completed: [], not_completed: [requestedOperation] },
        sources: [],
        gaps: [`no public operation declares operation_key "${requestedOperation}"`],
        verification: { checks: ["declaration-lookup"], passed: false },
        follow_up: ["discover-ldvh-capabilities without operation_key to enumerate"]
      });
    }
    return envelope("discover-ldvh-capabilities", "completed", {
      result: { operations: entries, ...(declarationReporter.length > 0 ? { undeclared_or_unresolvable: declarationReporter } : {}) },
      scope: { requested: requestedOperation ?? "all", completed: entries.map((e) => e.operation_key), not_completed: [] },
      sources: sources({ kind: "tool-batch", module: "plugin/lib/ldvh-tools.js" }),
      gaps: [
        ...(governed.state === "unavailable" ? [`governance registration unavailable: ${governed.detail}`] : []),
        ...declarationReporter.map((entry) => `${entry.operation_key}: ${entry.reason}`),
        ...(undeclared.length > 0
          ? [`${undeclared.length} 项能力未在 05 §6.1 声明表登记（按 05 §6.1 不得被当作已声明或当次可调用；其服务契约位置见条目里的 service_contract）：${undeclared.join("、")}`]
          : [])
      ],
      verification: {
        checks: ["declaration-table-parse", "declaration-anchor-resolution", "governance-scope"],
        passed: declarationReporter.length === 0
      },
      follow_up: declarationReporter.length > 0
        ? ["add or fix the 05 §6.1 declaration table in the declaring source; an undeclared operation must not be treated as available"]
        : []
    });
  }

  async function executePrecheckGitCommit(args, exec) {
    const message = args?.message;
    const hasReviewReceipt = args?.review_receipt !== undefined;
    if (typeof message !== "string" || message.length === 0) {
      return envelope("precheck-git-commit", "invalid_request", {
        result: null,
        scope: { requested: "precheck", completed: [], not_completed: ["message"] },
        sources: [],
        gaps: ["message (the full candidate commit message text) is required"],
        verification: { checks: [], passed: false },
        follow_up: []
      });
    }
    const cwd = exec?.agent?.session?.header?.cwd;
    const governed = await resolveGovernanceScope(dshHomePath, cwd);
    if (governed.state !== "governed") {
      const detail = `governance state is ${governed.state}: the controlled-commit contract serves governed repositories`;
      return envelope("precheck-git-commit", "unavailable", {
        result: { mechanical_outcome: "unverifiable", ...(hasReviewReceipt ? { review_receipt: { status: "unverifiable", detail } } : {}) },
        scope: { requested: "precheck", completed: [], not_completed: ["precheck"] },
        sources: [],
        gaps: [detail],
        verification: { checks: ["governance-scope"], passed: false },
        follow_up: []
      });
    }
    let diff;
    let worktree;
    let precheckContentIdentity;
    try {
      worktree = await resolveReviewWorktree(governed.project, cwd);
      if (hasReviewReceipt) {
        precheckContentIdentity = await readStagedContent(worktree).then((snapshot) => snapshot.content_identity, () => null);
      }
      const result = await execFileAsync("git", ["-C", worktree, "diff", "--cached", "--no-ext-diff"], { encoding: "utf8", timeout: 10000, maxBuffer: 64 * 1024 * 1024, env: cleanGitEnvironment() });
      diff = result.stdout;
    } catch (error) {
      const detail = `staged Index unreadable: ${String(error?.message ?? error)}`;
      return envelope("precheck-git-commit", "unavailable", {
        result: { mechanical_outcome: "unverifiable", ...(hasReviewReceipt ? { review_receipt: { status: "unverifiable", detail } } : {}) },
        scope: { requested: "precheck", completed: [], not_completed: ["staged-diff"] },
        sources: [],
        gaps: [detail],
        verification: { checks: ["staged-diff"], passed: false },
        follow_up: []
      });
    }
    const issues = [...validateMessage(message)];
    if (diff.length === 0) issues.push(newFinding("git/index_empty", "candidate Index is empty"));
    const correspondence = checkKeyChangesAgainstDiff(message, diff);
    if (!correspondence.ok) issues.push(...correspondence.issues);
    const docsRefs = await checkDocsReferencesForIndex(worktree, correspondence.changedPaths ?? []);
    if (!docsRefs.ok) issues.push(...docsRefs.issues);
    const factIdentity = await checkFactCarrierIdentityForIndex(worktree);
    if (!factIdentity.ok) issues.push(...factIdentity.issues);
    const route = await currentRouteValues(deps.sessionPersistence?.(), exec?.agent);
    const signatureCheck = checkSignatureAgainstRoute(message, route);
    if (!signatureCheck.ok) issues.push(...signatureCheck.issues);
    const structuralTrailerOk = message.includes("LDVH-Provider:") && message.includes("LDVH-Model:") && validateMessage(message).every((issue) => issue.rule !== "validation/signature_trailer_missing");
    const hasValueMismatch = signatureCheck.issues.length > 0;
    const hasNonSignatureFailure = issues.some(
      (issue) => !issue.rule.startsWith("validation/signature_"),
    );
    let mechanicalOutcome;
    if (hasNonSignatureFailure || !structuralTrailerOk || hasValueMismatch) mechanicalOutcome = "failed";
    else if (!route.ok) mechanicalOutcome = "unverifiable";
    else mechanicalOutcome = "passed";
    const reviewReceipt = hasReviewReceipt
      ? await inspectReviewReceipt(args.review_receipt, governed.project, worktree, { precheckContentIdentity })
      : null;
    const reviewIssue = reviewReceipt !== null && reviewReceipt.status !== "current";
    const result = {
      mechanical_outcome: mechanicalOutcome,
      issues,
      ...(mechanicalOutcome === "passed" ? { snapshot_identity: snapshotIdentity(diff, message), source_fingerprint: SOURCE_FINGERPRINT } : {}),
      ...(reviewReceipt !== null ? { review_receipt: reviewReceipt } : {}),
      signature_source: route.ok ? { provider: route.value.provider, model: route.value.model, event_type: route.value.eventType } : { unavailable_reason: route.reason ?? "session identity unavailable" }
    };
    return envelope("precheck-git-commit", "completed", {
      result,
      scope: { requested: "precheck", completed: ["header", "key-changes", "diff-correspondence", "trailers", "signature-source"], not_completed: [
        ...(route.ok ? [] : ["signature-traceability"]),
        ...(reviewIssue ? ["current-review-receipt"] : []),
      ] },
      sources: [
        { kind: "governed-project", path: governed.project.path },
        ...(route.ok ? [{ kind: "session-routing-record", event_type: route.value.eventType, provider: route.value.provider, model: route.value.model }] : [])
      ],
      gaps: [
        ...(route.ok ? [] : [`provider/model could not be traced to the authoritative session record: ${route.reason ?? "session identity unavailable"}`]),
        ...(reviewIssue ? [reviewReceipt.detail] : []),
      ],
      verification: {
        checks: ["header", "key_changes", "diff_correspondence", "trailers", "signature_traceability", "docs_references", ...(hasReviewReceipt ? ["review_receipt"] : [])],
        passed: issues.length === 0 && !reviewIssue,
      },
      follow_up: [
        ...(reviewIssue ? [reviewReceipt.status === "unverifiable"
          ? "重新预检并确认暂存内容身份后，再将回执用于交付声明。"
          : "先取得对应当前暂存内容的有效复核回执，再将其用于交付声明。"] : []),
        ...(mechanicalOutcome !== "passed" ? ["fix the reported issues and re-run precheck"] : []),
        ...(mechanicalOutcome === "passed" && !reviewIssue ? ["commit; then verify the Git Gate stderr snapshot_identity equals this result's snapshot_identity"] : []),
      ],
    });
  }

  async function checkDocsReferencesForIndex(projectPath, changedPaths) {
    const runGit = async (args) => {
      const result = await execFileAsync("git", ["-C", projectPath, ...args], { encoding: "utf8", timeout: 10000, maxBuffer: 8 * 1024 * 1024, env: cleanGitEnvironment() });
      return result.stdout;
    };
    const statuses = new Map();
    try {
      const fields = (await runGit(["diff", "--cached", "--name-status", "--no-ext-diff", "-z"])).split("\0").filter(Boolean);
      for (let index = 0; index < fields.length; index += 1) {
        const status = fields[index];
        if (!/^[A-Z]/.test(status)) continue;
        const letter = status[0];
        if (letter === "R" || letter === "C") {
          const oldPath = fields[index + 1];
          const newPath = fields[index + 2];
          if (typeof newPath === "string") {
            statuses.set(newPath, { letter, oldPath: typeof oldPath === "string" ? oldPath : null });
          }
          index += 2;
          continue;
        }
        const path = fields[index + 1];
        if (typeof path === "string") statuses.set(path, { letter, oldPath: null });
        index += 1;
      }
    } catch {
      return { ok: false, issues: [newFinding("validation/docs_reference_dangling", "staged statuses unreadable: cannot prove no new docs/ reference was introduced (09 §5.3 item 5 fails closed)")] };
    }
    const candidates = new Set();
    try {
      for (const path of (await runGit(["ls-files", "--cached", "-z"])).split("\0")) if (path) candidates.add(path);
      for (const path of (await runGit(["ls-files", "--others", "--exclude-standard", "-z"])).split("\0")) if (path) candidates.add(path);
    } catch {
    }
    const carriers = [];
    for (const path of changedPaths) {
      if (!isSpecOrFactCarrierPath(path)) continue;
      const entry = statuses.get(path);
      const status = entry?.letter;
      if (status !== undefined && !["A", "M", "R", "C", "T"].includes(status)) continue;
      let content;
      try {
        content = await runGit(["show", `:${path}`]);
      } catch {
        continue;
      }
      const baselinePath = entry?.oldPath ?? path;
      let baseline;
      try {
        baseline = await runGit(["show", `HEAD:${baselinePath}`]);
      } catch {
        baseline = status === "A" ? void 0 : null;
      }
      carriers.push({ path, content, baseline });
    }
    return checkDocsReferences(carriers, { exists: (p) => candidates.has(p) });
  }

  async function checkFactCarrierIdentityForIndex(projectPath) {
    const runGit = async (args) => {
      const result = await execFileAsync("git", ["-C", projectPath, ...args], { encoding: "utf8", timeout: 10000, maxBuffer: 8 * 1024 * 1024, env: cleanGitEnvironment() });
      return result.stdout;
    };
    let staged = [];
    try {
      staged = (await runGit(["ls-files", "--cached", "-z"])).split("\0").filter(Boolean);
    } catch {
      staged = [];
    }
    const carriers = [];
    for (const path of staged) {
      if (factCarrierType(path) === null) continue;
      let content = "";
      try {
        content = await runGit(["show", `:${path}`]);
      } catch {
        content = "";
      }
      carriers.push({ path, content });
    }
    if (carriers.length === 0) return { ok: true, issues: [] };
    return checkFactCarrierIdentity(carriers);
  }


  async function executeRegisterGovernedProject(args, exec) {
    const cwd = exec?.agent?.session?.header?.cwd;
    const target = typeof args?.path === "string" && args.path.length > 0 ? args.path : cwd;
    if (typeof target !== "string" || target.length === 0) {
      return envelope("register-governed-project", "invalid_request", {
        result: null,
        scope: { requested: null, completed: [], not_completed: ["project path"] },
        sources: [],
        gaps: ["no project path available: supply `path` or run inside the project directory"],
        verification: { checks: [], passed: false },
        follow_up: []
      });
    }
    const consent = await requestConsent(deps, { action: "register", projectId: args?.id, projectPath: target, agent: exec?.agent, signal: exec?.signal });
    if (consent.granted !== true) {
      return envelope("register-governed-project", "rejected", {
        result: null,
        scope: { requested: target, completed: [], not_completed: ["human-consent", "registration"] },
        sources: [],
        gaps: [`07 §5.6 requires explicit Human intent: ${consent.reason}`],
        verification: { checks: ["human-gate"], passed: false },
        follow_up: ["obtain explicit Human intent, then retry"]
      });
    }
    const result = await registerProjectFromEntry(dshHomePath, {
      id: args?.id,
      path: target,
      name: typeof args?.name === "string" && args.name.length > 0 ? args.name : void 0,
      description: typeof args?.description === "string" && args.description.length > 0 ? args.description : void 0
    });
    if (!result.ok) {
      const outcome = result.unavailable === true ? "unavailable" : "rejected";
      return envelope("register-governed-project", outcome, {
        result: null,
        scope: { requested: target, completed: [], not_completed: ["registration"] },
        sources: [],
        gaps: [`${result.error.code}: ${result.error.message}`],
        verification: { checks: ["preconditions"], passed: false },
        follow_up: ["resolve the reported precondition, then retry; do not claim the project is governed"]
      });
    }
    return envelope("register-governed-project", "completed", {
      result: result.value,
      scope: { requested: target, completed: result.value.changed ? ["registration", "read-back"] : ["registration-check"], not_completed: [] },
      sources: sources({ kind: "registration", path: result.value.registration.path, fingerprint: result.value.registration.fingerprint }),
      gaps: [],
      verification: { checks: ["preconditions", "git-root", "atomic-write", "read-back"], passed: true },
      follow_up: result.value.changed ? ["resolve-governance-scope"] : []
    });
  }

  async function executeUnregisterGovernedProject(args, exec) {
    const cwd = exec?.agent?.session?.header?.cwd;
    const target = typeof args?.path === "string" && args.path.length > 0 ? args.path : cwd;
    if (typeof args?.id !== "string" || args.id.length === 0 || typeof target !== "string" || target.length === 0) {
      return envelope("unregister-governed-project", "invalid_request", {
        result: null,
        scope: { requested: target ?? null, completed: [], not_completed: ["id", "project path"] },
        sources: [],
        gaps: ["unregister requires both `id` and a resolvable project path"],
        verification: { checks: [], passed: false },
        follow_up: []
      });
    }
    const preconditions = await evaluateRegistrationEntry(dshHomePath);
    if (!preconditions.ok) {
      return envelope("unregister-governed-project", "unavailable", {
        result: null,
        scope: { requested: target, completed: [], not_completed: ["unregistration"] },
        sources: [],
        gaps: [`${preconditions.error.code}: ${preconditions.error.message}`],
        verification: { checks: ["preconditions"], passed: false },
        follow_up: ["resolve the reported precondition, then retry"]
      });
    }
    const consent = await requestConsent(deps, { action: "unregister", projectId: args.id, projectPath: target, agent: exec?.agent, signal: exec?.signal });
    if (consent.granted !== true) {
      return envelope("unregister-governed-project", "rejected", {
        result: null,
        scope: { requested: target, completed: [], not_completed: ["human-consent", "unregistration"] },
        sources: [],
        gaps: [`07 §5.6 requires explicit Human intent: ${consent.reason}`],
        verification: { checks: ["human-gate"], passed: false },
        follow_up: ["obtain explicit Human intent, then retry"]
      });
    }
    const result = await unregisterProject(dshHomePath, {
      id: args.id,
      path: target,
      nextDefaultProjectId: typeof args?.next_default_project_id === "string" ? args.next_default_project_id : void 0
    });
    if (!result.ok) {
      return envelope("unregister-governed-project", "rejected", {
        result: null,
        scope: { requested: target, completed: [], not_completed: ["unregistration"] },
        sources: [],
        gaps: [`${result.error.code}: ${result.error.message}`],
        verification: { checks: ["preconditions", "git-root"], passed: false },
        follow_up: ["confirm the id and path, then retry"]
      });
    }
    return envelope("unregister-governed-project", "completed", {
      result: { removed: args.id, hook: result.value.hook?.state ?? null, fact_source_preserved: result.value.factSourcePreserved },
      scope: { requested: target, completed: ["hook-removal", "unregistration", "read-back"], not_completed: [] },
      sources: sources({ kind: "registration", path: "ldvh/governed-projects.yaml", fingerprint: result.value.registration?.fingerprint ?? null }),
      gaps: [],
      verification: { checks: ["preconditions", "git-root", "atomic-write", "read-back"], passed: true },
      follow_up: []
    });
  }


  async function executeSessionSignature(_args, exec) {
    const viaHost = await currentRouteValues(deps.sessionPersistence?.(), exec?.agent);
    const codex = exec?.agent?.session?.header?.host === "codex";
    const viaShell = codex
      ? { ok: false, reason: "the Git Hook verifies the same Codex transcript from its own shell" }
      : await currentRouteValuesFromShellEnvironment();
    const projectChannel = (r) => (r?.ok === true
      ? {
          ok: true,
          provider: r.value.provider,
          model: r.value.model,
          event_type: r.value.eventType ?? null,
          seq: Number.isInteger(r.value.seq) ? r.value.seq : null,
        }
      : { ok: false, unavailable: r?.reason ?? "unavailable" });
    const host = projectChannel(viaHost);
    const shell = projectChannel(viaShell);
    const preferred = viaShell?.ok === true ? viaShell : (viaHost?.ok === true ? viaHost : null);
    let agreement = "not-comparable";
    if (viaHost?.ok === true && viaShell?.ok === true) {
      agreement = (viaHost.value.provider === viaShell.value.provider && viaHost.value.model === viaShell.value.model)
        ? "SAME"
        : "DIFFERENT";
    }
    const trailers = preferred !== null
      ? [`LDVH-Provider: ${preferred.value.provider}`, `LDVH-Model: ${preferred.value.model}`]
      : [];
    const bothUnavailable = preferred === null;
    const gaps = [];
    if (!host.ok) gaps.push(`host_channel unavailable: ${host.unavailable}`);
    if (!shell.ok && !codex) gaps.push(`shell_channel unavailable: ${shell.unavailable}`);
    if (agreement === "DIFFERENT") {
      gaps.push(`channels disagree: host=${host.provider}/${host.model} vs shell=${shell.provider}/${shell.model}`);
    }
    const outcome = bothUnavailable ? "unavailable" : (gaps.length > 0 ? "partial" : "completed");
    return envelope("session-signature", outcome, {
      result: {
        rule: codex ? CODEX_ROUTE_SELECTION_RULE : ROUTE_SELECTION_RULE,
        provider: preferred?.value?.provider ?? null,
        model: preferred?.value?.model ?? null,
        event_type: preferred?.value?.eventType ?? null,
        seq: Number.isInteger(preferred?.value?.seq) ? preferred.value.seq : null,
        source_channel: viaShell?.ok === true ? "shell_channel" : (viaHost?.ok === true ? "host_channel" : null),
        host_channel: host,
        shell_channel: shell,
        channels_agree: agreement,
        trailers,
        usage: trailers.length > 0
          ? `Copy these two lines verbatim into the commit message footer (from ${viaShell?.ok === true ? "shell_channel — the channel the Git Gate reads" : "host_channel"}):\n${trailers.join("\n")}\n${codex
            ? "Use the current Codex turn’s signature for each commit."
            : "Do not guess from the top of the session log; the authoritative route is the LAST routing event."}`
          : "No authoritative signature is available from either channel; do not fill the commit trailers by guessing.",
      },
      scope: { requested: null, completed: bothUnavailable ? [] : ["session-route"], not_completed: bothUnavailable ? ["session-route"] : [] },
      sources: [],
      gaps,
      verification: { checks: ["route-from-host", "route-from-shell"], passed: preferred !== null && agreement !== "DIFFERENT" },
      follow_up: [],
    });
  }

  const handlers = {
    "resolve-governance-scope": executeResolveGovernanceScope,
    "discover-ldvh-capabilities": executeDiscoverCapabilities,
    "precheck-git-commit": executePrecheckGitCommit,
    "review-receipt": (args, exec) => executeReviewReceipt(args, exec, deps),
    "session-signature": executeSessionSignature,
    "register-governed-project": executeRegisterGovernedProject,
    "unregister-governed-project": executeUnregisterGovernedProject
  };

  return { handlers, OPERATIONS };
}

export function toolDescriptor(operationKey, operation, handler) {
  return defineTool({
    name: operation.toolName,
    description: operation.summary,
    parameters: toParameterSpec(parameterSchemaFor(operationKey)),
    ...operation.awaitsHumanDecision === true ? {} : { timeoutMs: 30000 },
    async execute(args, exec) {
      try {
        const result = await handler(args, exec);
        return { envelope: result };
      } catch (error) {
        return {
          envelope: envelope(operationKey, "execution_error", {
            result: null,
            scope: { requested: null, completed: [], not_completed: [operationKey] },
            sources: [],
            gaps: [String(error?.message ?? error)],
            verification: { checks: [], passed: false },
            follow_up: []
          })
        };
      }
    },
    output: {
      schema: OUTPUT_SCHEMA,
      render: (args, value) => renderEnvelope(operationKey, value)
    }
  });
}

async function parseOperationDeclarations(projectRoot, workspaceRoot) {
  if (typeof projectRoot === "string" && projectRoot.length > 0) {
    const scan = await scanSpecCandidates(projectRoot, workspaceRoot);
    if (scan.ok) {
      const merged = new Map();
      const reasons = [];
      for (const member of scan.members) {
        const rows = parseDeclarationTable(member.markdownText, (headingPath) => resolveHeadingPath(member.markdownText, headingPath).ok);
        if (rows.size === 0) {
          if (rows.reason !== undefined) reasons.push(`${member.repoPath}: ${rows.reason}`);
          continue;
        }
        const sourceKey = member.identity?.responsibilityKey ?? member.repoPath;
        for (const [operationKey, row] of rows) {
          if (merged.has(operationKey)) {
            merged.get(operationKey).anchor_errors.push(`duplicate declaration also found in ${member.repoPath}`);
            continue;
          }
          merged.set(operationKey, { ...row, source: sourceKey, source_path: member.repoPath });
        }
      }
      if (merged.size > 0) return merged;
    }
  }
  const bundle = await loadOperationDeclarationsBundle();
  return bundle.declarations;
}

export function registerLdvhTools(ctx, deps) {
  const { handlers } = makeExecute({ ...deps, agentCtx: ctx });
  const disposers = [];
  for (const [operationKey, operation] of Object.entries(OPERATIONS)) {
    const handler = handlers[operationKey];
    disposers.push(ctx.tools.register(toolDescriptor(operationKey, operation, handler)));
  }
  disposers.push(registerReportTools(ctx, deps));
  disposers.push(registerResearchConsultTools(ctx, deps));
  disposers.push(registerIntentTools(ctx, deps));
  disposers.push(registerIntentTraceTools(ctx, deps));
  disposers.push(registerPitfallTools(ctx, deps));
  disposers.push(registerNormTools(ctx, deps));
  disposers.push(registerGoalTools(ctx, deps));
  disposers.push(ctx.tools.register(defineTool({
    name: REVIEW_ASK_OPERATION.toolName,
    description: REVIEW_ASK_OPERATION.summary,
    parameters: toParameterSpec(reviewAskParameterSchema()),
    ...(REVIEW_ASK_OPERATION.awaitsHumanDecision === true ? {} : { timeoutMs: 30000 }),
    async execute(args, exec) {
      try {
        return { envelope: JSON.parse(JSON.stringify(await executeReviewAsk(args, exec, {
          hostSeams: deps.hostSeams,
          dshHomePath: deps.dshHomePath,
          getReviewAskSettings: deps.getReviewAskSettings,
          readCurrentTurnText: deps.readCurrentTurnText,
        }))) };
      } catch (error) {
        return {
          envelope: {
            operation_key: "review-ask",
            outcome: "execution_error",
            result: null,
            scope: { requested: args?.point ?? null, completed: [], not_completed: [args?.point ?? "review-ask"] },
            sources: [],
            gaps: [String(error?.message ?? error)],
            verification: { checks: [], passed: false },
            follow_up: []
          }
        };
      }
    },
    output: { schema: OUTPUT_SCHEMA, render: (args, value) => renderEnvelope("review-ask", value) }
  })));
  return () => {
    for (const dispose of disposers) {
      try { dispose(); } catch {   }
    }
  };
}

const OUTPUT_SCHEMA = { type: "object", additionalProperties: true };

function parameterSchemaFor(operationKey) {
  switch (operationKey) {
    case "resolve-governance-scope":
      return { type: "object", properties: {}, additionalProperties: false };
    case "register-governed-project":
      return {
        type: "object",
        properties: {
          id: { type: "string", description: "Project id to register under (required; unique among registered projects)" },
          path: { type: "string", description: "Absolute Git root to register; omit to use the session working directory (07 §5.4)" },
          name: { type: "string", description: "Optional display name" },
          description: { type: "string", description: "Optional purpose description" }
        },
        required: ["id"],
        additionalProperties: false
      };
    case "unregister-governed-project":
      return {
        type: "object",
        properties: {
          id: { type: "string", description: "Registered project id to remove" },
          path: { type: "string", description: "Absolute Git root of the project; omit to use the session working directory" },
          next_default_project_id: { type: "string", description: "Required when removing the current default project and others remain (07 §5.7)" }
        },
        required: ["id"],
        additionalProperties: false
      };
    case "discover-ldvh-capabilities":
      return {
        type: "object",
        properties: {
          operation_key: { type: "string", description: "Check a single operation; omit to enumerate all" }
        },
        additionalProperties: false
      };
    case "precheck-git-commit":
      return {
        type: "object",
        properties: {
          message: { type: "string", description: "The full candidate commit message text (09 §5.3); the handler refuses an absent or empty message with invalid_request" },
          review_receipt: reviewReceiptSchema,
        },
        additionalProperties: false
      };
    case "review-receipt":
      return reviewReceiptParameterSchema;
    default:
      return { type: "object", properties: {}, additionalProperties: false };
  }
}

function text(body) {
  return [{ type: "text", text: body }];
}

export function renderEnvelope(operationKey, value) {
  const env = value?.envelope ?? {};
  if (operationKey === "review-receipt") return text(JSON.stringify(env, null, 2));
  const lines = [`LDVH ${env.operation_key ?? operationKey}: ${env.outcome ?? "unknown"}`];
  if (env.result?.mechanical_outcome !== undefined) lines.push(`mechanical_outcome: ${env.result.mechanical_outcome}`);
  if (operationKey === "review-ask" || env.operation_key === "review-ask") {
    const r = env.result ?? {};
    if (r.point !== undefined) lines.push(`point: ${r.point}`);
    if (typeof r.custom_note === "string" && r.custom_note.length > 0) {
      lines.push(`custom_note（Human 自由输入，非答复、不冒充 review/skip，请逐字读）: ${r.custom_note}`);
    }
    if (r.switch_enabled !== undefined) lines.push(`switch_enabled: ${r.switch_enabled}`);
    if (r.asked !== undefined) lines.push(`asked: ${r.asked}`);
    if (r.reused === true) lines.push(`reused: true (同一候选内容已答复过，未重复提问)`);
    if (r.fingerprint !== undefined) lines.push(`fingerprint: ${r.fingerprint}`);
    if (r.point === "research") {
      if (r.human_requested === true) lines.push("human_requested: true");
      if (r.need !== undefined) lines.push(`need: ${r.need}`);
      if (r.internal_found !== undefined) lines.push(`internal_found: ${r.internal_found}（命中 ${r.internal_hit_count ?? 0} 条，弱命中 ${r.internal_weak_hit_count ?? 0} 条）`);
      if (r.internal_source_read !== undefined) lines.push(`internal_source_read: ${r.internal_source_read}`);
      if (Array.isArray(r.internal_hits)) {
        for (const line of r.internal_hits) lines.push(`internal_hit: ${typeof line === "string" ? line : JSON.stringify(line)}`);
      }
      if (r.decision === "research") {
        lines.push(r.human_requested === true
          ? "decision: research — Human 主动要求联网调查（已先内查，免重复请示），由主控亲自执行完整调研工序"
          : "decision: research — Human 已同意本次联网调查，由主控亲自执行完整调研工序");
      } else if (r.decision === "skip") {
        lines.push("decision: skip — Human 选择本次不调查，按现有信息继续推进");
      } else if (r.needs_ask_question === true && typeof r.question === "string") {
        lines.push("decision: null — 待调用宿主 ask_question 向 Human 征询（请原样使用下方 question 与 options）");
        lines.push("needs_ask_question: true");
        lines.push(`question: ${r.question}`);
        if (Array.isArray(r.options) && r.options.length > 0) {
          lines.push(`options: ${r.options.join(" / ")}`);
        }
      } else if (r.asked === false && r.switch_enabled === false) {
        lines.push("decision: null — 第三处开关关闭，本次未提请（这是配置的结果）");
      } else if (r.asked === false && r.internal_found === true) {
        lines.push("decision: null — 内部查找已命中可用候选，按规范不提请联网（先精读内部对象，不足时带 internal_gap 再提请）");
      } else if (r.asked === false) {
        lines.push("decision: null — 第三处未发起提请（原因见下方 gap；不得当成不调查）");
      } else {
        lines.push("decision: null — 第三处未取得明确答复（未决策不是答复，下次仍会问；不得当成不调查）");
      }
    } else if (r.decision === "review") {
      lines.push(`decision: review — Human 已同意安排${r.point === "post-work" ? "复核" : "审核"}`);
    } else if (r.decision === "self-review") {
      lines.push(`decision: self-review — Human 选择主控自己做：主控亲自${r.point === "post-work" ? "自查" : "自审"}一遍，不派代理；须实做并在交付写明核了什么与依据，不得称独立核对结论`);
    } else if (r.decision === "skip") {
      lines.push(`decision: skip — Human 选择直接推进（主控自查仍在）`);
    } else if (r.decision === "silent") {
      lines.push(`decision: silent — 静默执行：未询问，按设置直接安排${r.point === "post-work" ? "复核" : "审查"}（不是 Human 的答复，也不是 skip）`);
      if (typeof r.notice === "string" && r.notice.length > 0) {
        lines.push(`notice（须原样写进本次交付说明）: ${r.notice}`);
      }
    } else if (r.needs_ask_question === true && typeof r.question === "string") {
      lines.push("decision: null — 待调用宿主 ask_question 向 Human 征询（请原样使用下方 question 与 options）");
      lines.push("needs_ask_question: true");
      lines.push(`question: ${r.question}`);
      if (Array.isArray(r.options) && r.options.length > 0) {
        lines.push(`options: ${r.options.join(" / ")}`);
      }
    } else {
      if (r.asked === false && r.switch_enabled === false) {
        lines.push("decision: null — 开关关闭，本次未发起询问（这是配置的结果，不是未决策）");
      } else if (r.asked === false) {
        lines.push("decision: null — 未发起询问（原因见下方 gap；不得当成 skip）");
      } else {
        lines.push("decision: null — 未取得明确答复（未决策不是答复，下次仍会问；不得当成 skip）");
      }
    }
    const basis = r.candidate_basis;
    if (basis !== undefined && basis !== null && typeof basis === "object") {
      if (basis.available === true) {
        const statusText = typeof basis.candidate_status === "string" ? basis.candidate_status : (basis.claims_in_turn_text_count > 0 ? "evidence-present" : "no-evidence");
        lines.push(`candidate_basis（判断依据，不构成裁决；是否已有候选由你判断）: candidate_status=${statusText}；本轮正文 ${basis.turn_text_chars} 字${basis.turn_text_empty === true ? "（**一个字都没写**）" : ""}${basis.truncated === true ? "（已截断，只读到前一段）" : ""}`);
        if (typeof basis.warning === "string" && basis.warning.length > 0) lines.push(`candidate_basis.warning: ${basis.warning}`);
        lines.push(`candidate_basis.claims: ${basis.claims_present === true ? `带了 ${basis.claims_count} 条，其中 ${basis.claims_in_turn_text_count} 条出现在本轮正文里` : "未带 claims"}`);
        if (basis.claims_present === true && Array.isArray(basis.claims_in_turn_text)) {
          basis.claims_in_turn_text.forEach((hit, index) => {
            lines.push(`  claim[${index + 1}]: ${hit === true ? "出现在正文" : "**未出现在正文**"}`);
          });
        }
        if (typeof basis.note === "string" && basis.note.length > 0) lines.push(`candidate_basis.note: ${basis.note}`);
      } else {
        lines.push(`candidate_basis: unavailable — ${typeof basis.reason === "string" ? basis.reason : "取不到本轮正文"}`);
      }
    }
    if (r.review_handoff_status !== undefined) lines.push(`review_handoff_status: ${r.review_handoff_status}`);
    const template = r.review_template;
    if (template !== undefined && template !== null && typeof template === "object") {
      if (typeof template.kind === "string") lines.push(`review_template.kind: ${template.kind}`);
      if (typeof template.prompt === "string" && template.prompt.length > 0) {
        lines.push("review_template.prompt: |");
        for (const line of template.prompt.split("\n")) lines.push(`  ${line}`);
      }
    }
    const selfReviewTemplate = r.self_review_template;
    if (selfReviewTemplate !== undefined && selfReviewTemplate !== null && typeof selfReviewTemplate === "object") {
      if (typeof selfReviewTemplate.kind === "string") lines.push(`self_review_template.kind: ${selfReviewTemplate.kind}`);
      if (typeof selfReviewTemplate.prompt === "string" && selfReviewTemplate.prompt.length > 0) {
        lines.push("self_review_template.prompt（主控按此实做一遍，不派代理）: |");
        for (const line of selfReviewTemplate.prompt.split("\n")) lines.push(`  ${line}`);
      }
    }
    const researchTemplate = r.research_template;
    if (researchTemplate !== undefined && researchTemplate !== null && typeof researchTemplate === "object") {
      if (typeof researchTemplate.kind === "string") lines.push(`research_template.kind: ${researchTemplate.kind}`);
      if (typeof researchTemplate.prompt === "string" && researchTemplate.prompt.length > 0) {
        lines.push("research_template.prompt（主控联网调研执行指引）: |");
        for (const line of researchTemplate.prompt.split("\n")) lines.push(`  ${line}`);
      }
    }
    for (const item of env.scope?.not_completed ?? []) lines.push(`not_completed: ${item}`);
    for (const item of env.follow_up ?? []) lines.push(`follow_up: ${item}`);
    for (const gap of env.gaps ?? []) lines.push(`gap: ${gap}`);
    return [{ type: "text", text: lines.join("\n") }];
  }
  if (operationKey === "session-signature" || env.operation_key === "session-signature") {
    const r = env.result ?? {};
    lines.push(`rule: ${r.rule ?? ""}`);
    lines.push(`authoritative provider: ${r.provider ?? "(unavailable)"}`);
    lines.push(`authoritative model: ${r.model ?? "(unavailable)"}`);
    lines.push(`source_channel: ${r.source_channel ?? "(none)"}`);
    lines.push(`event_type: ${r.event_type ?? "(none)"} seq: ${r.seq ?? "(none)"}`);
    if (r.host_channel !== undefined) {
      const c = r.host_channel;
      lines.push(`host_channel: ${c.unavailable !== undefined ? `unavailable — ${c.unavailable}` : `${c.provider} / ${c.model} (${c.event_type} seq ${c.seq})`}`);
    }
    if (r.shell_channel !== undefined) {
      const c = r.shell_channel;
      lines.push(`shell_channel: ${c.unavailable !== undefined ? `unavailable — ${c.unavailable}` : `${c.provider} / ${c.model} (${c.event_type} seq ${c.seq})`}`);
    }
    lines.push(`channels_agree: ${r.channels_agree ?? "not-comparable"}`);
    if (Array.isArray(r.trailers) && r.trailers.length > 0) {
      lines.push("trailers（逐字抄进提交 message 末两行）:");
      for (const trailer of r.trailers) lines.push(`  ${trailer}`);
    } else {
      lines.push("trailers: (none — 两个通道都取不到权威签名，禁止猜值填 trailer)");
    }
    if (typeof r.usage === "string" && r.usage.length > 0) {
      lines.push("usage（如何拿署名）:");
      for (const line of r.usage.split("\n")) lines.push(`  ${line}`);
    }
    if (env.verification !== undefined) lines.push(`verification.passed: ${env.verification.passed === true}`);
  }
  if (operationKey === "precheck-git-commit") {
    if (env.result?.review_receipt !== undefined) lines.push(`review_receipt: ${JSON.stringify(env.result.review_receipt)}`);
    if (env.result?.mechanical_outcome === "passed") {
      if (typeof env.result.snapshot_identity === "string") lines.push(`snapshot_identity: ${env.result.snapshot_identity}`);
      if (typeof env.result.source_fingerprint === "string") lines.push(`source_fingerprint: ${env.result.source_fingerprint} (protocol tag, not a source-code fingerprint)`);
    }
    for (const item of env.scope?.not_completed ?? []) lines.push(`not_completed: ${item}`);
    for (const item of env.follow_up ?? []) lines.push(`follow_up: ${item}`);
  }
  if (operationKey === "discover-ldvh-capabilities") {
    const ops = Array.isArray(env.result?.operations) ? env.result.operations : [];
    lines.push(`operations: ${ops.length}`);
    for (const op of ops) {
      const decl = op?.declaration;
      const anchor = decl?.source_path ?? decl?.source ?? "(no declaration)";
      lines.push(`- ${op?.operation_key ?? "(?)"} [${op?.availability ?? "?"}] — ${op?.summary ?? ""} (${anchor})`);
      if (op?.availability_detail) lines.push(`    detail: ${op.availability_detail}`);
      if (Array.isArray(op?.pending_inputs) && op.pending_inputs.length > 0) {
        lines.push(`    pending_inputs: ${op.pending_inputs.join(", ")}`);
      }
    }
    for (const diag of env.result?.undeclared_or_unresolvable ?? []) {
      lines.push(`undeclared: ${diag?.operation_key ?? "(?)"} — ${diag?.reason ?? ""}`);
    }
    for (const gap of env.gaps ?? []) lines.push(`gap: ${gap}`);
    for (const item of env.follow_up ?? []) lines.push(`follow_up: ${item}`);
  }
  if (Array.isArray(env.result?.candidates)) {
    lines.push(`${env.result.candidates.length} candidate(s) at ${env.result.layer}`);
    for (const candidate of env.result.candidates) {
      if (candidate === null || typeof candidate !== "object") continue;
      const key = candidate.responsibility_key ?? "(no key)";
      const title = candidate.title ?? "(no title)";
      const identity = [candidate.carrier_kind, candidate.spec_id, candidate.canonical_path].filter((value) => typeof value === "string" && value.length > 0);
      lines.push(`- ${key} — ${title}${identity.length > 0 ? ` (${identity.join("; ")})` : ""}`);
    }
  }
  if (env.result?.state !== undefined) lines.push(`state: ${env.result.state}`);
  for (const issue of env.result?.issues ?? []) {
    const rule = issue?.rule ?? "issue";
    const message = issue?.message ?? (typeof issue === "string" ? issue : JSON.stringify(issue));
    lines.push(`issue: ${rule} — ${message}`);
  }
  for (const gap of env.gaps ?? []) lines.push(`gap: ${typeof gap === "string" ? gap : JSON.stringify(gap)}`);
  if (env.result !== null && typeof env.result === "object" && Array.isArray(env.result.steps)) {
    for (const step of env.result.steps) {
      lines.push(`${step.ok === true ? "ok" : "FAILED"}: ${step.name}${step.detail ? ` — ${step.detail}` : ""}`);
    }
    lines.push(`verdict: ${env.result.verdict}`);
    for (const item of env.result.cleanup ?? []) {
      lines.push(`cleanup: ${item.kind} ${JSON.stringify(item.request ?? item.sessionId)}`);
    }
  }
  if (env.result !== null && typeof env.result === "object" && env.result.settings !== undefined) {
    const st = env.result.settings ?? {};
    lines.push(`agent assistance enabled: ${st.enabled === true}`);
    lines.push(`experience accumulation: ${st.experienceAccumulation === true}`);
    lines.push(`trigger: ${env.result.trigger}`);
    lines.push(`running: ${env.result.running === true}${env.result.runningReason ? ` (${env.result.runningReason})` : ""}`);
    lines.push(`verdict: ${env.result.verdict}`);
  }
  if (env.result !== null && typeof env.result === "object" && env.result.checked !== undefined && env.result.library_dir !== undefined) {
    lines.push(`checked: ${env.result.checked} module(s) under ${env.result.library_dir}`);
    lines.push(`process_start_ms: ${env.result.process_start_ms}`);
    const stale = Array.isArray(env.result.stale) ? env.result.stale : [];
    lines.push(`stale: ${stale.length}`);
    for (const entry of stale) {
      const name = String(entry?.file ?? "(unknown)").split("/").pop();
      const when = entry?.mtime_ms === undefined ? "?" : new Date(entry.mtime_ms).toISOString();
      lines.push(`  · ${name} mtime=${when}`);
    }
    const unreadable = Array.isArray(env.result.unreadable) ? env.result.unreadable : [];
    lines.push(`unreadable: ${unreadable.length}`);
    for (const file of unreadable) lines.push(`  ! ${file}`);
    if (env.result.informational?.effect !== undefined) lines.push(`effect: ${env.result.informational.effect}`);
    if (env.result.informational?.caveat !== undefined) lines.push(`caveat: ${env.result.informational.caveat}`);
  }
  return text(lines.join("\n"));
}

export { OPERATIONS, makeExecute, resolveSpecSourceRoot };
