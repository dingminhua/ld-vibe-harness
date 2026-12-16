
import { askTextDenial, pitfallCreateAskDenial, validateAskText } from "./ask-text-guard.js";

const CONSENT_QUESTION_ID = "ldvh-registration-consent";
const CONSENT_AFFIRMATIVE_LABEL = "确认";

function selectedLabelOf(entry) {
  if (entry === null || entry === undefined) return null;
  const raw = entry.selected ?? entry.answer ?? null;
  if (Array.isArray(raw)) return raw.length === 1 ? raw[0] : null;
  return raw;
}

function customTextOf(entry) {
  if (entry === null || entry === undefined) return null;
  const raw = entry.custom;
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  return text.length > 0 ? text : null;
}

const INTENT_CONSENT_QUESTION_ID = "ldvh-intent-consent";
const INTENT_CONSENT_LABEL = "确认";

const NORM_CONSENT_QUESTION_ID = "ldvh-norm-consent";
const NORM_CONSENT_LABEL = "确认";

const GOAL_CONSENT_QUESTION_ID = "ldvh-goal-consent";
const GOAL_CONSENT_LABEL = "确认";

const LATEST_JUDGEMENT = new Map();

export function recordJudgementForGuard(cwd, state) {
  if (typeof cwd !== "string" || cwd.length === 0) return;
  if (state === "governed" || state === "not_governed" || state === "unavailable") {
    LATEST_JUDGEMENT.set(cwd, state);
  }
}

export function judgementForGuard(cwd) {
  return LATEST_JUDGEMENT.get(cwd);
}

const OBSERVED_VERSIONS = new Map();

function targetKeyOf(target) {
  if (target === null || target === undefined) return null;
  if (typeof target.targetKey === "string" && target.targetKey.length > 0) return `key:${target.targetKey}`;
  if (typeof target.displayPath === "string" && target.displayPath.length > 0) return `path:${target.displayPath}`;
  return null;
}

export function recordObservation(ctx, { target, version }) {
  const key = targetKeyOf(target);
  if (key === null) return false;
  if (version === undefined || version === null) return false;
  OBSERVED_VERSIONS.set(key, version);
  if (typeof ctx?.emit === "function") {
    try {
      ctx.emit("fs/observed", target, { kind: "present", version }, undefined);
    } catch {
    }
  }
  return true;
}

export function observedVersionFor(target) {
  const key = targetKeyOf(target);
  return key === null ? undefined : OBSERVED_VERSIONS.get(key);
}

export function resetObservations() {
  OBSERVED_VERSIONS.clear();
}

