import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { withFileLock, writeFileAtomic } from "./atomic-write.js";

function statsFilePath({ dataPath, projectId }) {
  if (typeof dataPath !== "function" || typeof projectId !== "string") {
    return null;
  }
  const trimmed = projectId.trim();
  if (trimmed === "" || trimmed === "." || trimmed === ".." || /[\\/\0]/.test(trimmed)) {
    return null;
  }
  return dataPath("ldvh", "projects", trimmed, "pitfall-stats.json");
}

function emptyStats() {
  return { version: 1, pits: {} };
}

function normalizeStats(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.pits !== "object" || raw.pits === null) {
    return emptyStats();
  }
  const pits = {};
  for (const [uid, entry] of Object.entries(raw.pits)) {
    if (typeof uid !== "string" || uid.trim() === "" || !entry || typeof entry !== "object") continue;
    const count = Number(entry.hit_count);
    pits[uid] = {
      hit_count: Number.isFinite(count) && count >= 0 ? Math.trunc(count) : 0,
      last_hit_at: typeof entry.last_hit_at === "string" ? entry.last_hit_at : null,
    };
  }
  return { version: 1, pits };
}

/**
 * 读取指定项目本机 Pitfall 命中统计；文件不存在或损坏时安全回落为空统计。
 */
export async function readPitfallStats({ dataPath, projectId } = {}) {
  const filePath = statsFilePath({ dataPath, projectId });
  if (!filePath) return emptyStats();
  try {
    const raw = JSON.parse(await readFile(filePath, "utf8"));
    return normalizeStats(raw);
  } catch {
    return emptyStats();
  }
}

/**
 * 在本机 ~/.ldvh/projects/<id>/pitfall-stats.json 原子累加一次命中统计（不污染 Git 仓）。
 */
export async function recordPitfallHits({ dataPath, projectId, uids, now = () => new Date().toISOString() } = {}) {
  const filePath = statsFilePath({ dataPath, projectId });
  if (!filePath) return { ok: false, skipped: "missing_scope" };
  const cleanUids = [...new Set(
    (Array.isArray(uids) ? uids : [])
      .filter((u) => typeof u === "string" && u.trim() !== "")
      .map((u) => u.trim()),
  )];
  if (cleanUids.length === 0) return { ok: true, updated: 0 };

  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
  const timestamp = typeof now === "function" ? now() : String(now);
  return withFileLock(filePath, async () => {
    const current = await readPitfallStats({ dataPath, projectId });
    for (const uid of cleanUids) {
      const prev = current.pits[uid];
      current.pits[uid] = {
        hit_count: (prev?.hit_count ?? 0) + 1,
        last_hit_at: timestamp,
      };
    }
    await writeFileAtomic(filePath, `${JSON.stringify(current, null, 2)}\n`, {
      mode: 0o600,
      dirMode: 0o700,
    });
    return { ok: true, updated: cleanUids.length, filePath };
  }, { timeoutMs: 2000, staleMs: 5000 });
}
