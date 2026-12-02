import { isDeepStrictEqual } from "node:util";
import { extractFindingUnits } from "./report-writer.js";

const CHECKPOINT_FORMAT = "ldvh-research-session";
const CHECKPOINT_VERSION = 1;

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isHttpSource(value) {
  return typeof value === "string" && /^https?:\/\/[^/\\\s]/.test(value)
    && !/\s|\\/.test(value) && URL.canParse(value);
}

function subQuestionKey(question) {
  return typeof question === "string" ? question : question?.key ?? "default";
}


export function analyzeClarificationNeeds(question, purpose) {
  const questions = [];

  const multiMeaningTerms = detectMultiMeaningTerms(question);
  if (multiMeaningTerms.length > 0) {
    questions.push({
      focus: "术语消歧",
      question: `调研中出现的「${multiMeaningTerms.join("、")}」具体指哪个含义？不同理解会导致调研范围完全不同。`,
    });
  }

  if (/\b和\b|\b与\b|\b及\b|以及|、/.test(question) && !/优先|重点|主要/.test(purpose ?? "")) {
    questions.push({
      focus: "优先级",
      question: `调研问题涉及多个方面，哪个是本次最优先要回答的？`,
    });
  }

  if (!/最新|当前|版本|v?\d+\.\d+|20\d\d/.test(question)) {
    questions.push({
      focus: "范围界定",
      question: `调研针对的时间范围或版本范围是什么？（如：最新稳定版、特定版本、过去一年）`,
    });
  }

  return { ok: true, value: { needsClarification: questions.length > 0, questions: questions.slice(0, 3) } };
}

export function buildClarificationLogEntry(question, answer, answeredBy) {
  if (answeredBy === "declined") {
    return {
      question,
      answer: "（未澄清——Human 未响应或拒绝）",
      answered_by: "human",
    };
  }
  return { question, answer, answered_by: answeredBy };
}

function detectMultiMeaningTerms(text) {
  const ambiguous = [];
  const candidates = ["编排", "调研", "记忆", "遵守", "门", "hook", "session", "worker"];
  for (const term of candidates) {
    if (text.includes(term)) ambiguous.push(term);
  }
  return ambiguous;
}


export function evaluateConvergence(round, state) {
  const { confirmed = [], gaps = [] } = round;
  const {
    subQuestions = [],
    roundNumber = 1,
    maxRounds = 4,
    consecutiveNoGainRounds = 0,
    cumulativeConfirmed = confirmed,
  } = state;

  const highGaps = gaps.filter((g) => g.priority === "high");
  if (confirmed.length > 0 && highGaps.length === 0 && subQuestionCoverage(subQuestions, cumulativeConfirmed) === "covered") {
    return { stop: true, reason: "sufficient", newNoGainCount: 0 };
  }

  if (roundNumber >= maxRounds) {
    return { stop: true, reason: "round-cap", newNoGainCount: 0 };
  }

  if (confirmed.length === 0) {
    const newCount = consecutiveNoGainRounds + 1;
    if (newCount >= 2) {
      return { stop: true, reason: "no-gain", newNoGainCount: newCount };
    }
    return { stop: false, reason: null, newNoGainCount: newCount };
  }

  return { stop: false, reason: null, newNoGainCount: 0 };
}

function subQuestionCoverage(subQuestions, confirmed) {
  if (subQuestions.length === 0) return confirmed.length > 0 ? "covered" : "uncovered";
  const tagged = confirmed.filter((c) => typeof c.sub_question_key === "string" && c.sub_question_key !== "default");
  if (tagged.length === 0) return "untagged";
  const covered = new Set(confirmed.map((c) => c.sub_question_key ?? "default"));
  return subQuestions.every((sq) => covered.has(subQuestionKey(sq)))
    ? "covered"
    : "uncovered";
}


