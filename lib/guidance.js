
import { NORM_DIRECTORY_SECTION_NAME } from "./norm-directory.js";
import { GUIDANCE_SECTION_NAME, guidanceTextFor, migrationLineFor, noticeTextFor } from "./guidance-text.js";

/**
 * 提取批次中最后一条真实用户文本（排除插件自身注入的消息）。
 */
function currentUserText(messages, isPluginMessage) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "user") continue;
    if (typeof isPluginMessage === "function" && isPluginMessage(message)) continue;
    if (typeof message.content === "string") return message.content;
    if (Array.isArray(message.content)) {
      const text = message.content
        .filter((part) => part?.type === "text")
        .map((part) => part.text ?? "")
        .join("");
      if (text.trim().length > 0) return text;
    }
  }
  return "";
}

export function createAssembleHandler(agent, { resolve, syncTools, recordScope }) {
  const agentId = agent?.id ?? agent?.session?.header?.id;
  let lastState = null;
  return async function onAssemble(assembly, context, next) {
    if (context?.agent === undefined || context.agent.id !== agentId) return next();
    if (context.signal?.aborted === true) return next();

    const cwd = agent?.session?.header?.cwd;
    let scope;
    try {
      scope = await resolve(cwd);
    } catch (error) {
      scope = { state: "unavailable", detail: String(error?.message ?? error) };
    }
    const text = guidanceTextFor(scope.state);
    let noticeText = noticeTextFor(scope);
    if (lastState !== null && lastState !== scope.state) {
      const migrationLine = migrationLineFor(lastState, scope.state);
      noticeText = `${migrationLine}\n${noticeText}`;
    }
    if (lastState === null) lastState = scope.state;
    else if (lastState !== scope.state) lastState = scope.state;
    scope.noticeText = noticeText;

    recordScope(scope);
    syncTools(scope);

    const assembled = await next();
    const sections = assembled.sections.filter((section) => section.name !== GUIDANCE_SECTION_NAME);
    if (text !== "") sections.push({ name: GUIDANCE_SECTION_NAME, text });
    return { ...assembled, sections };
  };
}

const LDVH_PLUGIN_SOURCE = "dsh-ldvh";

function isRecallMessage(message, recallSummary) {  if (!isOwnMessage(message)) return false;
  const summary = message?.source?.summary;
  if (typeof summary !== "string" || typeof recallSummary !== "string") return false;
  return summary === recallSummary;
}

function isOwnMessage(message) {
  const source = message?.source;
  return source?.plugin === LDVH_PLUGIN_SOURCE
    && (source?.kind === LDVH_PLUGIN_SOURCE || source?.kind === "plugin");
}

function noteOwnMessages(state, messages) {
  if (state.injectedIds === undefined) state.injectedIds = new Set();
  for (const message of messages) {
    if (isOwnMessage(message)) state.injectedIds.add(message.id);
  }
}

function createPluginMessage(text, summary) {
  return {
    id: crypto.randomUUID(),
    role: "user",
    content: [{ type: "text", text }],
    source: {
      kind: LDVH_PLUGIN_SOURCE,
      plugin: LDVH_PLUGIN_SOURCE,
      form: "notice",
      summary
    }
  };
}

