import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { withFileLock, writeFileAtomic } from "./atomic-write.js";

const VALID_PRIORITIES = new Set(["P0", "P1", "P2", "P3"]);

function inboxFilePath({ dataPath, projectId }) {
  if (typeof dataPath !== "function" || typeof projectId !== "string" || projectId.trim() === "") {
    return null;
  }
  return dataPath("ldvh", "projects", projectId.trim(), "intent-inbox.json");
}

function emptyInbox() {
  return { version: 1, drafts: [] };
}

function cleanPathsList(paths) {
  if (!Array.isArray(paths)) return [];
  return [...new Set(paths.filter((p) => typeof p === "string" && p.trim().length > 0).map((p) => p.trim()))];
}

function normalizeDraft(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.draft_id !== "string" || typeof raw.title !== "string") {
    return null;
  }
  return {
    draft_id: raw.draft_id,
    title: raw.title.trim(),
    ...(VALID_PRIORITIES.has(raw.priority) ? { priority: raw.priority } : {}),
    paths: cleanPathsList(raw.paths),
    body: typeof raw.body === "string" ? raw.body : "",
    status: raw.status === "dismissed" ? "dismissed" : "pending",
    source_conversation: typeof raw.source_conversation === "string" ? raw.source_conversation : null,
    created_at: typeof raw.created_at === "string" ? raw.created_at : new Date().toISOString(),
  };
}

async function readInboxUnsafe(filePath) {
  try {
    const parsed = JSON.parse(await readFile(filePath, "utf8"));
    const drafts = (Array.isArray(parsed?.drafts) ? parsed.drafts : [])
      .map(normalizeDraft)
      .filter(Boolean);
    return { version: 1, drafts };
  } catch {
    return emptyInbox();
  }
}

async function writeInboxUnsafe(filePath, data) {
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
  await writeFileAtomic(filePath, `${JSON.stringify({ version: 1, drafts: data.drafts }, null, 2)}\n`, {
    mode: 0o600,
    dirMode: 0o700,
  });
}

export async function listInboxDrafts({ dataPath, projectId, includeDismissed = false } = {}) {
  const filePath = inboxFilePath({ dataPath, projectId });
  if (!filePath) return [];
  const data = await readInboxUnsafe(filePath);
  return includeDismissed ? data.drafts : data.drafts.filter((d) => d.status === "pending");
}

export async function proposeInboxDraft({
  dataPath,
  projectId,
  title,
  priority,
  paths = [],
  body = "",
  sourceConversation = null,
} = {}) {
  const filePath = inboxFilePath({ dataPath, projectId });
  if (!filePath) return { ok: false, error: { code: "invalid_request", message: "dataPath and projectId are required" } };
  const cleanTitle = typeof title === "string" ? title.trim() : "";
  if (!cleanTitle) return { ok: false, error: { code: "intent/title_required", message: "title is required" } };
  if (cleanTitle.length > 50) {
    return { ok: false, error: { code: "intent/title_too_long", message: `title must be ≤ 50 characters, got ${cleanTitle.length}` } };
  }
  if (priority !== undefined && !VALID_PRIORITIES.has(priority)) {
    return { ok: false, error: { code: "intent/priority_invalid", message: "priority must be P0/P1/P2/P3" } };
  }

  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
  return withFileLock(filePath, async () => {
    const data = await readInboxUnsafe(filePath);
    const existing = data.drafts.find(
      (d) => d.status === "pending" && d.title.toLowerCase() === cleanTitle.toLowerCase(),
    );
    if (existing) {
      return { ok: true, value: { draft: existing, deduplicated: true, filePath } };
    }
    const draft = {
      draft_id: randomUUID(),
      title: cleanTitle,
      ...(priority ? { priority } : {}),
      paths: cleanPathsList(paths),
      body: typeof body === "string" ? body.trim() : "",
      status: "pending",
      source_conversation: typeof sourceConversation === "string" && sourceConversation.trim() ? sourceConversation.trim() : null,
      created_at: new Date().toISOString(),
    };
    data.drafts.push(draft);
    await writeInboxUnsafe(filePath, data);
    return { ok: true, value: { draft, deduplicated: false, filePath } };
  }, { timeoutMs: 2000, staleMs: 5000 });
}

export async function dismissInboxDraft({ dataPath, projectId, draftId } = {}) {
  const filePath = inboxFilePath({ dataPath, projectId });
  if (!filePath || typeof draftId !== "string" || draftId.trim() === "") {
    return { ok: false, error: { code: "invalid_request", message: "draftId is required" } };
  }
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
  return withFileLock(filePath, async () => {
    const data = await readInboxUnsafe(filePath);
    const idx = data.drafts.findIndex((d) => d.draft_id === draftId.trim());
    if (idx === -1) {
      return { ok: false, error: { code: "intent/draft_not_found", message: `draft "${draftId}" not found` } };
    }
    const [removed] = data.drafts.splice(idx, 1);
    await writeInboxUnsafe(filePath, data);
    return { ok: true, value: { draft: removed } };
  }, { timeoutMs: 2000, staleMs: 5000 });
}

export async function getInboxDraft({ dataPath, projectId, draftId } = {}) {
  if (typeof draftId !== "string" || draftId.trim() === "") return null;
  const drafts = await listInboxDrafts({ dataPath, projectId, includeDismissed: false });
  return drafts.find((d) => d.draft_id === draftId.trim()) ?? null;
}

export async function takeInboxDraft({ dataPath, projectId, draftId } = {}) {
  return dismissInboxDraft({ dataPath, projectId, draftId });
}
