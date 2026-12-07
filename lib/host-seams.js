
import { fileURLToPath } from "node:url";
import { REVIEW_ASK_ANSWERS,
  REVIEW_ASK_PLACEHOLDER_TASK,
  REVIEW_ASK_TIMEOUT_OPTIONS,
  composeReviewAsk,
  findReviewAskDecision,
  recordReviewAskDecision,
  reviewAskFingerprint,
} from "./review-ask.js";
import { askTextDenial, pitfallCreateAskDenial, validateAskText } from "./ask-text-guard.js";
import { createPendingAsk, decidePendingAsk, getPendingAsk } from "./pending-asks.js";

const LDVH_CLI_PATH = fileURLToPath(new URL("../cli/ldvh.mjs", import.meta.url));

const REVIEW_ASK_QUESTION_ID = "ldvh-review-ask";

function reviewAskOptionLabels() {
  return {
    review: "代理复核",
    self: "主控自查",
    skip: "直接推进",
    header: "复核",
  };
}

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
      const usable = typeof service?.ask === "function" || typeof service?.askTimed === "function";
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
      && (typeof userQuestions.ask === "function" || typeof userQuestions.askTimed === "function");
    if (!usable) {
      return { consumed: false, detail: "ctx.userQuestions.ask / askTimed is unavailable in this composition" };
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
    const verb = action === "retire" ? "转入终态" : "创建";
    const report = typeof summary === "string" && summary.trim().length > 0
      ? summary.trim()
      : null;
    if (report === null) {
      return { granted: false, reason: "23 §15 requires the 呈报内容 (the elements the Human judges) to be presented before the question; none was supplied, so no question was asked" };
    }
    const titlePart = typeof objectTitle === "string" && objectTitle.trim().length > 0 ? objectTitle.trim() : "未命名对象";
    const questionText = action === "retire"
      ? `LDVH Human Gate - 是否退役 Norm：${titlePart}？`
      : `LDVH Human Gate - 是否创建 Norm：${titlePart}？`;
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

  function reviewAskScopeKey(agent) {
    const header = agent?.session?.header;
    if (header === undefined || header === null) return { scope: undefined, sessionIdentified: false };
    const parts = [];
    const id = header.sessionId ?? header.id ?? agent?.session?.id;
    const sessionIdentified = typeof id === "string" && id.length > 0;
    if (sessionIdentified) parts.push(`session:${id}`);
    const cwd = header.cwd;
    if (typeof cwd === "string" && cwd.length > 0) parts.push(`cwd:${cwd}`);
    return { scope: parts.length === 0 ? undefined : parts.join("|"), sessionIdentified };
  }

  async function requestReviewAsk({ point, task, conclusion_summary, enabled, agent, signal, callId, timeoutEnabled, timeoutSeconds }) {
    if (enabled !== true) {
      return { decision: null, asked: false, reason: "the review-ask switch is off for this point — no prompt is issued (2026-11-13 Human decision: 打开才有)" };
    }
    const ask = seams.ask;
    // 倒计时只有宿主提供 userQuestions.askTimed 时才可能生效；该能力为 DSH 独有，
    // 其它宿主接缝返回 null，此时 useTimed 为假，请求原样退回普通 ask，不改变行为。
    const timed = seams.askTimed;
    const useTimed = timeoutEnabled === true
      && typeof timed === "function"
      && REVIEW_ASK_TIMEOUT_OPTIONS.includes(timeoutSeconds);
    if (!useTimed && typeof ask !== "function") {
      return { decision: null, asked: false, reason: "no human-answerer entry is available; the review-ask cannot be issued, so no decision is assumed" };
    }
    const scopeInfo = reviewAskScopeKey(agent);
    const scopeKey = scopeInfo.scope;
    const fingerprint = reviewAskFingerprint({ point, task, scope: scopeKey, conclusion_summary });
    const reuseAllowed = scopeInfo.sessionIdentified;
    const prior = await findReviewAskDecision(seams.dshHomePath, fingerprint);
    if (!prior.ok) {
      return { decision: null, asked: false, reason: `${prior.error.code}: ${prior.error.message}`, fingerprint };
    }
    if (prior.value !== null) {
      const priorTask = prior.value.task;
      const priorIsPlaceholder = typeof priorTask === "string" && priorTask.trim() === REVIEW_ASK_PLACEHOLDER_TASK;
      const reusable =
        reuseAllowed
        && typeof priorTask === "string"
        && priorTask.trim().length > 0
        && !priorIsPlaceholder;
      if (reusable) {
        return {
          decision: prior.value.answer,
          asked: false,
          reused: true,
          fingerprint,
          reason: `reused the recorded answer from ${prior.value.at} (same content fingerprint — not asked again)`,
        };
      }
    }
    const labels = reviewAskOptionLabels();
    const composed = composeReviewAsk({ point, task, conclusion_summary });
    const request = {
      questions: [{
        id: REVIEW_ASK_QUESTION_ID,
        header: labels.header,
        question: composed.question,
        options: [
          {
            label: labels.review,
            description: "派独立子代理逐条核对这次已做的工作，结论回来后再收口",
          },
          {
            label: labels.self,
            description: "由主控按同一复核要求亲自查一遍（无独立性层，须在交付写明核对依据与残留风险）",
          },
          { label: labels.skip, description: "本次不做独立把关，直接推进（主控自查仍在）" },
        ],
      }],
      ...(signal === undefined ? {} : { signal })
    };
    try {
      let answer;
      let timedOut = false;
      if (useTimed) {
        const result = await timed(request, callId, timeoutSeconds * 1000, agent);
        if (result !== null && typeof result === "object" && result.pending === true) {
          timedOut = true;
          answer = null;
        } else {
          answer = result;
        }
      } else {
        answer = await ask(request, agent);
      }
      if (timedOut) {
        // 到点未取得答复：这不是 Human 的 skip / self-review 决定，故 decision 保持 null
        // 且不写答复留痕——下次同内容仍会问。主控按既有路径推进，并在交付如实写明。
        return {
          decision: null,
          asked: true,
          fingerprint,
          timed_out: true,
          timeout_seconds: timeoutSeconds,
          reason: `倒计时 ${timeoutSeconds}s 到点，未取得答复——这不是 Human 的 skip 或 review 决定，未写入答复留痕（gate-consult-system-foundation 的 answer-means 条目）；按既有路径直接推进，主控自查仍在`,
        };
      }
      const answers = Array.isArray(answer?.answers) ? answer.answers : [];
      const entry = answers.find((a) => a?.id === REVIEW_ASK_QUESTION_ID) ?? null;
      const selected = selectedLabelOf(entry);
      const customNote = customTextOf(entry);
      if (selected !== labels.review && selected !== labels.self && selected !== labels.skip) {
        const shape = customNote !== null
          ? `free-text answer submitted (no option selected): ${JSON.stringify(customNote)}`
          : `skipped / no option chosen (answer: ${JSON.stringify(selected ?? null)})`;
        return {
          decision: null,
          asked: true,
          fingerprint,
          ...(customNote === null ? {} : { custom_note: customNote }),
          reason: `human did not choose an option — ${shape} — 未决策不是答复，下次仍会问；自由文本作为补充信息回传，不冒充 review/self-review/skip`,
        };
      }
      const decision = selected === labels.review
        ? REVIEW_ASK_ANSWERS.REVIEW
        : (selected === labels.self ? REVIEW_ASK_ANSWERS.SELF : REVIEW_ASK_ANSWERS.SKIP);
      const recorded = await recordReviewAskDecision(seams.dshHomePath, {
        fingerprint,
        point,
        answer: decision,
        task: typeof task === "string" && task.trim() === REVIEW_ASK_PLACEHOLDER_TASK ? null : (task ?? null),
      });
      if (!recorded.ok) {
        return { decision, asked: true, fingerprint, ...(customNote === null ? {} : { custom_note: customNote }), recordError: `${recorded.error.code}: ${recorded.error.message}` };
      }
      return { decision, asked: true, fingerprint, ...(customNote === null ? {} : { custom_note: customNote }), at: recorded.value.at };
    } catch (error) {
      return { decision: null, asked: true, fingerprint, reason: `review-ask request failed: ${String(error?.message ?? error)}` };
    }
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
    get askTimed() {
      const service = currentUserQuestions();
      if (service === null || typeof service.askTimed !== "function") return null;
      return (request, callId, timeoutMs, agent) => {
        const textCheck = validateAskText(request);
        if (!textCheck.ok) {
          throw new Error(`LDVH ask-text guard (timed service seam) refused the request: ${textCheck.reason}`);
        }
        const result = service.askTimed(
          { ...request, ...(agent === undefined ? {} : { agent }) },
          callId,
          timeoutMs,
        );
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
    requestReviewAsk,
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
  "ldvh_register_governed_project",
  "ldvh_unregister_governed_project"
]);

export function registerWriteShapedTool(toolName) {
  if (typeof toolName === "string" && toolName.startsWith("ldvh_")) WRITE_SHAPED_OPERATIONS.add(toolName);
}

export function writeShapedTools() {
  return [...WRITE_SHAPED_OPERATIONS].sort();
}

/**
 * 构建 Antigravity 原生宿主接缝：
 * - 写确认（管辖登记 / Intent / Norm）依赖 Hook 验签的 2 选项 ask_question 审批与 humanApprovedViaHook 标记，缺省 fail-closed；
 * - 把关请示保留内容指纹去重与开关判断，未决时指示模型调用 Antigravity 原生 ask_question。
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

  function scopeKeyOf(agent) {
    const header = agent?.session?.header;
    if (header === undefined || header === null) return { scope: undefined, sessionIdentified: false };
    const parts = [];
    const id = header.sessionId ?? header.id ?? agent?.session?.id;
    const sessionIdentified = typeof id === "string" && id.length > 0;
    if (sessionIdentified) parts.push(`session:${id}`);
    const cwd = header.cwd;
    if (typeof cwd === "string" && cwd.length > 0) parts.push(`cwd:${cwd}`);
    return { scope: parts.length === 0 ? undefined : parts.join("|"), sessionIdentified };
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
    const verb = action === "retire" ? "转入终态" : "创建";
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

  async function requestReviewAsk({ point, task, conclusion_summary, enabled, timeoutEnabled, timeoutSeconds, requestId, recordDecision, agent } = {}) {
    if (enabled !== true) {
      return { decision: null, asked: false, reason: "the review-ask switch is off for this point — no prompt is issued (2026-11-13 Human decision: 打开才有)" };
    }
    const scopeInfo = scopeKeyOf(agent);
    const fingerprint = reviewAskFingerprint({ point, task, scope: scopeInfo.scope, conclusion_summary });
    const hasExplicitDecision = recordDecision === REVIEW_ASK_ANSWERS.REVIEW
      || recordDecision === REVIEW_ASK_ANSWERS.SELF
      || recordDecision === REVIEW_ASK_ANSWERS.SKIP;

    if (hasExplicitDecision && typeof requestId === "string" && requestId.trim().length > 0 && typeof homeResolver === "function") {
      await decidePendingAsk(homeResolver, requestId.trim(), recordDecision).catch(() => {});
    }

    if (typeof homeResolver === "function" && !hasExplicitDecision) {
      const prior = await findReviewAskDecision(homeResolver, fingerprint);
      if (!prior.ok) {
        return { decision: null, asked: false, reason: `${prior.error.code}: ${prior.error.message}`, fingerprint };
      }
      if (prior.value !== null) {
        const priorTask = prior.value.task;
        const priorIsPlaceholder = typeof priorTask === "string" && priorTask.trim() === REVIEW_ASK_PLACEHOLDER_TASK;
        const reusable =
          scopeInfo.sessionIdentified
          && typeof priorTask === "string"
          && priorTask.trim().length > 0
          && !priorIsPlaceholder;
        if (reusable) {
          return {
            decision: prior.value.answer,
            asked: false,
            reused: true,
            fingerprint,
            reason: `reused the recorded answer from ${prior.value.at} (same content fingerprint — not asked again)`,
          };
        }
      }
    }

    const labels = reviewAskOptionLabels();
    const composed = composeReviewAsk({ point, task, conclusion_summary });
    const normalizedSec = REVIEW_ASK_TIMEOUT_OPTIONS.includes(Number(timeoutSeconds)) ? Number(timeoutSeconds) : 30;

    if (!hasExplicitDecision && typeof requestId === "string" && requestId.trim().length > 0 && typeof homeResolver === "function") {
      const existing = await getPendingAsk(homeResolver, requestId.trim()).catch(() => null);
      if (existing) {
        if (existing.status === "answered" && existing.decision) {
          const recorded = await recordReviewAskDecision(homeResolver, {
            fingerprint,
            point,
            answer: existing.decision,
            task: typeof task === "string" && task.trim() === REVIEW_ASK_PLACEHOLDER_TASK ? null : (task ?? null),
          });
          return {
            decision: existing.decision,
            asked: true,
            fingerprint,
            request_id: existing.requestId,
            ...(recorded?.ok ? { at: recorded.value?.at } : {}),
          };
        }
        if (existing.status === "timed_out") {
          return {
            decision: null,
            asked: true,
            timed_out: true,
            timeout_seconds: existing.timeoutSeconds ?? normalizedSec,
            fingerprint,
            request_id: existing.requestId,
            reason: `倒计时 ${existing.timeoutSeconds ?? normalizedSec}s 到点，未取得答复——这不是 Human 的 skip 或 review 决定，未写入答复留痕（gate-consult-system-foundation 的 answer-means 条目）；按既有路径直接推进，主控自查仍在`,
          };
        }
        const waitCmd = `node "${LDVH_CLI_PATH}" review-ask-wait --request-id ${existing.requestId}`;
        return {
          decision: null,
          asked: true,
          async_card: true,
          request_id: existing.requestId,
          page: `review-ask?requestId=${encodeURIComponent(existing.requestId)}`,
          timeout_seconds: existing.timeoutSeconds ?? normalizedSec,
          fingerprint,
          question: composed.question,
          options: existing.options ?? [labels.review, labels.self, labels.skip],
          wait_command: waitCmd,
          card_tool: "ldvh_review_ask_card",
          reason: `请示卡片（status=${existing.status}，request_id=${existing.requestId}）仍在等待中；请依次：① 用 run_command 后台启动 ${waitCmd}（WaitMsBeforeAsync: 500）；② 调用 ldvh_review_ask_card(request_id="${existing.requestId}") 作为本回合最后一个工具调用在对话流展开倒计时卡片，然后结束本轮等待唤醒，切勿再发阻塞的 ask_question`,
        };
      }
    }

    if (!hasExplicitDecision && timeoutEnabled === true && typeof homeResolver === "function") {
      const created = await createPendingAsk(homeResolver, {
        fingerprint,
        point,
        task: typeof task === "string" && task.trim() === REVIEW_ASK_PLACEHOLDER_TASK ? null : (task ?? null),
        conclusionSummary: conclusion_summary ?? "",
        question: composed.question,
        options: [labels.review, labels.self, labels.skip],
        timeoutSeconds: normalizedSec,
      });
      const waitCmd = `node "${LDVH_CLI_PATH}" review-ask-wait --request-id ${created.requestId}`;
      return {
        decision: null,
        asked: true,
        async_card: true,
        request_id: created.requestId,
        page: `review-ask?requestId=${encodeURIComponent(created.requestId)}`,
        timeout_seconds: created.timeoutSeconds,
        fingerprint,
        question: composed.question,
        options: created.options,
        wait_command: waitCmd,
        card_tool: "ldvh_review_ask_card",
        reason: `已创建带「取消倒计时，等待我决策」按钮的 ${created.timeoutSeconds}s 倒计时把关请示（request_id=${created.requestId}）。请依次：① 立即用 run_command 在后台运行 ${waitCmd}（WaitMsBeforeAsync: 500）；② 紧接着调用 ldvh_review_ask_card(request_id="${created.requestId}") 作为本回合最后一个工具调用在对话流展开卡片，然后直接结束本轮等待唤醒，切勿调用阻塞的 ask_question`,
      };
    }

    return {
      decision: null,
      asked: false,
      needs_ask_question: true,
      fingerprint,
      question: composed.question,
      options: [
        labels.review,
        labels.self,
        labels.skip,
      ],
      reason: `请原样使用 question「${composed.question}」与三选一 options（${labels.review} / ${labels.self} / ${labels.skip}）调用 Antigravity 原生 ask_question（不自行改写题面，不带 detail；注：「${labels.self}」缺少独立性层，须主控按同一要求实做并在交付写明核对依据与残留风险），取得选择后传入 record_decision（review / self-review / skip）显式留痕`,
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
    requestReviewAsk,
    recordReviewAskDecision: (entry) => (
      typeof homeResolver === "function"
        ? recordReviewAskDecision(homeResolver, entry)
        : Promise.resolve({ ok: false, error: { code: "review-ask/unavailable", message: "dataPath resolver is unavailable" } })
    ),
    snapshot() {
      return [
        { seam: "antigravity.mcp.tools", state: "consumed", consumed: true, detail: "LDVH tools exposed via Antigravity MCP server" },
        { seam: "antigravity.hooks.preToolUse", state: "available", consumed: false, detail: "Human Gate enforced via Hook-verified 2-option ask_question + humanApprovedViaHook" },
      ];
    },
  };
}
