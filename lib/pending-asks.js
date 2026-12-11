import { readdir, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { withFileLock, writeFileAtomic } from "./atomic-write.js";
import { createDataPathResolver } from "./data-paths.js";

export const PENDING_ASKS_SUBDIR = "pending-asks";
export const VALID_REVIEW_DECISIONS = new Set(["review", "self-review", "skip"]);
const PRUNE_AFTER_MS = 24 * 60 * 60 * 1000;
const DEFAULT_WAIT_POLL_MS = 200;
const DEFAULT_MAX_WAIT_MS = 30 * 60 * 1000;
export const DEFAULT_RENDER_GRACE_MS = 15 * 1000;
export const DEFAULT_PENDING_CARD_GRACE_MS = 120 * 1000;

function resolveDataPath(dataPath) {
  return typeof dataPath === "function" ? dataPath : createDataPathResolver();
}

function normalizeTimeoutSeconds(raw) {
  return [10, 30, 60].includes(Number(raw)) ? Number(raw) : 30;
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

/**
 * 为返回给前端的记录附加 serverNow 与基于服务端时钟计算的 remainingMs，
 * 前端使用单调时钟 performance.now() 从 remainingMs 递减，彻底免疫客户端与服务端时钟漂移。
 */
export function enrichPendingAskSnapshot(record, now = Date.now()) {
  if (!record || typeof record !== "object") return null;
  const timeoutSeconds = normalizeTimeoutSeconds(record.timeoutSeconds);
  let remainingMs = 0;
  if (record.status === "counting" && typeof record.expiresAt === "number") {
    remainingMs = Math.max(0, record.expiresAt - now);
  } else if (record.status === "pending_card" || record.status === "awaiting_render") {
    remainingMs = timeoutSeconds * 1000;
  }
  return {
    ...record,
    serverNow: now,
    remainingMs,
  };
}

/**
 * 阶段 1（pending_card）：创建把关请示记录。
 * 此时卡片尚未展示给用户，绝不开始倒计时，避免模型在展卡前切 Plan Mode / 读工具定义 / 排队耗尽倒计时。
 */
export async function createPendingAsk(dataPath, input) {
  const dp = resolveDataPath(dataPath);
  const requestId = sanitizeRequestId(input?.requestId)
    ?? `review-ask-${String(input?.fingerprint ?? "").slice(0, 16) || Date.now().toString(36)}`;
  const filePath = pendingAskFilePath(dp, requestId);
  const timeoutSeconds = normalizeTimeoutSeconds(input?.timeoutSeconds);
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
    status: "pending_card",
    decision: null,
    createdAt: now,
    cardDispatchedAt: null,
    cardShownAt: null,
    renderGraceDeadline: null,
    countdownStartedAt: null,
    expiresAt: null,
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
 * 阶段 2（awaiting_render）：MCP Server 收到 ldvh_review_ask_card 展卡调用时推进状态并登记渲染宽限期。
 * 此时仍不扣减用户倒计时，等待浏览器卡片完成渲染后触发 startPendingAskCountdown；
 * 若处于后台挂机无人查看导致未渲染，宽限期（默认 15s）后由后台自动启动足额倒计时，防止卡死。
 * 仅首次派发展卡时写入一次，绝不重复续命。
 */
export async function markPendingAskCardShown(
  dataPath,
  requestId,
  { renderGraceMs = DEFAULT_RENDER_GRACE_MS } = {},
) {
  const safeId = sanitizeRequestId(requestId);
  if (safeId === null) return null;
  const filePath = pendingAskFilePath(dataPath, safeId);
  return withFileLock(filePath, async () => {
    const cur = await readPendingAskRaw(filePath);
    if (!cur) return null;
    const now = Date.now();
    if (cur.status === "pending_card") {
      const graceMs = Number.isFinite(renderGraceMs) && renderGraceMs >= 0 ? renderGraceMs : DEFAULT_RENDER_GRACE_MS;
      const next = {
        ...cur,
        status: "awaiting_render",
        cardDispatchedAt: now,
        cardShownAt: now,
        renderGraceDeadline: now + graceMs,
      };
      await writeFileAtomic(filePath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 });
      return next;
    }
    if (cur.status === "counting" && typeof cur.expiresAt === "number" && now >= cur.expiresAt) {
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
 * 阶段 3（counting）：浏览器卡片真正渲染到用户眼前并完成握手（或渲染宽限期满兜底）时，
 * 正式起算完整足额的 timeoutSeconds 倒计时。幂等：已进入 counting/paused/answered/timed_out 时不再续命。
 */
export async function startPendingAskCountdown(dataPath, requestId) {
  const safeId = sanitizeRequestId(requestId);
  if (safeId === null) return null;
  const filePath = pendingAskFilePath(dataPath, safeId);
  return withFileLock(filePath, async () => {
    const cur = await readPendingAskRaw(filePath);
    if (!cur) return null;
    if (cur.status !== "pending_card" && cur.status !== "awaiting_render") {
      return cur;
    }
    const now = Date.now();
    const timeoutSeconds = normalizeTimeoutSeconds(cur.timeoutSeconds);
    const next = {
      ...cur,
      status: "counting",
      cardDispatchedAt: typeof cur.cardDispatchedAt === "number" ? cur.cardDispatchedAt : now,
      cardShownAt: typeof cur.cardShownAt === "number" ? cur.cardShownAt : now,
      countdownStartedAt: now,
      expiresAt: now + timeoutSeconds * 1000,
    };
    await writeFileAtomic(filePath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 });
    return next;
  });
}

/**
 * 用户点击「取消倒计时，等待我决策」：将任意未决态原子切换为 paused，永久阻止超时自动推进。
 */
export async function pausePendingAsk(dataPath, requestId) {
  const filePath = pendingAskFilePath(dataPath, requestId);
  return withFileLock(filePath, async () => {
    const cur = await readPendingAskRaw(filePath);
    if (!cur) return null;
    if (cur.status !== "pending_card" && cur.status !== "awaiting_render" && cur.status !== "counting") {
      return cur;
    }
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
 * 仅当处于 counting 状态且（force=true 或服务端时钟确实已到达 expiresAt）时标记为 timed_out。
 * 未展卡（pending_card）、待渲染（awaiting_render）、已暂停（paused）或尚未到期时，一律拒绝提前超时。
 */
export async function timeoutPendingAsk(dataPath, requestId, { force = false, reason = null } = {}) {
  const filePath = pendingAskFilePath(dataPath, requestId);
  return withFileLock(filePath, async () => {
    const cur = await readPendingAskRaw(filePath);
    if (!cur) return null;
    const now = Date.now();
    if (cur.status === "answered" || cur.status === "timed_out" || cur.status === "paused") {
      return cur;
    }
    if (!force) {
      if (cur.status !== "counting") return cur;
      if (typeof cur.expiresAt !== "number" || now < cur.expiresAt) return cur;
    }
    const next = {
      ...cur,
      status: "timed_out",
      decision: null,
      timedOutAt: now,
      ...(typeof reason === "string" && reason.length > 0 ? { reason } : {}),
    };
    await writeFileAtomic(filePath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 });
    return next;
  });
}

export async function waitPendingAsk(
  dataPath,
  requestId,
  {
    pollMs = DEFAULT_WAIT_POLL_MS,
    maxWaitMs = DEFAULT_MAX_WAIT_MS,
    pendingCardGraceMs = DEFAULT_PENDING_CARD_GRACE_MS,
    renderGraceMs = DEFAULT_RENDER_GRACE_MS,
  } = {},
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
    const now = Date.now();
    if (cur.status === "pending_card") {
      const createdAt = typeof cur.createdAt === "number" ? cur.createdAt : now;
      if (now >= createdAt + pendingCardGraceMs) {
        const forced = await timeoutPendingAsk(dataPath, requestId, { force: true, reason: "card_never_shown" });
        if (forced && (forced.status === "timed_out" || forced.status === "answered")) {
          return forced;
        }
      }
    } else if (cur.status === "awaiting_render") {
      const fallbackAt = typeof cur.renderGraceDeadline === "number"
        ? cur.renderGraceDeadline
        : ((typeof cur.cardDispatchedAt === "number" ? cur.cardDispatchedAt : now) + renderGraceMs);
      if (now >= fallbackAt) {
        await startPendingAskCountdown(dataPath, requestId);
      }
    } else if (cur.status === "counting" && typeof cur.expiresAt === "number" && now >= cur.expiresAt) {
      const updated = await timeoutPendingAsk(dataPath, requestId);
      if (updated && (updated.status === "timed_out" || updated.status === "answered")) {
        return updated;
      }
    }
    if (now >= deadline) {
      return { ...cur, status: "timed_out", decision: null, reason: "wait_limit_exceeded" };
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}
