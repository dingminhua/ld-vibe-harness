import { homedir } from "node:os";
import { join, resolve } from "node:path";

/**
 * 解析 LDVH 共享数据根目录。优先级：LDVH_DATA_DIR -> ~/.ldvh。
 * 刻意不读取宿主注入的 PLUGIN_DATA：Antigravity 只向 Hook 注入它而不向 MCP 注入，
 * 采用它会让同一宿主内的 Hook 与 MCP 分库；三宿主与 CLI 统一共享 ~/.ldvh，隔离请用 LDVH_DATA_DIR。
 */
export function resolvePluginDataRoot() {
  const fromEnv = process.env.LDVH_DATA_DIR;
  if (typeof fromEnv === "string" && fromEnv.trim().length > 0) {
    return resolve(fromEnv.trim());
  }
  return join(homedir(), ".ldvh");
}

/**
 * 构造与原 dshHomePath(...segments) 签名完全兼容的数据路径解析器。
 */
export function createDataPathResolver(baseDir = resolvePluginDataRoot()) {
  const root = resolve(baseDir);
  return (...segments) => join(root, ...segments);
}