export function shapeEvidence(finding) {
  if (!isNonEmptyString(finding?.statement)) {
    return { ok: false, error: { code: "evidence/statement_missing", message: "statement is required" } };
  }

  switch (finding.state) {
    case "confirmed": {
      const { evidence } = finding;
      if (!isNonEmptyString(evidence?.text)) {
        return { ok: false, error: { code: "evidence/quote_missing", message: "confirmed requires a verbatim quote (text)" } };
      }
      if (!isHttpSource(evidence.source)) {
        return { ok: false, error: { code: "evidence/source_missing", message: "confirmed requires an HTTP(S) source URL" } };
      }
      if (!isNonEmptyString(evidence.anchor)) {
        return { ok: false, error: { code: "evidence/anchor_missing", message: "confirmed requires an anchor (locator)" } };
      }
      const confidence = evidence.confidence ?? "medium";
      if (!["high", "medium", "low"].includes(confidence)) {
        return { ok: false, error: { code: "evidence/bad_confidence", message: "confidence must be high/medium/low" } };
      }
      if (finding.sub_question_key !== undefined && typeof finding.sub_question_key !== "string") {
        return { ok: false, error: { code: "evidence/bad_sub_question_key", message: "sub_question_key must be a string" } };
      }
      return {
        ok: true,
        value: {
          statement: finding.statement,
          confidence,
          quotes: [{ text: evidence.text, anchor: evidence.anchor, source: evidence.source }],
          sub_question_key: finding.sub_question_key ?? "default",
        },
      };
    }
    case "uncertain": {
      const payload = finding.issue;
      if (typeof payload !== "object" || payload === null) {
        return { ok: false, error: { code: "evidence/issue_missing", message: 'uncertain requires a nested issue object { issue, reason } under "issue"' } };
      }
      const { issue, reason } = payload;
      if (!isNonEmptyString(issue)) {
        return { ok: false, error: { code: "evidence/issue_missing", message: 'uncertain requires a nested issue object { issue, reason } under "issue"' } };
      }
      if (!isNonEmptyString(reason)) {
        return { ok: false, error: { code: "evidence/reason_missing", message: "uncertain requires a reason inside the issue object" } };
      }
      return { ok: true, value: { issue, reason } };
    }
    case "gap": {
      const payload = finding.gap;
      if (typeof payload !== "object" || payload === null) {
        return { ok: false, error: { code: "evidence/description_missing", message: 'gap requires a nested gap object { description, priority } under "gap"' } };
      }
      const { description, priority } = payload;
      if (!isNonEmptyString(description)) {
        return { ok: false, error: { code: "evidence/description_missing", message: 'gap requires a nested gap object { description, priority } under "gap"' } };
      }
      const p = priority ?? "medium";
      if (!["high", "medium", "low"].includes(p)) {
        return { ok: false, error: { code: "evidence/bad_priority", message: "priority must be high/medium/low" } };
      }
      const blockedScope = typeof payload.blocked_scope === "string" && payload.blocked_scope.length > 0
        ? payload.blocked_scope
        : undefined;
      return {
        ok: true,
        value: blockedScope === undefined
          ? { description, priority: p }
          : { description, priority: p, blocked_scope: blockedScope },
      };
    }
    default:
      return { ok: false, error: { code: "evidence/bad_state", message: "state must be confirmed/uncertain/gap" } };
  }
}



