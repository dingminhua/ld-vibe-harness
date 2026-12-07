import http from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { readFile, unlink } from "node:fs/promises";
import { createRequire } from "node:module";
import { networkInterfaces } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createDataPathResolver, readPluginSettings, writePluginSettings } from "../lib/data-paths.js";
import { writeFileAtomic } from "../lib/atomic-write.js";
import { createGovernanceHandler } from "../lib/host-api.js";
import {
  allocateLoopbackPort,
  createProxyHandler,
  createSpaHandler,
  createWebApiProcess,
} from "../lib/web-mount.js";

const BODY_LIMIT = 4 * 1024 * 1024;
const ALLOWED_BUDGET_TIERS = new Set([10, 20, 30, 40, 50]);
const ALLOWED_TIMEOUT_SECONDS = new Set([10, 30, 60]);
const BOOLEAN_SETTING_KEYS = new Set([
  "webEnabled",
  "postWorkReviewAskEnabled",
  "reviewAskSilentRunEnabled",
  "reviewAskTimeoutEnabled",
  "experienceAccumulationEnabled",
]);

function defaultRepoRoot() {
  return dirname(dirname(fileURLToPath(import.meta.url)));
}

const FINGERPRINT_FILES = [
  "package.json",
  "hooks/hook-engine.js",
  "hooks/_client.mjs",
  "server/local-daemon.js",
  "lib/capture-notice.js",
  "lib/data-root.js",
  "lib/goal-anchor.js",
  "lib/governed-projects.js",
  "lib/guidance-text.js",
  "lib/hook-manager.js",
  "lib/hook-repair.js",
  "lib/review-ask.js",
  "lib/semver-util.js",
  "lib/shared-git-gate-runtime.js",
  "lib/source-recall.js",
  "lib/recall-synonyms.js",
  "lib/recall-injection.js",
  "lib/runtime-carrier-reader.js",
  "lib/progressive-read.js",
];

/**
 * 计算当前插件运行目录的代码指纹，用于 Hook 客户端识别陈旧 daemon 并自动淘汰。
 */
export function computePluginCodeFingerprint(repoRoot = defaultRepoRoot()) {
  const hash = createHash("sha256");
  for (const rel of FINGERPRINT_FILES) {
    const abs = join(repoRoot, rel);
    try {
      const content = readFileSync(abs);
      hash.update(`${rel}:${content.length}:`);
      hash.update(content);
      hash.update("\n");
    } catch {
      hash.update(`${rel}:missing\n`);
    }
  }
  return hash.digest("hex").slice(0, 16);
}

function sendJson(res, statusCode, body) {
  res.statusCode = statusCode;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > BODY_LIMIT) {
      const err = new Error("Request body exceeds 4 MiB limit");
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  return JSON.parse(text);
}

function listLanIpv4Addresses() {
  const ips = new Set();
  for (const entries of Object.values(networkInterfaces())) {
    if (!Array.isArray(entries)) continue;
    for (const info of entries) {
      if (!info || info.internal) continue;
      if (info.family === "IPv4" || info.family === 4) {
        if (typeof info.address === "string" && info.address.length > 0) {
          ips.add(info.address);
        }
      }
    }
  }
  return [...ips].sort();
}