export function createHostSeams() {
  const consumed = Object.create(null);
  const mark = (key, detail) => { consumed[key] = { consumed: true, ...detail }; };
  let questionContext = null;
  let questionGeneration = 0;
  let usedQuestionService = null;
  const TEXT_FALLBACK_SESSION_TTL_MS = 15 * 60 * 1000;
  const TEXT_FALLBACK_MAX_SESSIONS = 128;
  const textFallbackSessions = new Map();

  function pruneTextFallbackSessions(now = Date.now()) {
    for (const [key, expiresAt] of textFallbackSessions.entries()) {
      if (!Number.isFinite(expiresAt) || expiresAt <= now) {
        textFallbackSessions.delete(key);
      }
    }
    while (textFallbackSessions.size >= TEXT_FALLBACK_MAX_SESSIONS) {
      const oldestKey = textFallbackSessions.keys().next().value;
      if (oldestKey === undefined) break;
      textFallbackSessions.delete(oldestKey);
    }
  }

  function markTextFallbackSession(sessionKey) {
    if (typeof sessionKey !== "string" || sessionKey.length === 0) return;
    const now = Date.now();
    pruneTextFallbackSessions(now);
    textFallbackSessions.set(sessionKey, now + TEXT_FALLBACK_SESSION_TTL_MS);
  }

  function hasActiveTextFallbackSession(sessionKey) {
    if (typeof sessionKey !== "string" || sessionKey.length === 0) return false;
    const expiresAt = textFallbackSessions.get(sessionKey);
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      textFallbackSessions.delete(sessionKey);
      return false;
    }
    return true;
  }

  function isDelegatedSession(agent) {
    const header = agent?.session?.header;
    if (!header || typeof header !== "object") return false;
    if (header.origin === "subagent") return true;
    const parentSession = header.parentSession;
    if (typeof parentSession !== "string" || parentSession.trim().length === 0) return false;
    return !(header.isSeeded === true && header.delegationDepth === 0);
  }

  function consentSessionKey(agent) {
    const header = agent?.session?.header;
    const id = header?.sessionId ?? header?.id ?? agent?.session?.id;
    if (typeof id === "string" && id.trim().length > 0) return `session:${id.trim()}`;
    const cwd = header?.cwd;
    if (typeof cwd === "string" && cwd.trim().length > 0) return `cwd:${cwd.trim()}`;
    return null;
  }

  function currentUserQuestions() {
    try {
      const service = questionContext?.get("userQuestions");
      const usable = typeof service?.ask === "function";
      return usable ? service : null;
    } catch {
      return null;
    }
  }

  function questionServiceIdentity(service) {
    try {
      const original = service?.[Symbol.for("cordis.original")] ?? service;
      return original !== null && (typeof original === "object" || typeof original === "function") ? original : null;
    } catch {
      return null;
    }
  }

  function installToolsGuard(ctx, { dshHomePath } = {}) {
    const tools = ctx.get("tools");
    if (tools === undefined || typeof tools.guard !== "function") {
      return { consumed: false, detail: "ctx.tools.guard is unavailable in this composition" };
    }
    const dispose = tools.guard((execution) => {
      const name = execution?.name;
      if (typeof name !== "string") return;
      if (name === "ask_user_question") {
        const cwd = execution?.agent?.session?.header?.cwd;
        if (typeof cwd === "string" && cwd.length > 0 && LATEST_JUDGEMENT.get(cwd) === "not_governed") {
          return;
        }
        return askTextDenial(execution.arguments) ?? pitfallCreateAskDenial(execution.arguments);
      }
      if (!name.startsWith("ldvh_")) return;
      if (!WRITE_SHAPED_OPERATIONS.has(name)) return;
      const cwd = execution?.agent?.session?.header?.cwd;
      if (typeof cwd !== "string" || cwd.length === 0) return;
      const judgement = LATEST_JUDGEMENT.get(cwd);
      if (judgement === "unavailable") {
        return `LDVH governance state is unavailable for ${cwd}: write-shaped LDVH operations are refused (07 §7 / 08 §6 fail-closed)`;
      }
    });
    mark("ctx.tools.guard", { detail: "monotonic guard over write-shaped ldvh_ tools (deny by returning a reason string)" });
    return { consumed: true, dispose };
  }

  function installInvariants(ctx, { dshHomePath }) {
    const invariants = ctx.get("invariants");
    if (invariants === undefined || typeof invariants.register !== "function") {
      return { consumed: false, detail: "ctx.invariants.register is unavailable in this composition" };
    }
    const dispose = invariants.register("dsh-ldvh", async (_ictx, fail) => {
      const { evaluateRegistrationEntry } = await import("./governed-projects.js");
      const result = await evaluateRegistrationEntry(dshHomePath);
      if (result.ok) return;
      if (result.error.code === "registration_schema_invalid") {
        fail(`${result.error.code}: ${result.error.message}`);
      }
    });
    mark("ctx.invariants.register", { detail: "install-time assertion: registration carrier satisfies the v5 schema" });
    return { consumed: true, dispose };
  }

  function installFsObservation(ctx) {
    if (typeof ctx.on !== "function") {
      return { consumed: false, detail: "event listening (ctx.on) is unavailable in this composition" };
    }
    const disposers = [];
    disposers.push(ctx.on("fs/observed", (target, observation) => {
      seams.observations += 1;
      const key = targetKeyOf(target);
      if (key === null) return;
      if (observation?.kind === "present") OBSERVED_VERSIONS.set(key, observation.version);
      else if (observation?.kind === "absent") OBSERVED_VERSIONS.delete(key);
    }));
    const writeIntent = (target, actor, next) => {
      const key = targetKeyOf(target);
      if (key === null) return next();
      const version = OBSERVED_VERSIONS.get(key);
      if (version === undefined) return next();
      return { kind: "replaceIfVersion", version };
    };
    disposers.push(ctx.on("fs/write-intent", writeIntent));
    disposers.push(ctx.on("fs/edit-intent", writeIntent));
    const fs = typeof ctx.get === "function" ? ctx.get("fs") : undefined;
    seams.fs = fs ?? null;
    mark("fs/observed", {
      detail: fs === undefined
        ? "listeners mounted, but the fs service is unavailable so LDVH cannot obtain a real version — observations cannot be recorded"
        : "read half binds the fs service (real FsVersion via stat) and records observations; write half mounts fs/write-intent + fs/edit-intent version guards",
      ...(fs === undefined ? { consumed: false, partial: true } : {})
    });
    return {
      consumed: fs !== undefined,
      ...(fs === undefined ? { partial: true } : {}),
      dispose: () => { for (const d of disposers) { try { d(); } catch {   } } }
    };
  }

  function installUserQuestions(ctx) {
    const userQuestions = ctx.get("userQuestions");
    const usable = userQuestions !== undefined
      && typeof userQuestions.ask === "function";
    if (!usable) {
      return { consumed: false, detail: "ctx.userQuestions.ask is unavailable in this composition" };
    }
    return { consumed: false, available: true, detail: "userQuestions service is available; actual use is tracked when a request is sent" };
  }

  async function resolveInteractiveOrTextConsent({
    questionPayload,
    questionId,
    affirmativeLabel,
    noAnswererReason,
    rejectPrefix,
    failPrefix,
    humanConfirmed = false,
    agent,
    signal,
  }) {
    if (isDelegatedSession(agent)) {
      return { granted: false, reason: "subagent sessions cannot pass Human Gate confirmation" };
    }
    const confirmedByChat = humanConfirmed === true || agent?.session?.header?.explicitHumanConfirmed === true;
    const sessionKey = consentSessionKey(agent);
    const ask = seams.ask;
    if (typeof ask !== "function") {
      markTextFallbackSession(sessionKey);
      if (confirmedByChat) {
        return { granted: true, answer: "chat_text_confirmed" };
      }
      return {
        granted: false,
        fallback_available: true,
        reason: `${noAnswererReason}；若当前处于侧边聊天等无交互弹窗会话，请先在对话正文完整呈报上述内容，取得 Human 明确文字同意后携带 human_confirmed=true 重试`,
      };
    }
    if (hasActiveTextFallbackSession(sessionKey) && confirmedByChat) {
      markTextFallbackSession(sessionKey);
      return { granted: true, answer: "chat_text_confirmed" };
    }
    try {
      const answer = await ask({
        ...questionPayload,
        ...(signal === undefined ? {} : { signal }),
      }, agent);
      const answers = Array.isArray(answer?.answers) ? answer.answers : [];
      const entry = answers.find((a) => a?.id === questionId) ?? null;
      const selected = selectedLabelOf(entry);
      const customNote = customTextOf(entry);
      if (selected === affirmativeLabel) {
        if (sessionKey) textFallbackSessions.delete(sessionKey);
        return { granted: true, answer: selected, ...(customNote === null ? {} : { custom_note: customNote }) };
      }
      if (selected === "取消" || answer?.cancelled === true || answer?.dismissed === true || customNote !== null) {
        if (sessionKey) textFallbackSessions.delete(sessionKey);
        return {
          granted: false,
          ...(customNote === null ? {} : { custom_note: customNote }),
          reason: `${rejectPrefix} (answer: ${JSON.stringify(selected ?? null)})${customNote === null ? "" : "；Human 另写了自由文本（见 custom_note），不作为授权"}`,
        };
      }
      if (selected === null) {
        markTextFallbackSession(sessionKey);
        if (confirmedByChat) {
          return { granted: true, answer: "chat_text_confirmed" };
        }
        return {
          granted: false,
          fallback_available: true,
          reason: `${rejectPrefix} (answer: null)；若当前处于侧边聊天等无法弹出交互卡片的会话，请先在对话正文完整呈报上述内容，取得 Human 明确文字同意后携带 human_confirmed=true 重试`,
        };
      }
      if (sessionKey) textFallbackSessions.delete(sessionKey);
      return {
        granted: false,
        reason: `${rejectPrefix} (answer: ${JSON.stringify(selected)})`,
      };
    } catch (error) {
      const errMsg = String(error?.message ?? error);
      if (errMsg.includes("LDVH ask-text guard") || signal?.aborted === true) {
        return { granted: false, reason: `${failPrefix}: ${errMsg}` };
      }
      markTextFallbackSession(sessionKey);
      if (confirmedByChat) {
        return { granted: true, answer: "chat_text_confirmed" };
      }
      return {
        granted: false,
        fallback_available: true,
        reason: `${failPrefix}: ${errMsg}；若当前处于侧边聊天等无法弹出交互卡片的会话，请先在对话正文完整呈报上述内容，取得 Human 明确文字同意后携带 human_confirmed=true 重试`,
      };
    }
  }

  async function requestRegistrationConsent({ action, projectId, projectPath, humanConfirmed = false, agent, signal }) {
    const actionLabel = action === "unregister" ? "取消项目管辖" : "登记受管辖项目";
    return resolveInteractiveOrTextConsent({
      questionPayload: {
        questions: [{
          id: CONSENT_QUESTION_ID,
          header: "LDVH 管辖登记",
          question: `LDVH Human Gate - 是否${actionLabel}：${projectId ?? ""}（${projectPath}）？`,
          options: [
            { label: CONSENT_AFFIRMATIVE_LABEL, description: "执行本次登记变更" },
            { label: "取消", description: "不执行，保持现状" }
          ]
        }],
      },
      questionId: CONSENT_QUESTION_ID,
      affirmativeLabel: CONSENT_AFFIRMATIVE_LABEL,
      noAnswererReason: "no human-answerer entry is available; 07 §5.6 requires explicit intent, so consent cannot be assumed",
      rejectPrefix: "human did not affirmatively confirm",
      failPrefix: "consent request failed",
      humanConfirmed,
      agent,
      signal,
    });
  }

  async function requestIntentConsent({ action, objectTitle, summary, humanConfirmed = false, agent, signal }) {
    const verb = action === "terminal" ? "转入终态" : "创建";
    const report = typeof summary === "string" && summary.trim().length > 0
      ? summary.trim()
      : null;
    if (report === null) {
      return { granted: false, reason: "20 §16 requires the 呈报内容 (the elements the Human judges) to be presented before the question; none was supplied, so no question was asked" };
    }
    const titlePart = typeof objectTitle === "string" && objectTitle.trim().length > 0 ? objectTitle.trim() : "未命名对象";
    const questionText = action === "terminal"
      ? `LDVH Human Gate - 是否终结 Intent：${titlePart}？`
      : `LDVH Human Gate - 是否创建 Intent：${titlePart}？`;
    return resolveInteractiveOrTextConsent({
      questionPayload: {
        questions: [{
          id: INTENT_CONSENT_QUESTION_ID,
          header: "Intent 授权",
          question: questionText,
          options: [
            { label: INTENT_CONSENT_LABEL, description: `确认${verb}该 Intent 对象` },
            { label: "取消", description: "不执行本次写入，保持现状" }
          ]
        }],
      },
      questionId: INTENT_CONSENT_QUESTION_ID,
      affirmativeLabel: INTENT_CONSENT_LABEL,
      noAnswererReason: "no human-answerer entry is available; 20 §16 requires an explicit Human confirmation, so consent cannot be assumed",
      rejectPrefix: `human did not confirm the Intent ${verb}`,
      failPrefix: "intent consent request failed",
      humanConfirmed,
      agent,
      signal,
    });
  }

  async function requestNormConsent({ action, objectTitle, summary, humanConfirmed = false, agent, signal }) {
    const verb = action === "retire" ? "转入终态" : (action === "update" ? "修改" : "创建");
    const report = typeof summary === "string" && summary.trim().length > 0
      ? summary.trim()
      : null;
    if (report === null) {
      return { granted: false, reason: "23 §15 requires the 呈报内容 (the elements the Human judges) to be presented before the question; none was supplied, so no question was asked" };
    }
    const titlePart = typeof objectTitle === "string" && objectTitle.trim().length > 0 ? objectTitle.trim() : "未命名对象";
    const questionText = action === "retire"
      ? `LDVH Human Gate - 是否退役 Norm：${titlePart}？`
      : (action === "update"
        ? `LDVH Human Gate - 是否修改 Norm：${titlePart}？`
        : `LDVH Human Gate - 是否创建 Norm：${titlePart}？`);
    return resolveInteractiveOrTextConsent({
      questionPayload: {
        questions: [{
          id: NORM_CONSENT_QUESTION_ID,
          header: "Norm 授权",
          question: questionText,
          options: [
            { label: NORM_CONSENT_LABEL, description: `确认${verb}该 Norm 对象` },
            { label: "取消", description: "不执行本次写入，保持现状" }
          ]
        }],
      },
      questionId: NORM_CONSENT_QUESTION_ID,
      affirmativeLabel: NORM_CONSENT_LABEL,
      noAnswererReason: "no human-answerer entry is available; 23 §15 requires an explicit Human confirmation, so consent cannot be assumed",
      rejectPrefix: `human did not confirm the Norm ${verb}`,
      failPrefix: "norm consent request failed",
      humanConfirmed,
      agent,
      signal,
    });
  }

  async function requestGoalConsent({ action, objectTitle, summary, humanConfirmed = false, agent, signal }) {
    const verb = action === "create" ? "创建" : "修订";
    const report = typeof summary === "string" && summary.trim().length > 0 ? summary.trim() : null;
    if (report === null) {
      return { granted: false, reason: "Goal 变更需要写明呈报依据后才可请示 Human 确认" };
    }
    const titlePart = typeof objectTitle === "string" && objectTitle.trim().length > 0 ? objectTitle.trim() : "项目目标";
    return resolveInteractiveOrTextConsent({
      questionPayload: {
        questions: [{
          id: GOAL_CONSENT_QUESTION_ID,
          header: "Goal 授权",
          question: `LDVH Human Gate - 是否${verb} Goal：${titlePart}？`,
          options: [
            { label: GOAL_CONSENT_LABEL, description: `确认${verb}项目 Goal` },
            { label: "取消", description: "不执行本次写入，保持现状" }
          ]
        }],
      },
      questionId: GOAL_CONSENT_QUESTION_ID,
      affirmativeLabel: GOAL_CONSENT_LABEL,
      noAnswererReason: "no human-answerer entry is available; modifying Goal requires explicit Human confirmation",
      rejectPrefix: `human did not confirm Goal ${verb}`,
      failPrefix: "goal consent request failed",
      humanConfirmed,
      agent,
      signal,
    });
  }

  const seams = {
    observations: 0,
    consumed,
    get ask() {
      const service = currentUserQuestions();
      if (service === null || typeof service.ask !== "function") return null;
      return (request, agent) => {
        const textCheck = validateAskText(request);
        if (!textCheck.ok) {
          throw new Error(`LDVH ask-text guard (service seam) refused the request: ${textCheck.reason}`);
        }
        const result = service.ask(agent === undefined ? request : { ...request, agent });
        try {
          const identity = questionServiceIdentity(service);
          usedQuestionService = identity === null ? null : new WeakRef(identity);
        } catch {
          usedQuestionService = null;
        }
        return result;
      };
    },
    get humanGateAvailable() { return currentUserQuestions() !== null; },
    dshHomePath: null,
    fs: null,
    requestRegistrationConsent,
    requestIntentConsent,
    requestNormConsent,
    requestGoalConsent,
    async observePath(path, { cwd, signal } = {}) {
      const fs = seams.fs;
      if (fs === null || typeof fs.resolve !== "function" || typeof fs.stat !== "function") {
        return { observed: false, reason: "the fs service is unavailable, so no authoritative version can be obtained" };
      }
      try {
        const target = await fs.resolve(path, { ...(cwd === undefined ? {} : { cwd }), ...(signal === undefined ? {} : { signal }) });
        const info = await fs.stat(target, signal);
        if (info === undefined) {
          OBSERVED_VERSIONS.delete(targetKeyOf(target));
          return { observed: true, kind: "absent", target };
        }
        OBSERVED_VERSIONS.set(targetKeyOf(target), info.version);
        if (typeof seams.emitter?.emit === "function") {
          try { seams.emitter.emit("fs/observed", target, { kind: "present", version: info.version }, undefined); } catch {   }
        }
        return { observed: true, kind: "present", version: info.version, target };
      } catch (error) {
        return { observed: false, reason: String(error?.message ?? error) };
      }
    },
    install(ctx, { dshHomePath } = {}) {
      const disposers = [];
      const results = {};
      for (const [key, installer] of Object.entries({
        "ctx.tools.guard": () => installToolsGuard(ctx),
        "ctx.invariants.register": () => installInvariants(ctx, { dshHomePath }),
        "fs/observed": () => installFsObservation(ctx),
        "ctx.userQuestions.ask": () => installUserQuestions(ctx)
      })) {
        let outcome;
        try {
          outcome = installer();
        } catch (error) {
          outcome = { consumed: false, detail: String(error?.message ?? error) };
        }
        results[key] = outcome;
        if (typeof outcome.dispose === "function") disposers.push(outcome.dispose);
      }
      const questionEpoch = ++questionGeneration;
      questionContext = ctx;
      usedQuestionService = null;
      seams.dshHomePath = typeof dshHomePath === "function" ? dshHomePath : null;
      seams.emitter = ctx;
      return {
        results,
        dispose() {
          if (questionEpoch === questionGeneration) {
            questionContext = null;
            usedQuestionService = null;
            delete consumed["ctx.userQuestions.ask"];
          }
          for (const dispose of disposers) {
            try { dispose(); } catch {   }
          }
        }
      };
    },
    snapshot() {
      const all = ["ctx.tools.register", "ctx.tools.guard", "ctx.invariants.register", "fs/observed", "ctx.userQuestions.ask"];
      return all.map((key) => {
        if (key === "ctx.userQuestions.ask") {
          const service = currentUserQuestions();
          const identity = service === null ? null : questionServiceIdentity(service);
          const used = identity !== null && usedQuestionService?.deref() === identity;
          return {
            seam: key,
            state: service === null ? "absent" : (used ? "consumed" : "available"),
            consumed: used,
            detail: service === null
              ? "the userQuestions service is unavailable; new requests fail closed"
              : (used
                  ? "a request was sent through the current userQuestions service; a Human answer is not guaranteed"
                  : "the current userQuestions service is available but has not been used")
          };
        }
        if (key === "ctx.tools.register") {
          return { seam: key, state: "consumed", consumed: true, detail: "LDVH operations registered through ctx.tools.register" };
        }
        const entry = consumed[key];
        if (entry === undefined) return { seam: key, state: "absent", consumed: false, detail: "not consumed in this composition" };
        const state = entry.consumed === true ? "consumed" : (entry.available === true ? "available" : (entry.partial === true ? "partial" : "absent"));
        return { seam: key, state, consumed: entry.consumed === true, detail: entry.detail };
      });
    }
  };
  return seams;
}

