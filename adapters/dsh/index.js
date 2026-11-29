import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { collectLdvhTools } from "../../server/tool-registry.js";
import { createDataPathResolver } from "../../lib/data-paths.js";
import { createGovernanceHandler } from "../../lib/host-api.js";
import { createHostSeams } from "../../lib/host-seams.js";
import { ensureRegistrationCarrier } from "../../lib/governed-projects.js";
import { repairHooksOnStartup } from "../../lib/hook-repair.js";
import { createProxyHandler, createSpaHandler, createWebApiProcess } from "../../lib/web-mount.js";

/**
 * DSH 宿主薄适配层。核心逻辑全部来自根仓 lib/ 与 server/，这里只做三件事：
 * 1. 把核心工具注册进 DSH 的 tools 服务；
 * 2. 装上宿主接缝（写文件守卫、询问接缝等）；
 * 3. 宿主装有 webServer 时挂载 /ldvh/api 与 /ldvh。
 */

export const name = "dsh-ldvh";
export const inject = ["tools", "systemPrompt"];

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const GATE_RUNNER_PATH = join(REPO_ROOT, "lib", "git-gate-runner.js");
const WEB_DIST_DIR = join(REPO_ROOT, "web", "dist");
const API_PREFIX = "/ldvh/api";
const SPA_PREFIX = "/ldvh";

const DEFAULT_CONFIG = Object.freeze({
  webEnabled: true,
  injectionBudgetTier: 10,
  preActionReviewAskEnabled: false,
  postWorkReviewAskEnabled: false,
  researchConsultAskEnabled: false,
  reviewAskSilentRunEnabled: false,
  experienceAccumulationEnabled: true,
  frictionDiscoveryEnabled: true,
});

/** 配置面：装有 schemastery 时返回带校验的 Schema，否则降级为纯对象默认值。 */
export async function createConfigSchema() {
  try {
    const mod = await import("@deepseek-ai/schemastery");
    const z = mod.default ?? mod;
    const volatile = (schema) => (typeof schema?.volatile === "function" ? schema.volatile() : schema);
    return z.object({
      webEnabled: volatile(z.boolean().default(true)),
      injectionBudgetTier: volatile(z.number().min(10).max(50).step(10).default(10)),
      preActionReviewAskEnabled: volatile(z.boolean().default(false)),
      postWorkReviewAskEnabled: volatile(z.boolean().default(false)),
      researchConsultAskEnabled: volatile(z.boolean().default(false)),
      reviewAskSilentRunEnabled: volatile(z.boolean().default(false)),
      experienceAccumulationEnabled: volatile(z.boolean().default(true)),
      frictionDiscoveryEnabled: volatile(z.boolean().default(true)),
    });
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export const Config = await createConfigSchema();

function readValue(value, fallback) {
  if (value === undefined || value === null) return fallback;
  return typeof value.get === "function" ? value.get() : value;
}

function json(res, statusCode, body) {
  res.statusCode = statusCode;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

export function apply(ctx, config = {}) {
  const dataPath = createDataPathResolver();
  const settings = () => ({
    ...DEFAULT_CONFIG,
    ...Object.fromEntries(Object.keys(DEFAULT_CONFIG).map((key) => [key, readValue(config?.[key], DEFAULT_CONFIG[key])])),
  });

  const hostSeams = createHostSeams();
  const seamsInstall = hostSeams.install(ctx, { dshHomePath: dataPath });
  const bundle = collectLdvhTools({
    dataPath,
    workspaceRoot: REPO_ROOT,
    hostSeams,
    getSettings: settings,
  });
  const disposers = [];
  for (const descriptor of bundle.tools.values()) {
    disposers.push(ctx.tools.register(descriptor));
  }
  for (const seam of hostSeams.snapshot()) {
    ctx.logger?.info?.("[ldvh] host seam %s: %s (%s)", seam.state, seam.seam, seam.detail);
  }

  ctx.inject(["webServer"], (webCtx) => {
    const webServer = webCtx.webServer;
    if (webServer === undefined || readValue(config?.webEnabled, true) === false) return;
    const baseDir = dataPath();
    const webApiProcess = createWebApiProcess({
      webRoot: join(REPO_ROOT, "web"),
      env: {
        LDVH_DATA_DIR: baseDir,
        LDVH_GOVERNED_PROJECTS_CONFIG: dataPath("ldvh", "governed-projects.yaml"),
        LDVH_WEB_PREFERENCES: dataPath("ldvh", "web-preferences.yaml"),
        LDVH_ROOT: REPO_ROOT,
        LDVH_WORKSPACE_ROOT: REPO_ROOT,
      },
      logger: webCtx.logger,
    });
    const proxy = createProxyHandler(webApiProcess, webCtx.logger);
    const governance = createGovernanceHandler({ dshHomePath: dataPath, runnerPath: GATE_RUNNER_PATH, workspaceRoot: REPO_ROOT });
    const disposeApi = webServer.register({
      kind: "prefix",
      path: API_PREFIX,
      handler: async (req, res) => {
        const connection = webCtx.get?.("connection") ?? ctx.get?.("connection");
        if (typeof connection?.requestRejection === "function") {
          const rejection = await connection.requestRejection(req);
          if (rejection && typeof rejection.statusCode === "number") {
            json(res, rejection.statusCode, rejection.body ?? { ok: false, error: { code: "FORBIDDEN" } });
            return;
          }
        }
        const path = new URL(req.url ?? "/", "http://ldvh.local").pathname;
        if ((path === `${API_PREFIX}/health`) && (req.method === "GET" || req.method === "HEAD")) {
          json(res, 200, { ok: true, service: "ld-vibe-harness", host: "dsh" });
          return;
        }
        if ((await governance(req, res)) !== false) return;
        const url = new URL(req.url ?? "/", "http://ldvh.local");
        await proxy(req, res, path.slice(API_PREFIX.length) || "/", url.search);
      },
    });
    const disposeSpa = webServer.register({
      kind: "prefix",
      path: SPA_PREFIX,
      handler: createSpaHandler(WEB_DIST_DIR, webCtx.logger),
    });
    webCtx.effect(() => () => {
      try { disposeApi(); } catch { /* ignore */ }
      try { disposeSpa(); } catch { /* ignore */ }
      try { webApiProcess.dispose(); } catch { /* ignore */ }
    }, "ldvh: web routes");
  });

  Promise.resolve(ensureRegistrationCarrier(dataPath))
    .then(() => repairHooksOnStartup({ dshHomePath: dataPath, runnerPath: GATE_RUNNER_PATH, workspaceRoot: REPO_ROOT, logger: ctx.logger }))
    .catch((error) => ctx.logger?.warn?.(error));

  ctx.effect(() => () => {
    for (const dispose of disposers) {
      try { dispose?.(); } catch { /* ignore */ }
    }
    try { bundle.dispose(); } catch { /* ignore */ }
    try { seamsInstall?.dispose?.(); } catch { /* ignore */ }
  }, "ldvh: tools and seams");
}
