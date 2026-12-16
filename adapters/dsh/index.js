import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { collectLdvhTools } from "../../server/tool-registry.js";
import { createDataPathResolver, readPluginSettings, writePluginSettings } from "../../lib/data-paths.js";
import { createGovernanceHandler } from "../../lib/host-api.js";
import { createHostSeams } from "../../lib/host-seams.js";
import { ensureRegistrationCarrier } from "../../lib/governed-projects.js";
import { repairHooksOnStartup } from "../../lib/hook-repair.js";
import { createProxyHandler, createSpaHandler, createWebApiProcess } from "../../lib/web-mount.js";
import { resolveGovernanceScope } from "../../lib/governance-scope.js";
import { createSessionScopes } from "../../lib/session-scopes.js";
import { createAssembleHandler, createPreStepHandler, extractPathsAndSnippetsFromMessages } from "../../lib/guidance.js";
import { buildNormDirectoryForRoot, normDirectoryDigest, NORM_DIRECTORY_BUDGET_CHARS } from "../../lib/norm-directory.js";
import { recallByFilePaths } from "../../lib/source-recall.js";
import { appendGateEvent, toolEventReferences } from "../../lib/gate-events.js";
import { setActiveHost } from "../../lib/session-signature.js";

/**
 * DSH 宿主薄适配层。核心逻辑全部来自根仓 lib/ 与 server/，这里只做三件事：
 * 1. 把核心工具注册进 DSH 的 tools 服务；
 * 2. 装上宿主接缝（写文件守卫、询问接缝等）；
 * 3. 宿主装有 webServer 时挂载 /ldvh/api 与 /ldvh。
 */

export const name = "dsh-ldvh";
export const inject = ["tools", "systemPrompt"];

const REPO_ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const WEB_DIST_DIR = join(REPO_ROOT, "web", "dist");
const API_PREFIX = "/ldvh/api";
const SPA_PREFIX = "/ldvh";
const STATE_PREFIX = "/ldvh/state";