const WRITE_SHAPED_OPERATIONS = new Set([
  "ldvh_project_admin"
]);

export function registerWriteShapedTool(toolName) {
  if (typeof toolName === "string" && toolName.startsWith("ldvh_")) WRITE_SHAPED_OPERATIONS.add(toolName);
}

export function writeShapedTools() {
  return [...WRITE_SHAPED_OPERATIONS].sort();
}

/**
 * 构建 Antigravity 原生宿主接缝：
 * - 写确认（管辖登记 / Intent / Norm）依赖 Hook 验签的 2 选项 ask_question 审批与 humanApprovedViaHook 标记，缺省 fail-closed。
 */
export function createAntigravityHostSeams({ dshHomePath, dataPath } = {}) {
  const homeResolver = typeof dshHomePath === "function"
    ? dshHomePath
    : (typeof dataPath === "function" ? dataPath : null);

  function isHookApproved(agent) {
    return agent?.session?.header?.humanApprovedViaHook === true;
  }

  function isClientHumanConfirmed(agent) {
    const header = agent?.session?.header;
    return header?.hasHookChannel === false && header?.origin !== "subagent" && header?.explicitHumanConfirmed === true;
  }

  function missingGateReason({ specRef, actionLabel }) {
    return `${specRef} requires explicit Human confirmation before ${actionLabel} (in non-hook MCP hosts, ask the user and obtain approval first, then pass human_confirmed=true or confirm via Web Dashboard / CLI)`;
  }

  async function requestRegistrationConsent({ action, projectId, projectPath, agent }) {
    const verb = action === "unregister" ? "取消登记" : "登记为 LDVH 管辖项目";
    if (isHookApproved(agent)) {
      return { granted: true, answer: CONSENT_AFFIRMATIVE_LABEL };
    }
    if (isClientHumanConfirmed(agent)) {
      return { granted: true, answer: "client_confirmed" };
    }
    return {
      granted: false,
      reason: agent?.session?.header?.hasHookChannel === false
        ? missingGateReason({ specRef: "07 §5.6", actionLabel: `${verb} ${projectId ?? ""} (${projectPath ?? ""})` })
        : `07 §5.6 requires explicit Human intent via Antigravity Human Gate (ask_question 2-option approval) before ${verb} ${projectId ?? ""} (${projectPath ?? ""})`,
    };
  }

  async function requestIntentConsent({ action, objectTitle, summary, agent }) {
    const verb = action === "terminal" ? "转入终态" : "创建";
    const report = typeof summary === "string" && summary.trim().length > 0 ? summary.trim() : null;
    if (report === null) {
      return {
        granted: false,
        reason: "20 §16 requires the 呈报内容 (the elements the Human judges) to be presented before the question; none was supplied, so no confirmation was granted",
      };
    }
    if (isHookApproved(agent)) {
      return { granted: true, answer: INTENT_CONSENT_LABEL };
    }
    if (isClientHumanConfirmed(agent)) {
      return { granted: true, answer: "client_confirmed" };
    }
    return {
      granted: false,
      reason: agent?.session?.header?.hasHookChannel === false
        ? missingGateReason({ specRef: "20 §16", actionLabel: `Intent ${verb}${objectTitle ? ` (${objectTitle})` : ""}` })
        : `20 §16 requires explicit Human confirmation via Antigravity Human Gate (ask_question 2-option approval) before Intent ${verb}${objectTitle ? ` (${objectTitle})` : ""}`,
    };
  }

  async function requestNormConsent({ action, objectTitle, summary, agent }) {
    const verb = action === "retire" ? "转入终态" : (action === "update" ? "修改" : "创建");
    const report = typeof summary === "string" && summary.trim().length > 0 ? summary.trim() : null;
    if (report === null) {
      return {
        granted: false,
        reason: "23 §15 requires the 呈报内容 (the elements the Human judges) to be presented before the question; none was supplied, so no confirmation was granted",
      };
    }
    if (isHookApproved(agent)) {
      return { granted: true, answer: NORM_CONSENT_LABEL };
    }
    if (isClientHumanConfirmed(agent)) {
      return { granted: true, answer: "client_confirmed" };
    }
    return {
      granted: false,
      reason: agent?.session?.header?.hasHookChannel === false
        ? missingGateReason({ specRef: "23 §15", actionLabel: `Norm ${verb}${objectTitle ? ` (${objectTitle})` : ""}` })
        : `23 §15 requires explicit Human confirmation via Antigravity Human Gate (ask_question 2-option approval) before Norm ${verb}${objectTitle ? ` (${objectTitle})` : ""}`,
    };
  }

  async function requestGoalConsent({ action, objectTitle, summary, agent }) {
    const verb = action === "create" ? "创建" : "修订";
    const report = typeof summary === "string" && summary.trim().length > 0 ? summary.trim() : null;
    if (report === null) {
      return { granted: false, reason: "Goal 变更需要写明呈报依据后才可请示 Human 确认" };
    }
    if (isHookApproved(agent)) {
      return { granted: true, answer: GOAL_CONSENT_LABEL };
    }
    if (isClientHumanConfirmed(agent)) {
      return { granted: true, answer: "client_confirmed" };
    }
    return {
      granted: false,
      reason: agent?.session?.header?.hasHookChannel === false
        ? missingGateReason({ specRef: "Goal Gate", actionLabel: `Goal ${verb}${objectTitle ? ` (${objectTitle})` : ""}` })
        : `Goal ${verb} requires explicit Human confirmation via Antigravity Human Gate (ask_question 2-option approval)`,
    };
  }

  return {
    observations: 0,
    consumed: {},
    dshHomePath: homeResolver,
    humanGateAvailable: true,
    requestRegistrationConsent,
    requestIntentConsent,
    requestNormConsent,
    requestGoalConsent,
    snapshot() {
      return [
        { seam: "antigravity.mcp.tools", state: "consumed", consumed: true, detail: "LDVH tools exposed via Antigravity MCP server" },
        { seam: "antigravity.hooks.preToolUse", state: "available", consumed: false, detail: "Human Gate enforced via Hook-verified 2-option ask_question + humanApprovedViaHook" },
      ];
    },
  };
}