function isPrivateLanHostname(hostname) {
  const clean = String(hostname || "").toLowerCase();
  if (clean === "localhost" || clean === "127.0.0.1" || clean === "::1" || clean === "[::1]") {
    return true;
  }
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(clean);
  if (!match) return false;
  const [a, b, c, d] = match.slice(1).map((n) => Number(n));
  if ([a, b, c, d].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  if (a === 10 || a === 127) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

function isAllowedLocalOrigin(originHeader, reqHostHeader) {
  if (originHeader === undefined || originHeader === "") return true;
  const trimmed = String(originHeader).trim();
  if (trimmed === "null") return true;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (reqHostHeader && parsed.host.toLowerCase() === String(reqHostHeader).trim().toLowerCase()) {
    return true;
  }
  return isPrivateLanHostname(parsed.hostname);
}

function validateSettingsPatch(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }
  const clean = {};
  for (const [key, value] of Object.entries(raw)) {
    if (BOOLEAN_SETTING_KEYS.has(key)) {
      if (typeof value !== "boolean") {
        return { ok: false, error: `Setting "${key}" must be a boolean` };
      }
      clean[key] = value;
      continue;
    }
    if (key === "injectionBudgetTier") {
      const numeric = Number(value);
      if (!Number.isInteger(numeric) || !ALLOWED_BUDGET_TIERS.has(numeric)) {
        return { ok: false, error: "injectionBudgetTier must be one of 10, 20, 30, 40, 50" };
      }
      clean.injectionBudgetTier = numeric;
      continue;
    }
    if (key === "reviewAskTimeoutSeconds") {
      const numeric = Number(value);
      if (!Number.isInteger(numeric) || !ALLOWED_TIMEOUT_SECONDS.has(numeric)) {
        return { ok: false, error: "reviewAskTimeoutSeconds must be one of 10, 30, 60" };
      }
      clean.reviewAskTimeoutSeconds = numeric;
      continue;
    }
  }
  return { ok: true, patch: clean };
}

function resolveWebApiCommand(webRoot) {
  const builtEntry = join(webRoot, "api-js", "server.js");
  if (process.env.LDVH_WEB_API_SOURCE !== "1" && existsSync(builtEntry)) {
    return {
      exec: process.execPath,
      argv: ["api-js/server.js"],
    };
  }
  try {
    const req = createRequire(join(webRoot, "package.json"));
    const tsxPath = req.resolve("tsx");
    return {
      exec: process.execPath,
      argv: ["--import", pathToFileURL(tsxPath).href, "api/server.ts"],
    };
  } catch {
    return {
      exec: process.execPath,
      argv: ["--import", "tsx", "api/server.ts"],
    };
  }
}

/**
 * 启动本地及可选局域网服务（默认绑定 0.0.0.0），同时承载 Antigravity Hooks RPC、本地 Web 看板、设置接口与 Express 业务反代。
 */
export async function startLocalDaemon({
  dataPath = createDataPathResolver(),
  hookEngine,
  host = process.env.LDVH_BIND_HOST || "0.0.0.0",
  port = 0,
  fallbackRandomPort = false,
  repoRoot = defaultRepoRoot(),
  workspaceRoot = repoRoot,
  enableWeb = true,
  webWatchSource = false,
  codeFingerprint,
} = {}) {
  if (!hookEngine) {
    throw new Error("startLocalDaemon requires a hookEngine instance");
  }
  const listenHost = String(host || "0.0.0.0").trim() || "0.0.0.0";
  const loopbackHost = (listenHost === "0.0.0.0" || listenHost === "::") ? "127.0.0.1" : listenHost;
  const token = randomBytes(24).toString("hex");
  const runtimeFile = dataPath("ldvh", "runtime.json");
  const resolvedRepoRoot = resolve(repoRoot);
  const resolvedWorkspaceRoot = resolve(workspaceRoot);
  const webRoot = join(resolvedRepoRoot, "web");
  const distDir = join(webRoot, "dist");
  const resolvedCodeFingerprint = typeof codeFingerprint === "string" && codeFingerprint.length > 0
    ? codeFingerprint
    : computePluginCodeFingerprint(repoRoot);

  let actualPort = port;
  let webApiProcess = null;
  let proxyHandler = null;
  let spaHandler = null;
  let governanceHandler = null;

  function createWebApiPair() {
    const baseDataDir = dataPath();
    const proc = createWebApiProcess({
      webRoot,
      port: () => allocateLoopbackPort("127.0.0.1"),
      command: resolveWebApiCommand(webRoot),
      watchSource: webWatchSource,
      env: {
        LDVH_DATA_DIR: baseDataDir,
        DSH_HOME: baseDataDir,
        LDVH_GOVERNED_PROJECTS_CONFIG: dataPath("ldvh", "governed-projects.yaml"),
        LDVH_WEB_PREFERENCES: dataPath("ldvh", "web-preferences.yaml"),
        LDVH_ROOT: resolvedRepoRoot,
        LDVH_WORKSPACE_ROOT: resolvedWorkspaceRoot,
      },
    });
    const handler = createProxyHandler(proc);
    return { proc, handler };
  }

  if (enableWeb) {
    spaHandler = createSpaHandler(distDir);
    governanceHandler = createGovernanceHandler({
      dshHomePath: dataPath,
      sourceRoot: resolvedRepoRoot,
    });
    const pair = createWebApiPair();
    webApiProcess = pair.proc;
    proxyHandler = pair.handler;
  }

  const currentWebUrl = () => (enableWeb ? `http://${loopbackHost}:${actualPort}/ldvh/` : null);
  const currentLanUrls = () => {
    if (!enableWeb) return [];
    if (listenHost === "0.0.0.0" || listenHost === "::") {
      return listLanIpv4Addresses().map((ip) => `http://${ip}:${actualPort}/ldvh/`);
    }
    if (listenHost !== "127.0.0.1" && listenHost !== "localhost") {
      return [`http://${listenHost}:${actualPort}/ldvh/`];
    }
    return [];
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${loopbackHost}`);
    const pathname = url.pathname;

    if (pathname === "/health" && req.method === "GET") {
      sendJson(res, 200, {
        ok: true,
        pid: process.pid,
        listenHost,
        webEnabled: Boolean(enableWeb),
        webUrl: currentWebUrl(),
        lanUrls: currentLanUrls(),
      });
      return;
    }

    if (enableWeb && ((pathname === "/" || pathname === "/ldvh") && (req.method === "GET" || req.method === "HEAD"))) {
      res.statusCode = 302;
      res.setHeader("location", `/ldvh/${url.search}`);
      res.end();
      return;
    }

    if (enableWeb && (pathname === "/ldvh/api" || pathname.startsWith("/ldvh/api/"))) {
      if (req.method !== "GET" && req.method !== "HEAD" && !isAllowedLocalOrigin(req.headers.origin, req.headers.host)) {
        sendJson(res, 403, { ok: false, error: "forbidden_origin" });
        return;
      }

      const strippedPath = pathname === "/ldvh/api" ? "/" : pathname.slice("/ldvh/api".length);

      if (strippedPath === "/health" && req.method === "GET") {
        sendJson(res, 200, {
          ok: true,
          success: true,
          message: "ok",
          webApiRunning: webApiProcess?.isRunning() ?? false,
        });
        return;
      }

      if (strippedPath === "/plugin-settings") {
        if (req.method === "GET") {
          try {
            const settings = await readPluginSettings(dataPath);
            sendJson(res, 200, {
              ok: true,
              settings,
              runtime: {
                webUrl: currentWebUrl(),
                lanUrls: currentLanUrls(),
                listenHost,
                dataDir: dataPath(),
                port: actualPort,
                pid: process.pid,
                platform: process.platform,
              },
            });
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String(error?.message ?? error) });
          }
          return;
        }
        if (req.method === "POST") {
          let payload;
          try {
            payload = await readJsonBody(req);
          } catch (error) {
            sendJson(res, error?.statusCode ?? 400, { ok: false, error: String(error?.message ?? error) });
            return;
          }
          const validated = validateSettingsPatch(payload);
          if (!validated.ok) {
            sendJson(res, 400, { ok: false, error: validated.error });
            return;
          }
          try {
            const updated = await writePluginSettings(dataPath, validated.patch);
            sendJson(res, 200, { ok: true, settings: updated });
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String(error?.message ?? error) });
          }
          return;
        }
        sendJson(res, 405, { ok: false, error: "method_not_allowed" });
        return;
      }

      const handledByGovernance = await governanceHandler(req, res);
      if (handledByGovernance !== false) {
        return;
      }

      await proxyHandler(req, res, strippedPath, url.search);
      return;
    }

    if (enableWeb && (pathname === "/ldvh" || pathname.startsWith("/ldvh/"))) {
      await spaHandler(req, res);
      return;
    }

    if (req.headers["x-ldvh-token"] !== token) {
      sendJson(res, 401, { ok: false, error: "unauthorized" });
      return;
    }

    if (pathname === "/state/subagents" && req.method === "GET") {
      const items = [...hookEngine.state.subagents.entries()].map(([id, info]) => ({
        agentId: id,
        ...info,
      }));
      sendJson(res, 200, { ok: true, subagents: items });
      return;
    }

    if (pathname === "/admin/reload-web" && req.method === "POST") {
      const reloaded = reloadWebApi();
      sendJson(res, 200, { ok: true, reloaded, webEnabled: Boolean(enableWeb) });
      return;
    }

    if (pathname === "/admin/shutdown" && req.method === "POST") {
      sendJson(res, 200, { ok: true, shuttingDown: true });
      setImmediate(() => {
        void close();
      });
      return;
    }

    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "method_not_allowed" });
      return;
    }

    let payload;
    try {
      payload = await readJsonBody(req);
    } catch (error) {
      sendJson(res, error?.statusCode ?? 400, { ok: false, error: String(error?.message ?? error) });
      return;
    }

    try {
      let result;
      if (pathname === "/hooks/session-start") {
        result = await hookEngine.handleSessionStart(payload);
      } else if (pathname === "/hooks/pre-invocation") {
        result = await hookEngine.handlePreInvocation(payload);
      } else if (pathname === "/hooks/pre-tool-use") {
        result = await hookEngine.handlePreToolUse(payload);
      } else if (pathname === "/hooks/post-tool-use") {
        result = await hookEngine.handlePostToolUse(payload);
      } else if (pathname === "/hooks/stop") {
        result = await hookEngine.handleStop(payload);
      } else {
        sendJson(res, 404, { ok: false, error: "not_found" });
        return;
      }
      sendJson(res, 200, result ?? {});
    } catch (error) {
      sendJson(res, 500, { ok: false, error: String(error?.message ?? error) });
    }
  });

  const listenWithFallback = () => new Promise((resolveListen, rejectListen) => {
    const onError = (err) => {
      if (err?.code === "EADDRINUSE" && fallbackRandomPort && port !== 0) {
        server.off("error", onError);
        server.once("error", rejectListen);
        server.listen(0, listenHost, () => {
          server.off("error", rejectListen);
          resolveListen();
        });
        return;
      }
      rejectListen(err);
    };
    server.once("error", onError);
    server.listen(port, listenHost, () => {
      server.off("error", onError);
      resolveListen();
    });
  });

  await listenWithFallback();

  const address = server.address();
  actualPort = typeof address === "object" && address ? address.port : port;
  const webUrl = currentWebUrl();
  const lanUrls = currentLanUrls();
  const runtimeRecord = {
    pid: process.pid,
    host: loopbackHost,
    listenHost,
    port: actualPort,
    token,
    webUrl,
    lanUrls,
    repoRoot,
    codeFingerprint: resolvedCodeFingerprint,
    startedAt: new Date().toISOString(),
  };

  await writeFileAtomic(runtimeFile, `${JSON.stringify(runtimeRecord, null, 2)}\n`, {
    mode: 0o600,
    dirMode: 0o700,
  });

  let closed = false;
  let closePromise = null;
  server.on("close", () => {
    closed = true;
  });

  function isClosed() {
    return closed || !server.listening;
  }

  function reloadWebApi() {
    if (!enableWeb || closed) return false;
    const oldProc = webApiProcess;
    const nextPair = createWebApiPair();
    webApiProcess = nextPair.proc;
    proxyHandler = nextPair.handler;
    try {
      oldProc?.dispose();
    } catch {
      // ignore
    }
    return true;
  }

  function close() {
    if (closePromise) return closePromise;
    closed = true;
    closePromise = (async () => {
      try {
        webApiProcess?.dispose();
      } catch {
        // ignore
      }
      if (server.listening) {
        try {
          server.closeIdleConnections?.();
        } catch {
          // ignore
        }
        await new Promise((resolveClose) => {
          server.close(() => resolveClose());
        });
      }
      try {
        const currentRaw = await readFile(runtimeFile, "utf8");
        const current = JSON.parse(currentRaw);
        if (current?.pid === process.pid && current?.token === token) {
          await unlink(runtimeFile);
        }
      } catch {
        // 文件已被删除或不可读时忽略
      }
    })();
    return closePromise;
  }

  return {
    host: loopbackHost,
    listenHost,
    port: actualPort,
    token,
    webUrl,
    lanUrls,
    runtimeFile,
    isClosed,
    reloadWebApi,
    close,
  };
}