const DEFAULT_CONFIG = Object.freeze({
  webEnabled: true,
  showInConversationTab: true,
  showInSidebarTab: true,
  injectionBudgetTier: 10,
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
      showInConversationTab: volatile(z.boolean().default(true)),
      showInSidebarTab: volatile(z.boolean().default(true)),
      injectionBudgetTier: volatile(z.number().min(10).max(50).step(10).default(10)),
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
  "showInConversationTab",
  "showInSidebarTab",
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
  // 宿主判断：DSH 专属签名通道（sessionPersistence host 通道 + DSH_* shell 通道）
  // 只在本适配层被装载时启用；Antigravity / Codex 适配层不会声明 dsh，保持各自语义。
  setActiveHost("dsh");
  const dataPath = createDataPathResolver();
  const settings = () => ({
    ...DEFAULT_CONFIG,
    ...Object.fromEntries(Object.keys(DEFAULT_CONFIG).map((key) => [key, readValue(config?.[key], DEFAULT_CONFIG[key])])),
  });

  // 会话 → 管辖判定 的登记表。Client 平面（对话 Tab / 侧边栏 Tab）靠
  // /ldvh/state/governance?sessionId=... 读这里，把 iframe 定位到当前会话所属项目；
  // 未命中时回落到 cwd 解析。装配钩子是唯一会按会话触发的时机，故在此登记。
  const sessionScopes = createSessionScopes();

  const hostSeams = createHostSeams();
  const seamsInstall = hostSeams.install(ctx, { dshHomePath: dataPath });
  const bundle = collectLdvhTools({
    dataPath,
    workspaceRoot: REPO_ROOT,
    hostSeams,
    getSettings: settings,
    // DSH 专属：宿主进程内经 sessionPersistence 读当次会话记录取权威路由
    // （与旧 dsh-ldvh 的 sessionPersistence: () => ctx.get("sessionPersistence") 同源）。
    // Git Hook 独立进程取不到该服务，走 DSH_* shell 通道；二者读同一份记录。
    sessionPersistence: () => ctx.get("sessionPersistence"),
  });
  const disposers = [];
  for (const descriptor of bundle.tools.values()) {
    disposers.push(ctx.tools.register({
      ...descriptor,
      async execute(args, exec) {
        const header = exec?.agent?.session?.header;
        const startedAt = Date.now();
        const record = (status, value, errorDetail) => {
          const gaps = Array.isArray(value?.envelope?.gaps) ? value.envelope.gaps : [];
          const codes = status === "execution_error"
            ? ["execution_error"]
            : gaps.slice(0, 3).map((g) => (typeof g === "string" ? g.split(":")[0] : "gap"));
          const detail = status === "execution_error"
            ? String(errorDetail ?? "")
            : (gaps.length > 0 ? String(typeof gaps[0] === "string" ? gaps[0] : JSON.stringify(gaps[0])) : "");
          return appendGateEvent(dataPath, {
            tool: descriptor.name,
            status,
            codes,
            detail,
            sessionId: header?.id ?? exec?.agent?.session?.id,
            cwd: header?.cwd,
            source: "dsh",
            durationMs: Date.now() - startedAt,
            ...toolEventReferences(header, value),
          });
        };
        let outcome;
        try {
          outcome = await descriptor.execute(args, exec);
        } catch (error) {
          await record("execution_error", undefined, error?.message ?? error);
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
        recordScope: (scope) => {
          const sessionId = agent?.session?.header?.id ?? agent?.id;
          if (typeof sessionId === "string" && sessionId.length > 0) sessionScopes.set(sessionId, scope);
        },
      })));
    }
    const stepService = ctx.get?.("step") ?? ctx.step;
    if (typeof stepService?.register === "function") {
      disposers.push(stepService.register((agent) => {
        const notifiedUids = new Set();
        return createPreStepHandler(agent, {
          isGoverned: () => {
            const sessionId = agent?.session?.header?.id ?? agent?.id;
            const known = sessionId ? sessionScopes.get(sessionId) : null;
            return known?.state === "governed";
          },
          normDirectoryRow: async () => {
            const cwd = agent?.session?.header?.cwd;
            if (!cwd) return null;
            const scope = await resolveGovernanceScope(dataPath, cwd);
            if (scope.state !== "governed" || !scope.project?.path) return null;
            const dir = await buildNormDirectoryForRoot({ root: scope.project.path, budgetChars: NORM_DIRECTORY_BUDGET_CHARS });
            return dir?.text ? { inject: true, digest: normDirectoryDigest(dir.text), text: dir.text } : null;
          },
          pathRecallRow: async ({ step, messages }) => {
            if (step < 1) return null;
            const cwd = agent?.session?.header?.cwd;
            if (!cwd) return null;
            const scope = await resolveGovernanceScope(dataPath, cwd);
            if (scope.state !== "governed" || !scope.project?.path) return null;
            const { paths, snippets } = extractPathsAndSnippetsFromMessages(messages);
            if (paths.length === 0 && snippets.length === 0) return null;
            const hit = await recallByFilePaths({
              root: scope.project.path,
              paths,
              contentSnippets: snippets,
              excludeUids: [...notifiedUids],
              includeIntents: true,
              statsCtx: scope.project?.id ? { dataPath, projectId: scope.project.id } : null,
            });
            if (!hit?.text) return null;
            for (const uid of hit.matchedUids ?? []) notifiedUids.add(uid);
            return { inject: true, text: hit.text };
          },
        });
      }));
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
    const governance = createGovernanceHandler({ dshHomePath: dataPath, sourceRoot: REPO_ROOT });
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
          // webPort 是 Client 平面的权威源：lib/client.js 的 discoverWebPort() 只认这个字段。
          // 关键：子进程是懒启动的，health 若只读 currentPort() 而未先预热，首次调用必得 0，
          // 客户端重试 8 次也拿不到端口，对话 Tab 会卡在「Web 当前不可用」。
          // ensureReady() 幂等且已有进程时立即返回，故在这里触发一次预热。
          var readyPort = 0;
          try {
            if (typeof webApiProcess.ensureReady === "function") {
              var ready = await webApiProcess.ensureReady();
              readyPort = typeof ready?.port === "number" ? ready.port : webApiProcess.currentPort();
            } else {
              readyPort = webApiProcess.currentPort();
            }
          } catch {
            readyPort = webApiProcess.currentPort();
          }
          json(res, 200, {
            ok: true,
            status: "ok",
            service: "ld-vibe-harness",
            host: "dsh",
            prefix: API_PREFIX,
            webPort: readyPort,
          });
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
    // Client 平面的会话跟随查询口：对话 Tab / 侧边栏 Tab 在挂 iframe 前先问这里，
    // 拿到当前会话所属管辖项目，再给 /ldvh/ 拼 ?ldvhProject=<id>。
    // 与 /ldvh/api 分开前缀，避免被 API 的信任栅栏与代理链吞掉。
    const disposeState = webServer.register({
      kind: "prefix",
      path: STATE_PREFIX,
      handler: async (req, res) => {
        const connection = webCtx.get?.("connection") ?? ctx.get?.("connection");
        if (typeof connection?.requestRejection === "function") {
          const rejection = await connection.requestRejection(req);
          if (rejection && typeof rejection.statusCode === "number") {
            json(res, rejection.statusCode, rejection.body ?? { ok: false, error: { code: "FORBIDDEN" } });
            return;
          }
        }
        const url = new URL(req.url ?? "/", "http://ldvh.local");
        const path = url.pathname === STATE_PREFIX ? "/" : url.pathname.slice(STATE_PREFIX.length);
        if ((path === "/governance" || path === "/governance/") && (req.method === "GET" || req.method === "HEAD")) {
          const sessionId = url.searchParams.get("sessionId");
          if (typeof sessionId === "string" && sessionId.length > 0) {
            const known = sessionScopes.get(sessionId);
            if (known === undefined) {
              json(res, 200, { ok: true, state: "unknown", project: null });
              return;
            }
            json(res, 200, {
              ok: true,
              state: known.state,
              project: known.project === undefined ? null : { id: known.project.id, name: known.project.name ?? null },
            });
            return;
          }
          const cwd = url.searchParams.get("cwd");
          if (typeof cwd !== "string" || cwd.length === 0) {
            json(res, 400, { ok: false, error: { code: "MISSING_QUERY" }, detail: "sessionId or cwd is required" });
            return;
          }
          try {
            const scope = await resolveGovernanceScope(dataPath, cwd);
            json(res, 200, {
              ok: true,
              state: scope.state,
              project: scope.project === undefined ? null : { id: scope.project.id, name: scope.project.name ?? null },
            });
          } catch (error) {
            json(res, 200, { ok: false, state: "unavailable", detail: String(error?.message ?? error) });
          }
          return;
        }
        json(res, 404, { ok: false, error: { code: "NOT_FOUND" } });
      },
    });
    webCtx.effect(() => () => {
      try { disposeApi(); } catch { /* ignore */ }
      try { disposeSpa(); } catch { /* ignore */ }
      try { disposeState(); } catch { /* ignore */ }
      try { webApiProcess.dispose(); } catch { /* ignore */ }
    }, "ldvh: web routes");
  });

  Promise.resolve(ensureRegistrationCarrier(dataPath))
    .then(() => repairHooksOnStartup({ dshHomePath: dataPath, sourceRoot: REPO_ROOT, logger: ctx.logger }))
    .catch((error) => ctx.logger?.warn?.(error));

  ctx.effect(() => () => {
    for (const dispose of disposers) {
      try { dispose?.(); } catch { /* ignore */ }
    }
    try { bundle.dispose(); } catch { /* ignore */ }
    try { seamsInstall?.dispose?.(); } catch { /* ignore */ }
  }, "ldvh: tools and seams");
}
