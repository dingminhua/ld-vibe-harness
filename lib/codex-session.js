import { createReadStream } from "node:fs";
import { readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { createInterface } from "node:readline";

const THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const CODEX_ROUTE_EVENT = "codex/turn_context";
export const CODEX_ROUTE_SELECTION_RULE =
  "Codex records the provider in session_meta and the active model in the matching turn_context.";

function validId(id) {
  return typeof id === "string" && THREAD_ID.test(id);
}

export function codexHomeFromEnv(env = process.env) {
  return env.CODEX_HOME || join(homedir(), ".codex");
}

function rolloutDirectories(home, id) {
  const sessions = join(home, "sessions");
  const archived = join(home, "archived_sessions");
  if (id[14] !== "7") return [archived];
  // UUIDv7 encodes the start time. Check both UTC and local dates before the
  // recursive fallback, since the Codex writer uses the host's local time.
  const start = new Date(Number.parseInt(id.replaceAll("-", "").slice(0, 12), 16));
  const localDate = [start.getFullYear(), start.getMonth() + 1, start.getDate()]
    .map((value) => String(value).padStart(2, "0"));
  return [join(sessions, ...localDate), join(sessions, ...start.toISOString().slice(0, 10).split("-")), archived];
}

async function rolloutIn(directory, id, recursive = false) {
  const files = await readdir(directory, { withFileTypes: true, recursive }).catch(() => []);
  const matches = files.filter((file) => file.isFile() && file.name.startsWith("rollout-")
    && file.name.toLowerCase().endsWith(("-" + id + ".jsonl").toLowerCase()));
  return matches.length === 1 ? join(matches[0].parentPath ?? directory, matches[0].name) : null;
}

async function findRollout(home, id) {
  for (const directory of new Set(rolloutDirectories(home, id))) {
    const found = await rolloutIn(directory, id);
    if (found) return found;
  }
  return rolloutIn(join(home, "sessions"), id, true);
}

function isUsableRoutePart(value) {
  return typeof value === "string" && value.trim().length > 0 && !/[\r\n]/.test(value);
}

export async function readCodexSession({ id, turnId, home = codexHomeFromEnv(), includeTurnText = false } = {}) {
  if (!validId(id)) return { ok: false, reason: "Codex did not supply a valid thread id" };
  const path = await findRollout(home, id);
  if (!path) return { ok: false, reason: "no saved Codex transcript for this thread" };

  let session, turn, activeTurn;
  let assistant = "";
  let truncated = false;
  const lines = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (!line.includes('"session_meta"') && !line.includes('"turn_context"')
        && !(includeTurnText && (line.includes('"agent_message"') || line.includes('"assistant"')))) continue;
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      if (event?.type === "session_meta" && !session) session = event.payload;
      if (event?.type === "turn_context") {
        activeTurn = event.payload?.turn_id;
        if (turnId === undefined || activeTurn === turnId) {
          if (turn?.turn_id !== activeTurn) {
            assistant = "";
            truncated = false;
          }
          turn = event.payload;
        }
      }
      if (includeTurnText && turn && activeTurn === turn.turn_id) {
        const payload = event?.payload;
        const text = event?.type === "response_item" && payload?.type === "message" && payload.role === "assistant"
          && Array.isArray(payload.content)
          ? payload.content.filter((item) => item?.type === "output_text").map((item) => item.text).join("\n")
          : (event?.type === "event_msg" && payload?.type === "agent_message" ? payload.message : "");
        if (!text) continue;
        const combined = assistant + "\n" + text;
        if (combined.length > 12000) truncated = true;
        assistant = combined.slice(-12000);
      }
    }
  } catch {
    return { ok: false, reason: "the saved Codex transcript is unreadable" };
  } finally {
    lines.close();
  }

  const recordedId = session?.id ?? session?.session_id;
  if (!validId(recordedId) || recordedId.toLowerCase() !== id.toLowerCase()) {
    return { ok: false, reason: "Codex transcript identity does not match the tool's thread" };
  }
  const provider = turn?.model_provider ?? session.model_provider;
  const model = turn?.model;
  const cwd = turn?.cwd ?? session.cwd;
  if (!isUsableRoutePart(provider) || !isUsableRoutePart(model) || typeof cwd !== "string" || !isAbsolute(cwd)) {
    return { ok: false, reason: "the saved Codex turn has no verifiable provider, model and working directory" };
  }

  const subagent = session.source?.subagent;
  const spawn = subagent?.thread_spawn;
  return {
    ok: true,
    value: {
      id,
      cwd,
      turnId: turn.turn_id,
      transcriptPath: path,
      origin: subagent ? "subagent" : "root",
      parentSession: spawn?.parent_thread_id,
      agentRole: spawn?.agent_role,
      ...(includeTurnText ? { turnText: { ok: true, turn: turn.turn_id, assistant: assistant.trim(), truncated } } : {}),
      route: { provider, model, eventType: CODEX_ROUTE_EVENT },
    },
  };
}

export async function codexSessionForMcp(meta, { home, includeTurnText } = {}) {
  const turn = meta?.["x-codex-turn-metadata"];
  const id = meta?.threadId ?? turn?.thread_id;
  if (turn?.thread_id !== undefined && turn.thread_id !== id) {
    return { ok: false, reason: "Codex MCP thread identities disagree" };
  }
  const result = await readCodexSession({ id, turnId: turn?.turn_id, home, includeTurnText });
  if (result.ok && turn?.model !== undefined && turn.model !== result.value.route.model) {
    return { ok: false, reason: "Codex MCP model does not match the saved turn" };
  }
  return result;
}

export async function codexRouteFromShell({ cwd, env = process.env } = {}) {
  const id = env.CODEX_THREAD_ID || env.CODEX_SESSION_ID;
  if (!id) return null;
  const session = await readCodexSession({ id, home: codexHomeFromEnv(env) });
  if (!session.ok) return session;
  if (cwd !== undefined) {
    let relation;
    try {
      relation = relative(await realpath(cwd), await realpath(session.value.cwd));
    } catch {
      return { ok: false, reason: "could not verify the Codex thread's Git worktree" };
    }
    if (relation === ".." || relation.startsWith(".." + sep) || isAbsolute(relation)) {
      return { ok: false, reason: "the Codex thread does not belong to this Git worktree" };
    }
  }
  return { ok: true, value: session.value.route };
}
