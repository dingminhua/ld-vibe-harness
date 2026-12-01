import { readFile } from "node:fs/promises";
import { withFileLock, writeFileAtomic } from "./atomic-write.js";

export const GATE_EVENTS_RELATIVE_PATH = Object.freeze(["ldvh", "gate-events.jsonl"]);
export const MAX_GATE_EVENTS = 500;

const DETAIL_MAX_CHARS = 600;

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
  return normalized;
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
