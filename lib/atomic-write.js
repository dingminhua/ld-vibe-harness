import { mkdir, open, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

const RETRYABLE_FS_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 原子写入文件：先写入同目录临时文件，再 rename 覆盖目标文件（带 Windows 短暂占用重试）。
 */
export async function writeFileAtomic(filePath, content, { mode = 0o600, dirMode = 0o700 } = {}) {
  const parent = dirname(filePath);
  await mkdir(parent, { recursive: true, mode: dirMode });
  const tempPath = `${filePath}.tmp.${process.pid}.${randomUUID()}`;
  try {
    await writeFile(tempPath, content, { encoding: "utf8", mode });
    let lastError = null;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try {
        await rename(tempPath, filePath);
        return;
      } catch (error) {
        lastError = error;
        if (!RETRYABLE_FS_CODES.has(error?.code) || attempt === 5) throw error;
        await sleep(15 * (attempt + 1));
      }
    }
    if (lastError) throw lastError;
  } catch (error) {
    try { await unlink(tempPath); } catch { /* 清理临时文件失败忽略 */ }
    throw error;
  }
}

/**
 * 基于排他锁文件（open "wx"）的跨进程文件锁，支持超时与过期锁恢复。
 */
export async function withFileLock(filePath, fn, { timeoutMs = 10000, staleMs = 30000 } = {}) {
  const parent = dirname(filePath);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const lockPath = `${filePath}.lock`;
  const deadline = Date.now() + timeoutMs;
  let handle = null;

  while (handle === null) {
    try {
      handle = await open(lockPath, "wx", 0o600);
      await handle.writeFile(JSON.stringify({ pid: process.pid, at: Date.now() }), "utf8");
    } catch (error) {
      if (handle !== null) {
        try { await handle.close(); } catch { /* ignore */ }
        handle = null;
      }
      const retryable = error?.code === "EEXIST" || (process.platform === "win32" && error?.code === "EPERM");
      if (!retryable) throw error;

      // 检查锁文件是否已过期
      try {
        const info = await stat(lockPath);
        if (Date.now() - info.mtimeMs > staleMs) {
          await unlink(lockPath).catch(() => {});
          continue;
        }
      } catch (statError) {
        if (statError?.code === "ENOENT") continue;
      }

      if (Date.now() >= deadline) {
        const timeoutError = new Error(`Timed out waiting for file lock: ${lockPath}`);
        timeoutError.code = "ELOCKTIMEOUT";
        throw timeoutError;
      }
      await sleep(20 + Math.floor(Math.random() * 30));
    }
  }

  try {
    return await fn();
  } finally {
    try { await handle.close(); } catch { /* ignore */ }
    try { await unlink(lockPath); } catch { /* ignore */ }
  }
}
