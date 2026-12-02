import { readFile } from "node:fs/promises";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { withFileLock, writeFileAtomic } from "./atomic-write.js";
import { createDataPathResolver, resolvePluginDataRoot } from "./data-root.js";

export { resolvePluginDataRoot, createDataPathResolver };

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
