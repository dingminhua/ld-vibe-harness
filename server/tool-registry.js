import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { registerLdvhTools } from "../lib/ldvh-tools.js";
import { registerFrictionChildSurface } from "../lib/friction-tools.js";
import { createDataPathResolver, DEFAULT_PLUGIN_SETTINGS } from "../lib/data-paths.js";
import { createAntigravityHostSeams } from "../lib/host-seams.js";
import { createExperienceArming } from "../lib/experience-arming.js";
import { resolveIdleSettings } from "../lib/idle-settings.js";
import { resolveReviewAskSettings } from "../lib/review-ask.js";
import { resolveGovernanceScope } from "../lib/governance-scope.js";

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function readSettingsSync(dataPath) {
  try {
    const raw = readFileSync(dataPath("ldvh", "settings.yaml"), "utf8");
    const parsed = parseYaml(raw);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { ...DEFAULT_PLUGIN_SETTINGS, ...parsed };
    }
  } catch (error) {
    if (error?.code !== "ENOENT") {
      // 读取异常时返回空对象以便下游按 unavailable 暴露
      return {};
    }
  }
  return { ...DEFAULT_PLUGIN_SETTINGS };
}

/**
 * 收集并注册 Antigravity 下的全部 LDVH MCP 工具描述符。
 */
export function collectLdvhTools(options = {}) {
  const dataPath = typeof options.dataPath === "function"
    ? options.dataPath
    : createDataPathResolver(options.dataDir);
  const workspaceRoot = options.workspaceRoot ?? REPO_ROOT;
  const hostSeams = options.hostSeams ?? createAntigravityHostSeams({ dataPath });
  const experienceArming = options.experienceArming ?? createExperienceArming({ dshHomePath: dataPath });
  const children = options.children ?? new Map();
  const tools = new Map();

  const ctx = {
    get: () => undefined,
    tools: {
      register(descriptor) {
        tools.set(descriptor.name, descriptor);
        return () => {
          tools.delete(descriptor.name);
        };
      },
    },
  };

  const getSettings = typeof options.getSettings === "function"
    ? options.getSettings
    : () => readSettingsSync(dataPath);

  const getIdleSettings = typeof options.getIdleSettings === "function"
    ? options.getIdleSettings
    : () => resolveIdleSettings(getSettings());

  const getReviewAskSettings = typeof options.getReviewAskSettings === "function"
    ? options.getReviewAskSettings
    : () => resolveReviewAskSettings(getSettings());

  const disposeMain = registerLdvhTools(ctx, {
    dshHomePath: dataPath,
    workspaceRoot,
    getIdleSettings,
    getReviewAskSettings,
    hostSeams,
    experienceArming,
    children,
    listChildren: options.listChildren ?? (() => [...children.values()].map((entry) => entry?.record ?? entry)),
    resolveChild: options.resolveChild,
    readCurrentTurnText: options.readCurrentTurnText,
    sessionPersistence: options.sessionPersistence ?? (() => null),
  });

  let disposeChild = () => {};
  if (options.includeChildSurface !== false) {
    disposeChild = registerFrictionChildSurface(ctx, {
      dshHomePath: dataPath,
      resolveProjectId: async (agent) => {
        const cwd = agent?.session?.header?.cwd;
        if (typeof cwd !== "string" || cwd.length === 0) return null;
        const scope = await resolveGovernanceScope(dataPath, cwd);
        if (scope?.state !== "governed" || !scope.project) return null;
        return { id: scope.project.id, path: scope.project.path };
      },
      resolveSessionId: (agent) => agent?.session?.header?.id ?? agent?.id ?? null,
      sessionPersistence: options.sessionPersistence ?? (() => null),
      isFrictionDiscoveryEnabled: () => {
        const idle = getIdleSettings();
        return idle?.enabled !== false && idle?.tasks?.["friction-discovery"] !== false;
      },
    });
  }

  return {
    tools,
    dataPath,
    workspaceRoot,
    hostSeams,
    dispose() {
      try { disposeChild(); } catch { /* ignore */ }
      try { disposeMain(); } catch { /* ignore */ }
      tools.clear();
    },
  };
}
