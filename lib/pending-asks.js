import { readdir, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { withFileLock, writeFileAtomic } from "./atomic-write.js";
import { createDataPathResolver } from "./data-paths.js";

export const PENDING_ASKS_SUBDIR = "pending-asks";
export const VALID_REVIEW_DECISIONS = new Set(["review", "self-review", "skip"]);
const PRUNE_AFTER_MS = 24 * 60 * 60 * 1000;
const DEFAULT_WAIT_POLL_MS = 200;
const DEFAULT_MAX_WAIT_MS = 30 * 60 * 1000;

function resolveDataPath(dataPath) {
  return typeof dataPath === "function" ? dataPath : createDataPathResolver();
}

export function sanitizeRequestId(raw) {
  const id = typeof raw === "string" ? raw.trim() : "";
  if (id.length === 0 || id.length > 128 || !/^[A-Za-z0-9._-]+$/.test(id)) {
    return null;
  }
  return id;
}

export function pendingAskFilePath(dataPath, requestId) {
  const safeId = sanitizeRequestId(requestId);
  if (safeId === null) {
    throw new Error(`invalid pending-ask requestId: ${JSON.stringify(requestId)}`);
  }
  const dp = resolveDataPath(dataPath);
  return join(dp("ldvh", PENDING_ASKS_SUBDIR), `${safeId}.json`);
}

async function readPendingAskRaw(filePath) {
  try {
    const raw = await readFile(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

async function pruneOldPendingAsks(dir) {
  let names;
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  const cutoff = Date.now() - PRUNE_AFTER_MS;
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const full = join(dir, name);
    try {
      const rec = await readPendingAskRaw(full);
      const refAt = Number(rec?.answeredAt ?? rec?.timedOutAt ?? rec?.createdAt ?? 0);
      if (Number.isFinite(refAt) && refAt > 0 && refAt < cutoff) {
        await unlink(full).catch(() => {});
      }
    } catch {
      // ignore
    }
  }
}

export async function createPendingAsk(dataPath, input) {
  const dp = resolveDataPath(dataPath);
  const requestId = sanitizeRequestId(input?.requestId)
    ?? `review-ask-${String(input?.fingerprint ?? "").slice(0, 16) || Date.now().toString(36)}`;
  const filePath = pendingAskFilePath(dp, requestId);
  const timeoutSeconds = [10, 30, 60].includes(Number(input?.timeoutSeconds))
    ? Number(input.timeoutSeconds)
    : 30;
  const now = Date.now();
  const record = {
    requestId,
    fingerprint: String(input?.fingerprint ?? ""),
    point: String(input?.point ?? "post-work"),
    task: input?.task ?? null,
    conclusionSummary: String(input?.conclusionSummary ?? ""),
    question: String(input?.question ?? ""),
    options: Array.isArray(input?.options) ? [...input.options] : ["代理复核", "主控自查", "直接推进"],
    timeoutSeconds,
    status: "counting",
    decision: null,
    createdAt: now,
    cardShownAt: null,
    expiresAt: now + timeoutSeconds * 1000,
    pausedAt: null,
    answeredAt: null,
    timedOutAt: null,
  };
  await withFileLock(filePath, async () => {
    await writeFileAtomic(filePath, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 });
  });
  await pruneOldPendingAsks(dp("ldvh", PENDING_ASKS_SUBDIR)).catch(() => {});
  return record;
}

export async function getPendingAsk(dataPath, requestId) {
  const safeId = sanitizeRequestId(requestId);
  if (safeId === null) return null;
  const filePath = pendingAskFilePath(dataPath, safeId);
  return readPendingAskRaw(filePath);
}

/**
 * 卡片首次在对话流中渲染展示时记录 cardShownAt，并把 counting 的截止时间对齐为完整的 timeoutSeconds，
 * 避免工具编排与模型输出耗时吃掉前几秒倒计时。仅首次展示刷新一次，绝不重复续命。
 */
export async function markPendingAskCardShown(dataPath, requestId) {
  const safeId = sanitizeRequestId(requestId);
  if (safeId === null) return null;
  const filePath = pendingAskFilePath(dataPath, safeId);
  return withFileLock(filePath, async () => {
    const cur = await readPendingAskRaw(filePath);
    if (!cur) return null;
    if (cur.status !== "counting") return cur;
    const now = Date.now();
    if (typeof cur.cardShownAt !== "number") {
      const timeoutSeconds = [10, 30, 60].includes(Number(cur.timeoutSeconds))
        ? Number(cur.timeoutSeconds)
        : 30;
      const next = {
        ...cur,
        cardShownAt: now,
        expiresAt: now + timeoutSeconds * 1000,
      };
      await writeFileAtomic(filePath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 });
      return next;
    }
    if (typeof cur.expiresAt === "number" && now >= cur.expiresAt) {
      const next = {
        ...cur,
        status: "timed_out",
        decision: null,
        timedOutAt: now,
      };
      await writeFileAtomic(filePath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 });
      return next;
    }
    return cur;
  });
}

