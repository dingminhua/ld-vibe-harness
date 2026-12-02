import { readFile } from "node:fs/promises";
import { withFileLock, writeFileAtomic } from "./atomic-write.js";

export const GATE_EVENTS_RELATIVE_PATH = Object.freeze(["ldvh", "gate-events.jsonl"]);
export const MAX_GATE_EVENTS = 500;

const DETAIL_MAX_CHARS = 600;
const REFERENCE_FIELDS = ["turnId", "parentSessionId", "agentId"];
const IDENTITY_FIELDS = ["snapshotIdentity", "reviewContentIdentity"];
const OBJECT_UID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const SHA256 = /^[\da-f]{64}$/i;

function clip(value, max) {
  const text = typeof value === "string" ? value : String(value ?? "");
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function normalizeEvent(event) {
  const codes = Array.isArray(event?.codes)
    ? event.codes.filter((c) => typeof c === "string" && c.length > 0).map((c) => clip(c, 120))
    : [];
  const normalized = {
    at: typeof event?.at === "string" && event.at.length > 0 ? event.at : new Date().toISOString(),
    tool: clip(event?.tool ?? "unknown", 120),
    status: clip(event?.status ?? "unknown", 60),
    codes,
    detail: clip(event?.detail ?? "", DETAIL_MAX_CHARS),
    sessionId: clip(event?.sessionId ?? "", 120),
    cwd: clip(event?.cwd ?? "", 260),
    source: clip(event?.source ?? "unknown", 40),
  };
  if (typeof event?.durationMs === "number" && Number.isFinite(event.durationMs) && event.durationMs >= 0) {
    normalized.durationMs = Math.round(event.durationMs);
  }
  for (const field of REFERENCE_FIELDS) {
    if (typeof event?.[field] === "string" && event[field].trim()) normalized[field] = clip(event[field].trim(), 120);
  }
  if (typeof event?.objectUid === "string" && OBJECT_UID.test(event.objectUid)) {
    normalized.objectUid = event.objectUid.toLowerCase();
  }
  for (const field of IDENTITY_FIELDS) {
    if (typeof event?.[field] === "string" && SHA256.test(event[field])) normalized[field] = event[field].toLowerCase();
  }
  return normalized;
}

export function toolEventReferences(header, value) {
  const nativeSession = header?.codexSession?.value;
  const output = value?.envelope?.result;
  const review = output?.review_receipt ?? output?.receipt ?? output;
  return {
    turnId: nativeSession?.turnId ?? header?.turnId,
    parentSessionId: nativeSession?.parentSession ?? header?.parentSession,
    agentId: header?.origin === "subagent" ? header.id : undefined,
    objectUid: output?.object_uid ?? output?.object?.object_uid ?? output?.frontmatter?.object_uid,
    snapshotIdentity: output?.snapshot_identity,
    reviewContentIdentity: output?.content_identity ?? output?.review_handoff?.content_identity
      ?? output?.handoff?.content_identity ?? review?.content_identity ?? review?.reviewed_content_identity,
  };
}

function parseLines(text) {
  const events = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) events.push(parsed);
    } catch {
      // 跳过损坏行
    }
  }
  return events;
}

/**
 * 追加一条门禁/工具事件到 `${数据根}/ldvh/gate-events.jsonl`，环形保留最近 MAX_GATE_EVENTS 条。
 * 写入失败不得影响主流程，因此调用方应忽略返回的 ok=false。
 */
export async function appendGateEvent(dataPath, event) {
  if (process.env.LDVH_DISABLE_GATE_EVENTS === "1") {
    return { ok: true, skipped: true };
  }
  try {
    const filePath = dataPath(...GATE_EVENTS_RELATIVE_PATH);
    const normalized = normalizeEvent(event);
    return await withFileLock(filePath, async () => {
      let existing = [];
      try {
        existing = parseLines(await readFile(filePath, "utf8"));
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
      existing.push(normalized);
      const kept = existing.slice(-MAX_GATE_EVENTS);
      await writeFileAtomic(filePath, `${kept.map((e) => JSON.stringify(e)).join("\n")}\n`, {
        mode: 0o600,
        dirMode: 0o700,
      });
      return { ok: true, count: kept.length };
    });
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) };
  }
}

/**
 * 容错读取事件账；缺失或不可读时返回空数组。
 */
export async function readGateEvents(dataPath, { limit = MAX_GATE_EVENTS } = {}) {
  try {
    const text = await readFile(dataPath(...GATE_EVENTS_RELATIVE_PATH), "utf8");
    const events = parseLines(text);
    return limit > 0 ? events.slice(-limit) : events;
  } catch {
    return [];
  }
}

/**
 * 原子清空 `${数据根}/ldvh/gate-events.jsonl`。
 */
export async function clearGateEvents(dataPath) {
  try {
    const filePath = dataPath(...GATE_EVENTS_RELATIVE_PATH);
    return await withFileLock(filePath, async () => {
      await writeFileAtomic(filePath, "", {
        mode: 0o600,
        dirMode: 0o700,
      });
      return { ok: true };
    });
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) };
  }
}