const REF_QUOTE_GAP = /^[\s:：、，,。.\-—*_`"'“”「」()（）]*$/;
const REF_QUOTE_MAX_GAP = 24;

const TRACE_LINE = /^溯源：(.+?)（(.+?)）\s*$/;

function citationRefsIn(text) {
  const out = [];
  for (const m of text.matchAll(/\[(\d+)\]/g)) {
    const prev = m.index > 0 ? text[m.index - 1] : "";
    if (/[\w$\])}]/.test(prev)) continue;
    out.push({ num: parseInt(m[1], 10), start: m.index, end: m.index + m[0].length });
  }
  return out;
}

export function auditCitationLoop(body, confirmed) {
  const issues = [];
  const entries = normalizeConfirmedEntries(confirmed);

  const refs = citationRefsIn(body);
  const refNumbers = new Set();
  for (const ref of refs) {
    refNumbers.add(ref.num);
    if (ref.num < 1 || ref.num > entries.length) {
      issues.push(`citation loop: reference [${ref.num}] has no corresponding evidence entry (1–${entries.length})`);
    }
  }

  const anyQuotes = entries.some((c) => c.quotes.length > 0);

  const documentUsesRefs = refNumbers.size > 0;

  if (documentUsesRefs) {
    for (const line of body.split("\n")) {
      const quotes = [...line.matchAll(/「([^」]+)」/g)];
      if (quotes.length === 0) continue;
      const refsOnLine = citationRefsIn(line);

      for (const q of quotes) {
        const quoteText = q[1];
        const label = `inline quote 「${quoteText.slice(0, 40)}${quoteText.length > 40 ? "…" : ""}」`;

        if (!anyQuotes) {
          issues.push(`citation loop: ${label} cannot be checked — no confirmed entry carries quote evidence (pass the finalize bundle entries, not bare statements)`);
          continue;
        }

        const owner = entries.find((c) => c.quotes.some((qq) => qq.text.includes(quoteText)));
        if (!owner) {
          issues.push(`citation loop: ${label} not found in any evidence entry`);
        }

        const adjacent = refsOnLine
          .map((r) => {
            if (r.end <= q.index) {
              const gap = line.slice(r.end, q.index);
              return REF_QUOTE_GAP.test(gap) && gap.length <= REF_QUOTE_MAX_GAP ? { ...r, direction: "before" } : null;
            }
            if (r.start >= q.index + q[0].length) {
              const gap = line.slice(q.index + q[0].length, r.start);
              return REF_QUOTE_GAP.test(gap) && gap.length <= REF_QUOTE_MAX_GAP ? { ...r, direction: "after" } : null;
            }
            return null;
          })
          .filter(Boolean);

        if (adjacent.length === 0) {
          issues.push(`citation loop: ${label} has no adjacent [n] reference — 33 §10.3 第3项要求引用位置紧邻引文，§10.2 的格式是「[声明编号] 逐字引文 + 来源 + 锚点」`);
          continue;
        }

        const target = adjacent[0];
        const entry = entries[target.num - 1];
        if (entry) {
          if (!entry.quotes.some((qq) => qq.text.includes(quoteText))) {
            issues.push(`citation loop: ${label} is annotated with [${target.num}] but does not appear in that entry's quote text — 编号与引文不对应`);
            continue;
          }
          const longest = Math.max(...entry.quotes.map((qq) => qq.text.length), 0);
          if (quoteText.length > longest) {
            issues.push(`citation loop: ${label} is longer than the evidence text it cites (${quoteText.length} > ${longest}) — 33 §10.3 第4项禁止长段引用超出证据库条目长度`);
          }
        }
      }
    }
  }

  const knownSources = new Set();
  for (const c of entries) for (const q of c.quotes) if (typeof q.source === "string") knownSources.add(q.source);
  if (knownSources.size > 0) {
    for (const line of body.split("\n")) {
      const m = line.match(TRACE_LINE);
      if (!m) continue;
      const ref = m[1].trim();
      if (!knownSources.has(ref)) {
        issues.push(`citation loop: 溯源 ref "${ref.slice(0, 60)}" does not resolve to any evidence entry source — 33 §10.2 禁止引用未进入证据库的内容`);
      }
    }
  }

  return { ok: issues.length === 0, issues };
}

function normalizeConfirmedEntries(confirmed) {
  if (!Array.isArray(confirmed)) return [];
  return confirmed
    .map((entry) => {
      if (typeof entry === "string") {
        return { statement: entry, quotes: [] };
      }
      if (entry === null || typeof entry !== "object") return null;
      const statement = typeof entry.statement === "string" ? entry.statement : "";
      const quotes = Array.isArray(entry.quotes)
        ? entry.quotes.filter((q) => q !== null && typeof q === "object" && typeof q.text === "string")
        : [];
      return { ...entry, statement, quotes };
    })
    .filter((entry) => entry !== null);
}


const PLACEHOLDER_PATTERNS = [/\{\{[^}]*\}\}/g, /\bTODO\b/g, /\bFIXME\b/g, /\bTBD\b/g, /\[待填\]/g];

