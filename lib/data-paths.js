import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { withFileLock, writeFileAtomic } from "./atomic-write.js";

export const DEFAULT_PLUGIN_SETTINGS = Object.freeze({
  webEnabled: true,
  showInConversationTab: true,
  showInSidebarTab: true,
  injectionBudgetTier: 10,
  preActionReviewAskEnabled: false,
  postWorkReviewAskEnabled: false,
  researchConsultAskEnabled: false,
  reviewAskSilentRunEnabled: false,
  experienceAccumulationEnabled: true,
  // 倒计时只在宿主提供 userQuestions.askTimed 时生效（DSH 独有）；
  // 其它宿主读到这两个键也不改变行为，接缝返回 null 时请求退回普通 ask。
  reviewAskTimeoutEnabled: false,
  reviewAskTimeoutSeconds: 30,
});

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

/**
 * 读取 ${PLUGIN_DATA}/ldvh/settings.yaml，缺失时回落默认配置。
 */
export async function readPluginSettings(dataPath = createDataPathResolver()) {
  const filePath = dataPath("ldvh", "settings.yaml");
  try {
    const raw = await readFile(filePath, "utf8");
    const parsed = parseYaml(raw);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { ...DEFAULT_PLUGIN_SETTINGS, ...parsed };
    }
    return { ...DEFAULT_PLUGIN_SETTINGS };
  } catch (error) {
    if (error?.code === "ENOENT") return { ...DEFAULT_PLUGIN_SETTINGS };
    throw error;
  }
}

/**
 * 原子写入 ${PLUGIN_DATA}/ldvh/settings.yaml。
 */
export async function writePluginSettings(dataPath = createDataPathResolver(), patch = {}) {
  const filePath = dataPath("ldvh", "settings.yaml");
  return withFileLock(filePath, async () => {
    const current = await readPluginSettings(dataPath).catch(() => ({ ...DEFAULT_PLUGIN_SETTINGS }));
    const next = { ...current, ...(patch && typeof patch === "object" ? patch : {}) };
    await writeFileAtomic(filePath, stringifyYaml(next), { mode: 0o600, dirMode: 0o700 });
    return next;
  });
}