/**
 * 用户点击「取消倒计时，等待我决策」：将 counting 状态原子切换为 paused，阻止超时自动推进。
 */
export async function pausePendingAsk(dataPath, requestId) {
  const filePath = pendingAskFilePath(dataPath, requestId);
  return withFileLock(filePath, async () => {
    const cur = await readPendingAskRaw(filePath);
    if (!cur) return null;
    if (cur.status !== "counting") return cur;
    const next = {
      ...cur,
      status: "paused",
      pausedAt: Date.now(),
    };
    await writeFileAtomic(filePath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 });
    return next;
  });
}

export async function decidePendingAsk(dataPath, requestId, decision) {
  if (!VALID_REVIEW_DECISIONS.has(decision)) {
    throw new Error(`invalid decision: ${JSON.stringify(decision)}`);
  }
  const filePath = pendingAskFilePath(dataPath, requestId);
  return withFileLock(filePath, async () => {
    const cur = await readPendingAskRaw(filePath);
    if (!cur) return null;
    if (cur.status === "answered" || cur.status === "timed_out") return cur;
    const next = {
      ...cur,
      status: "answered",
      decision,
      answeredAt: Date.now(),
    };
    await writeFileAtomic(filePath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 });
    return next;
  });
}

/**
 * 仅当处于 counting 状态且已到期时标记为 timed_out；若用户已点击暂停（paused）则绝不超时。
 */
export async function timeoutPendingAsk(dataPath, requestId) {
  const filePath = pendingAskFilePath(dataPath, requestId);
  return withFileLock(filePath, async () => {
    const cur = await readPendingAskRaw(filePath);
    if (!cur) return null;
    if (cur.status !== "counting") return cur;
    const next = {
      ...cur,
      status: "timed_out",
      decision: null,
      timedOutAt: Date.now(),
    };
    await writeFileAtomic(filePath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 });
    return next;
  });
}

export async function waitPendingAsk(
  dataPath,
  requestId,
  { pollMs = DEFAULT_WAIT_POLL_MS, maxWaitMs = DEFAULT_MAX_WAIT_MS } = {},
) {
  const deadline = Date.now() + maxWaitMs;
  for (;;) {
    const cur = await getPendingAsk(dataPath, requestId);
    if (!cur) {
      return { requestId, status: "timed_out", decision: null, reason: "pending_ask_missing" };
    }
    if (cur.status === "answered" || cur.status === "timed_out") {
      return cur;
    }
    if (cur.status === "counting" && typeof cur.expiresAt === "number" && Date.now() >= cur.expiresAt) {
      const updated = await timeoutPendingAsk(dataPath, requestId);
      if (updated && (updated.status === "timed_out" || updated.status === "answered")) {
        return updated;
      }
    }
    if (Date.now() >= deadline) {
      return { ...cur, status: "timed_out", decision: null, reason: "wait_limit_exceeded" };
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}