const UNVERIFIED_MARKER = /\bUNVERIFIED\b/;
const UNVERIFIED_ANNOTATION_WINDOW = 160;
const PRIORITY_TOKEN = /\b(?:high|medium|low)\b|高优先|中优先|低优先|优先级\s*[:：]?\s*(?:高|中|低)/i;
const GAP_ID_TOKEN = /缺口\s*(?:编号)?\s*[:：#]?\s*(?:[A-Za-z][-_ ]?\d+|\d+|[一二三四五六七八九十]+)|\bgaps?[-_ ]?\d+|\bG\d+\b|\bg-\d+\b/i;

export function checkDeliveryContract(body) {
  const issues = [];
  for (const pattern of PLACEHOLDER_PATTERNS) {
    const matches = body.match(pattern);
    if (matches) {
      issues.push(`delivery contract: placeholder found: ${matches[0]}`);
    }
  }

  for (const unit of extractFindingUnits(body)) {
    if (unit.hasTrace) continue;
    const text = `${unit.title}\n${unit.content ?? ""}`;
    const marker = text.match(UNVERIFIED_MARKER);
    if (!marker) {
      issues.push(
        `delivery contract: finding unit "${unit.title.slice(0, 40)}..." 挂不上证据却未标注 UNVERIFIED`
          + `（33 §13.2：每项声明须挂 confirmed 证据，否则须标注 UNVERIFIED 并说明优先级与缺口编号）`,
      );
      continue;
    }
    const annotation = text.slice(marker.index, marker.index + UNVERIFIED_ANNOTATION_WINDOW);
    const missing = [];
    if (!PRIORITY_TOKEN.test(annotation)) missing.push("优先级（high/medium/low 或 高/中/低）");
    if (!GAP_ID_TOKEN.test(annotation)) missing.push("缺口编号");
    if (missing.length > 0) {
      issues.push(
        `delivery contract: finding unit "${unit.title.slice(0, 40)}..." 的 UNVERIFIED 标注缺 ${missing.join("、")}`
          + `（33 §13.2 要求标注「并说明其优先级与缺口编号」，仅有标记不算合格标注）`,
      );
    }
  }
  return { ok: issues.length === 0, issues };
}


function checkpointFinding(raw, shaped) {
  const base = { statement: raw.statement, state: raw.state };
  if (raw.state === "confirmed") {
    return {
      ...base,
      evidence: { ...shaped.quotes[0], confidence: shaped.confidence },
      sub_question_key: shaped.sub_question_key,
    };
  }
  return raw.state === "uncertain" ? { ...base, issue: shaped } : { ...base, gap: shaped };
}

function checkpointError(code, message) {
  return { ok: false, error: { code: `checkpoint/${code}`, message } };
}

export class ResearchSession {
  #rounds = [];

  constructor({ question, purpose, subQuestions = [], maxRounds = 4, clarificationLog = [] }) {
    this.question = question;
    this.purpose = purpose;
    this.subQuestions = subQuestions;
    this.maxRounds = maxRounds;
    this.clarificationLog = clarificationLog;
    this.roundNumber = 0;
    this.consecutiveNoGain = 0;
    this.confirmed = [];
    this.uncertain = [];
    this.gaps = [];
    this.stoppingReason = null;
    this.urls = new Map();
  }

  registerSource(ref, title, summary) {
    if (!isHttpSource(ref)) {
      return { ok: false, error: { code: "source/invalid", message: "ref must be an HTTP(S) URL" } };
    }
    if (this.urls.has(ref)) {
      return { ok: true, value: this.urls.get(ref) };
    }
    const entry = {
      ref,
      title: typeof title === "string" && title.length > 0 ? title : ref,
      summary: typeof summary === "string" ? summary : "",
    };
    this.urls.set(ref, entry);
    return { ok: true, value: entry };
  }

  submitRound(rawFindings) {
    this.roundNumber += 1;
    const accepted = [];
    const rejected = [];
    const roundConfirmed = [];
    const checkpointRound = [];

    for (const raw of rawFindings) {
      const shaped = shapeEvidence(raw);
      if (shaped.ok) {
        accepted.push(shaped.value);
        checkpointRound.push(checkpointFinding(raw, shaped.value));
        if (raw.state === "confirmed") {
          roundConfirmed.push(shaped.value);
          this.confirmed.push(shaped.value);
          if (raw.evidence?.source) {
            this.registerSource(raw.evidence.source, raw.evidence.source_title ?? raw.evidence.source, "");
          }
        } else if (raw.state === "uncertain") {
          this.uncertain.push(shaped.value);
        } else if (raw.state === "gap") {
          this.gaps.push(shaped.value);
        }
      } else {
        rejected.push({ finding: raw, error: shaped.error });
      }
    }
    // Empty accepted rounds still count toward no-gain and the round cap.
    this.#rounds.push(checkpointRound);

    const convergence = evaluateConvergence(
      { confirmed: roundConfirmed, gaps: this.gaps },
      {
        subQuestions: this.subQuestions,
        roundNumber: this.roundNumber,
        maxRounds: this.maxRounds,
        consecutiveNoGainRounds: this.consecutiveNoGain,
        cumulativeConfirmed: this.confirmed,
      },
    );
    this.consecutiveNoGain = convergence.newNoGainCount;

    if (convergence.stop) {
      this.stoppingReason = convergence.reason;
    }

    return { stop: convergence.stop, reason: convergence.reason, accepted, rejected };
  }

  exportCheckpoint() {
    return structuredClone({
      format: CHECKPOINT_FORMAT,
      version: CHECKPOINT_VERSION,
      question: this.question,
      purpose: this.purpose,
      sub_questions: this.subQuestions.map(subQuestionKey),
      max_rounds: this.maxRounds,
      clarification_log: this.clarificationLog,
      urls: [...this.urls.values()],
      rounds: this.#rounds,
      state: {
        round_number: this.roundNumber,
        consecutive_no_gain_rounds: this.consecutiveNoGain,
        stopping_reason: this.stoppingReason,
      },
    });
  }

  static restoreCheckpoint(checkpoint) {
    if (checkpoint?.format !== CHECKPOINT_FORMAT || checkpoint.version !== CHECKPOINT_VERSION) {
      return checkpointError("unsupported_format", "expected an ldvh-research-session checkpoint with version 1");
    }
    const { question, purpose, sub_questions, max_rounds, clarification_log, urls, rounds } = checkpoint;
    if (typeof question !== "string" || question.length === 0 || typeof purpose !== "string" || purpose.length === 0
      || !Array.isArray(sub_questions) || !sub_questions.every((key) => typeof key === "string")
      || !Number.isInteger(max_rounds) || max_rounds < 1 || max_rounds > 4
      || !Array.isArray(clarification_log) || !Array.isArray(urls) || !Array.isArray(rounds)) {
      return checkpointError("invalid_metadata", "checkpoint needs a question, purpose, sub-question keys, round limit, clarification log, sources and rounds");
    }
    const clarificationLog = [];
    for (const entry of clarification_log) {
      if (typeof entry?.question !== "string" || entry.question.length === 0
        || typeof entry.answer !== "string" || entry.answer.length === 0
        || !["human", "external", "ai"].includes(entry.answered_by)) {
        return checkpointError("invalid_clarification", "clarification entries require question, answer and answered_by");
      }
      clarificationLog.push({ question: entry.question, answer: entry.answer, answered_by: entry.answered_by });
    }
    const session = new ResearchSession({
      question,
      purpose,
      subQuestions: [...sub_questions],
      maxRounds: max_rounds,
      clarificationLog,
    });
    for (const source of urls) {
      if (!isHttpSource(source?.ref) || session.urls.has(source.ref)) {
        return checkpointError("invalid_source", "sources must be unique absolute HTTP(S) URLs");
      }
      session.registerSource(source.ref, source.title, source.summary);
    }
    for (const [index, findings] of rounds.entries()) {
      if (!Array.isArray(findings)) {
        return checkpointError("invalid_round", `round ${index + 1} must be an array of findings`);
      }
      if (findings.some((finding) => finding?.state === "confirmed" && !session.urls.has(finding.evidence?.source))) {
        return checkpointError("unregistered_source", `round ${index + 1} cites a source absent from the checkpoint sources`);
      }
      const round = session.submitRound(findings);
      if (round.rejected.length > 0) {
        return checkpointError("invalid_evidence", `round ${index + 1} contains invalid evidence (${round.rejected[0].error.code})`);
      }
    }
    if (!isDeepStrictEqual(session.exportCheckpoint(), checkpoint)) {
      return checkpointError("replay_mismatch", "checkpoint shape or state differs from the evidence replay");
    }
    return { ok: true, value: session };
  }

  finalize() {
    if (this.stoppingReason === null) {
      return { ok: false, error: { code: "session/not_converged", message: "session has not converged — keep submitting rounds or check maxRounds" } };
    }

    if (this.confirmed.length === 0 && this.uncertain.length === 0 && this.gaps.length === 0) {
      return { ok: false, error: { code: "session/empty_evidence", message: "no evidence accumulated — 24 §8 requires at least one of confirmed/uncertain/gaps; record the uncovered scope as a gap (33 §9.3) before finalizing" } };
    }
    if (this.urls.size === 0) {
      return { ok: false, error: { code: "session/no_source", message: "no source registered — 24 §8 requires urls to be non-empty (a Research object is evidence about an external object); register at least one HTTP(S) source before finalizing" } };
    }

    for (const c of this.confirmed) {
      for (const q of c.quotes) {
        if (!this.urls.has(q.source)) {
          return { ok: false, error: { code: "session/source_not_registered", message: `quote source ${q.source} not registered in session urls` } };
        }
      }
    }

    if (this.stoppingReason === "sufficient" && this.confirmed.length === 0) {
      return { ok: false, error: { code: "session/sufficient_empty", message: "sufficient requires non-empty confirmed" } };
    }
    if (this.stoppingReason === "sufficient" && this.gaps.some((g) => g.priority === "high")) {
      return { ok: false, error: { code: "session/sufficient_high_gap", message: "sufficient must not have an open high-priority gap" } };
    }

    return {
      ok: true,
      value: {
        research_question: this.question,
        research_purpose: this.purpose,
        stopping_reason: this.stoppingReason,
        confirmed: this.confirmed,
        uncertain: this.uncertain,
        gaps: this.gaps,
        clarification_log: this.clarificationLog,
        urls: [...this.urls.values()],
        rounds_used: this.roundNumber,
      },
    };
  }
}
