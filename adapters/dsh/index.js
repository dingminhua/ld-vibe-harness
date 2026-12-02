import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { collectLdvhTools } from "../../server/tool-registry.js";
import { createDataPathResolver, readPluginSettings, writePluginSettings } from "../../lib/data-paths.js";
import { createGovernanceHandler } from "../../lib/host-api.js";
import { createHostSeams } from "../../lib/host-seams.js";
import { ensureRegistrationCarrier } from "../../lib/governed-projects.js";
import { repairHooksOnStartup } from "../../lib/hook-repair.js";
import { createProxyHandler, createSpaHandler, createWebApiProcess } from "../../lib/web-mount.js";
import { resolveGovernanceScope } from "../../lib/governance-scope.js";
import { createAssembleHandler } from "../../lib/guidance.js";
import { appendGateEvent, toolEventReferences } from "../../lib/gate-events.js";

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

const ALLOWED_BUDGET_TIERS = new Set([10, 20, 30, 40, 50]);
const BOOLEAN_SETTING_KEYS = new Set([
  "webEnabled",
  "preActionReviewAskEnabled",
  "postWorkReviewAskEnabled",
  "researchConsultAskEnabled",
  "reviewAskSilentRunEnabled",
  "experienceAccumulationEnabled",
]);

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 1024 * 1024) throw new Error("Request body too large");
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  return text ? JSON.parse(text) : {};
}

function validateSettingsPatch(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }
  const clean = {};
  for (const [key, value] of Object.entries(raw)) {
    if (BOOLEAN_SETTING_KEYS.has(key)) {
      if (typeof value !== "boolean") return { ok: false, error: `Setting "${key}" must be a boolean` };
      clean[key] = value;
      continue;
    }
    if (key === "injectionBudgetTier") {
      const numeric = Number(value);
      if (!Number.isInteger(numeric) || !ALLOWED_BUDGET_TIERS.has(numeric)) {
        return { ok: false, error: "injectionBudgetTier must be one of 10, 20, 30, 40, 50" };
      }
      clean.injectionBudgetTier = numeric;
    }
  }
  return { ok: true, patch: clean };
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
    disposers.push(ctx.tools.register({
      ...descriptor,
      async execute(args, exec) {
        const header = exec?.agent?.session?.header;
        const startedAt = Date.now();
        const record = (status, value) => appendGateEvent(dataPath, {
          tool: descriptor.name,
          status,
          sessionId: header?.id ?? exec?.agent?.session?.id,
          cwd: header?.cwd,
          source: "dsh",
          durationMs: Date.now() - startedAt,
          ...toolEventReferences(header, value),
        });
        let outcome;
        try {
          outcome = await descriptor.execute(args, exec);
        } catch (error) {
          await record("execution_error");
          throw error;
        }
        await record(outcome?.envelope?.outcome ?? "completed", outcome);
        return outcome;
      },
    }));
  }
  for (const seam of hostSeams.snapshot()) {
    ctx.logger?.info?.("[ldvh] host seam %s: %s (%s)", seam.state, seam.seam, seam.detail);
  }

  // 若 DSH 宿主提供 systemPrompt 装配扩展，接入治理引导；未提供时安全降级不报错
  try {
    const sp = ctx.get?.("systemPrompt") ?? ctx.systemPrompt;
    if (typeof sp?.register === "function") {
      disposers.push(sp.register((agent) => createAssembleHandler(agent, {
        resolve: (cwd) => resolveGovernanceScope(dataPath, cwd),
        syncTools: () => {},
        recordScope: () => {},
      })));
    }
  } catch {
    // 宿主未提供 systemPrompt 扩展时安全降级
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
        if (path === `${API_PREFIX}/plugin-settings`) {
          if (req.method === "GET") {
            const current = await readPluginSettings(dataPath);
            json(res, 200, { ok: true, settings: current, runtime: { host: "dsh", platform: process.platform } });
            return;
          }
          if (req.method === "POST") {
            try {
              const raw = await readJsonBody(req);
              const validated = validateSettingsPatch(raw);
              if (!validated.ok) {
                json(res, 400, { ok: false, error: validated.error });
                return;
              }
              const updated = await writePluginSettings(dataPath, validated.patch);
              json(res, 200, { ok: true, settings: updated });
            } catch (error) {
              json(res, 400, { ok: false, error: String(error?.message ?? error) });
            }
            return;
          }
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