export function createPreStepHandler(agent, { isGoverned, channel, noticeText, noticeSummary, suppressUngovernedRow, onTurnStart, recallRow, recallSummary, normDirectoryRow, normDirectorySummary, pathRecallRow, pathRecallSummary } = {}) {
  const agentId = agent?.id ?? agent?.session?.header?.id;
  const state = channel ?? { primePending: false, lastDigest: null };
  const getNormDirectoryRow = typeof normDirectoryRow === "function" ? normDirectoryRow : null;
  const normDirectoryLabel = typeof normDirectorySummary === "string" && normDirectorySummary !== "" ? normDirectorySummary : null;
  const getPathRecallRow = typeof pathRecallRow === "function" ? pathRecallRow : null;
  const pathRecallLabel = typeof pathRecallSummary === "string" && pathRecallSummary !== "" ? pathRecallSummary : "LDVH 路径提醒";
  const getNoticeText = typeof noticeText === "function" ? noticeText : () => null;
  const shouldSuppressRow = typeof suppressUngovernedRow === "function" ? suppressUngovernedRow : () => false;
  const runOnTurnStart = typeof onTurnStart === "function" ? onTurnStart : null;
  const getRecallRow = typeof recallRow === "function" ? recallRow : null;
  const recallLabel = typeof recallSummary === "function" ? recallSummary : () => recallSummary;
  return {
    prime() { state.primePending = true; },
    resetVisibility() {
      state.injectedIds = new Set();
      state.lastDigest = null;
      state.lastRecallDigest = null;
      state.lastNormDirectoryDigest = null;
    },
    async handler(payload, next) {
      if (payload?.agent !== undefined && agentId !== undefined && payload.agent.id !== agentId) return next();
      const decision = await next();
      if (decision.kind === "reject" || payload.signal?.aborted === true) return decision;
      const batch = Array.isArray(decision.messages) ? decision.messages : [];
      const extras = [];
      const alreadyHas = (text, summary) => batch.some((message) => {
        if (!isOwnMessage(message)) return false;
        if ((message?.source?.summary ?? null) !== summary) return false;
        const existing = Array.isArray(message.content)
          ? message.content.filter((part) => part?.type === "text").map((part) => part.text ?? "").join("")
          : "";
        return existing === text;
      });

      if (payload.step === 1) {
        if (runOnTurnStart !== null && isGoverned?.() === true) {
          try {
            await runOnTurnStart();
          } catch (error) {
            agent?.ctx?.logger?.warn?.(`ldvh: turn-start check failed: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        const currentNotice = getNoticeText();
        state.primePending = false;
        const suppressRow = shouldSuppressRow() === true;
        const noticeReady = currentNotice !== null && currentNotice !== "" && !suppressRow;
        if (suppressRow) state.lastDigest = null;
        const currentRecallLabel = recallLabel() ?? "双源召回 · 行动前候选";
        const isNoticeMessage = (message) => isOwnMessage(message)
          && !isRecallMessage(message, currentRecallLabel);
        const inBatch = batch.find(isNoticeMessage);
        noteOwnMessages(state, batch);
        const everInjected = state.injectedIds !== undefined && state.injectedIds.size > 0;
        const changed = noticeReady && currentNotice !== state.lastDigest;
        const noticeSummaryText = (typeof noticeSummary === "function" ? noticeSummary() : noticeSummary) ?? "LDVH 管辖判定";
        if (noticeReady && (!everInjected || changed)) {
          state.lastDigest = currentNotice;
          if (!alreadyHas(currentNotice, noticeSummaryText)) {
            extras.push(createPluginMessage(currentNotice, noticeSummaryText));
          }
        } else if (noticeReady && inBatch !== undefined) {
          inBatch.content = [{ type: "text", text: currentNotice }];
        }
        if (getRecallRow !== null) {
          let recall = null;
          try {
            recall = await getRecallRow({ userText: currentUserText(batch, isOwnMessage) });
          } catch (error) {
            agent?.ctx?.logger?.warn?.(`ldvh: recall injection failed: ${error instanceof Error ? error.message : String(error)}`);
          }
          if (recall !== null && recall?.inject === true && typeof recall.text === "string" && recall.text !== "") {
            const label = recallLabel() ?? "双源召回 · 行动前候选";
            const recallAlreadyInBatch = alreadyHas(recall.text, label);
            if (recall.digest !== state.lastRecallDigest) {
              state.lastRecallDigest = recall.digest;
              if (!recallAlreadyInBatch) {
                extras.push(createPluginMessage(recall.text, label));
              }
            } else {
              const priorRecall = batch.find((m) => isRecallMessage(m, label));
              if (priorRecall !== undefined) {
                priorRecall.content = [{ type: "text", text: recall.text }];
              }
            }
          }
        }
        if (getNormDirectoryRow !== null) {
          let directoryRow = null;
          try {
            directoryRow = await getNormDirectoryRow({ userText: currentUserText(batch, isOwnMessage) });
          } catch (error) {
            agent?.ctx?.logger?.warn?.(`ldvh: norm-directory injection failed: ${error instanceof Error ? error.message : String(error)}`);
          }
          if (directoryRow !== null && directoryRow?.inject === true && typeof directoryRow.text === "string" && directoryRow.text !== "") {
            const label = normDirectoryLabel ?? NORM_DIRECTORY_SECTION_NAME;
            if (directoryRow.digest !== state.lastNormDirectoryDigest) {
              state.lastNormDirectoryDigest = directoryRow.digest;
              if (!alreadyHas(directoryRow.text, label)) {
                extras.push(createPluginMessage(directoryRow.text, label));
              }
            }
          }
        }
      }

      if (payload.step >= 1 && getPathRecallRow !== null) {
        let pathRow = null;
        try {
          pathRow = await getPathRecallRow({ step: payload.step, messages: batch });
        } catch (error) {
          agent?.ctx?.logger?.warn?.(`ldvh: path-recall injection failed: ${error instanceof Error ? error.message : String(error)}`);
        }
        if (pathRow !== null && pathRow?.inject === true && typeof pathRow.text === "string" && pathRow.text !== "") {
          if (!alreadyHas(pathRow.text, pathRecallLabel)) {
            extras.push(createPluginMessage(pathRow.text, pathRecallLabel));
          }
        }
      }

      if (extras.length > 0) {
        noteOwnMessages(state, extras);
        return { kind: "enter", messages: [...batch, ...extras] };
      }
      return decision;
    }
  };
}

const DSH_EXTENSIONLESS_FILES = new Set(["Dockerfile", "Makefile", "Jenkinsfile", "Procfile", "Rakefile", "Gemfile"]);

/**
 * 从 DSH step 上下文消息列表的 toolCalls/文本中提取本次触及的文件路径与写片段。
 */
export function extractPathsAndSnippetsFromMessages(messages) {
  const paths = new Set();
  const snippets = [];
  for (const msg of Array.isArray(messages) ? messages : []) {
    const calls = Array.isArray(msg?.toolCalls) ? msg.toolCalls : [];
    for (const tc of calls) {
      const args = tc?.args && typeof tc.args === "object" ? tc.args : {};
      for (const k of ["Path", "path", "TargetFile", "target_file"]) {
        if (typeof args[k] === "string" && args[k].trim()) paths.add(args[k].trim());
      }
      for (const k of ["Content", "content", "CodeContent", "Replacement", "ReplacementContent"]) {
        if (typeof args[k] === "string" && args[k].trim()) snippets.push(args[k].slice(0, 2000));
      }
    }
    const contentText = typeof msg?.content === "string"
      ? msg.content
      : (Array.isArray(msg?.content) ? msg.content.map((c) => c?.text ?? "").join("\n") : "");
    for (const m of contentText.matchAll(/(?<![:/A-Za-z0-9_])((?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+(?:\.[A-Za-z0-9]{1,12})?)/g)) {
      if (!m[1].startsWith("http")) paths.add(m[1]);
    }
    for (const name of DSH_EXTENSIONLESS_FILES) {
      if (new RegExp(`\\b${name}\\b`).test(contentText)) paths.add(name);
    }
  }
  return { paths: [...paths].slice(0, 20), snippets: snippets.slice(-6) };
}
