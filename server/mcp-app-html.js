import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

export const LDVH_APP_RESOURCE_URI = "ui://ldvh/app.html";
export const LDVH_REVIEW_ASK_RESOURCE_URI = "ui://ldvh/review-ask.html";
export const LDVH_APP_MIME_TYPE = "text/html;profile=mcp-app";
export const MCP_APP_PROXY_BYTE_LIMIT = 2 * 1024 * 1024;
export const MCP_APP_INLINE_SOFT_LIMIT = Math.floor(1.4 * 1024 * 1024);

const DEFAULT_DIST_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "web", "dist");
const PACKAGE_VERSION = (() => {
  try {
    const pkgPath = resolve(dirname(fileURLToPath(import.meta.url)), "..", "package.json");
    return JSON.parse(readFileSync(pkgPath, "utf8")).version || "0.1.0";
  } catch {
    return "0.1.0";
  }
})();
const ASSET_MIME_MAP = Object.freeze({
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
});

const htmlCache = new Map();

/**
 * 规范化看板内部路径并安全拼接 project 查询参数，防止路径穿越或外链注入。
 */
export function buildDashboardUrl(baseWebUrl, { page, projectId } = {}) {
  if (typeof baseWebUrl !== "string" || baseWebUrl.trim().length === 0) {
    return null;
  }
  const baseNormalized = baseWebUrl.replace(/\/+$/, "");
  let cleanPage = "";
  if (typeof page === "string") {
    const trimmed = page.trim().replace(/^\/+/, "");
    const safePattern = /^[A-Za-z0-9/_-]*$/;
    if (
      trimmed.length > 0
      && safePattern.test(trimmed)
      && !trimmed.includes("..")
      && !trimmed.includes("//")
    ) {
      cleanPage = trimmed;
    }
  }
  const targetPath = cleanPage ? `${baseNormalized}/${cleanPage}` : `${baseNormalized}/`;
  const url = new URL(targetPath);
  if (typeof projectId === "string" && projectId.trim().length > 0) {
    url.searchParams.set("project", projectId.trim());
  }
  return url.toString();
}

function escapeInlineStyle(css) {
  return String(css).replace(/<\/style/gi, "<\\/style");
}

function escapeInlineScript(js) {
  return String(js).replace(/<\/script/gi, "<\\/script");
}

function resolveDistAssetPath(distDir, assetUrlPath) {
  const cleaned = String(assetUrlPath ?? "")
    .replace(/^\/ldvh\//, "")
    .replace(/^\/+/, "");
  if (!cleaned || cleaned.includes("..")) return null;
  return join(distDir, cleaned);
}

function inlineStaticAssetsInJs(js, distDir) {
  const assetPattern = /\/ldvh\/assets\/([A-Za-z0-9._-]+\.(?:png|svg|webp|jpg|jpeg|gif|ico))/g;
  const uniqueFiles = new Set();
  for (const match of js.matchAll(assetPattern)) {
    if (match[1]) uniqueFiles.add(match[1]);
  }
  let nextJs = js;
  for (const fileName of uniqueFiles) {
    const fullPath = join(distDir, "assets", fileName);
    if (!existsSync(fullPath)) continue;
    const ext = extname(fileName).toLowerCase();
    const mime = ASSET_MIME_MAP[ext];
    if (!mime) continue;
    const b64 = readFileSync(fullPath).toString("base64");
    const dataUri = `data:${mime};base64,${b64}`;
    nextJs = nextJs.replaceAll(`/ldvh/assets/${fileName}`, dataUri);
  }
  return nextJs;
}

function buildFallbackHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>LDVH 治理看板未构建</title>
  <style>
    :root { color-scheme: light dark; --bg: #fff; --fg: #18181b; --muted: #52525b; --border: #e4e4e7; }
    html.dark { --bg: #101114; --fg: #f4f4f5; --muted: #a1a1aa; --border: #27272a; }
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; display: grid; place-items: center; background: var(--bg); color: var(--fg); font-family: system-ui, sans-serif; }
    .card { max-width: 480px; padding: 20px 24px; border-radius: 10px; border: 1px solid var(--border); }
    .card h1 { margin: 0 0 8px; font-size: 16px; }
    .card p { margin: 0; font-size: 13px; line-height: 1.6; color: var(--muted); }
  </style>
</head>
<body>
  <div class="card">
    <h1>LDVH 前端产物尚未构建</h1>
    <p>未找到 web/dist/index.html。请在仓库 web/ 目录执行 pnpm run build:dsh 后重试。</p>
  </div>
  <script>
    (function () {
      window.addEventListener("message", function (event) {
        var msg = event && event.data;
        if (!msg || typeof msg !== "object") return;
        if (msg.id === 1 && msg.result) {
          var theme = msg.result.hostContext && msg.result.hostContext.theme;
          if (theme === "dark" || theme === "light") document.documentElement.className = theme;
          window.parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} }, "*");
        } else if (msg.method === "ping" && msg.id !== undefined) {
          window.parent.postMessage({ jsonrpc: "2.0", id: msg.id, result: {} }, "*");
        }
      });
      window.parent.postMessage({ jsonrpc: "2.0", id: 1, method: "ui/initialize", params: { protocolVersion: "2026-01-26", appInfo: { name: "ld-vibe-harness", version: "2.0.0" }, appCapabilities: {} } }, "*");
    })();
  </script>
</body>
</html>`;
}

function buildBridgeScript(safeBaseUrl, safeOrigin) {
  return `(function () {
  window.__LDVH_MCP_APP__ = true;
  window.__LDVH_INITIAL_ROUTE__ = "/";
  window.__LDVH_PENDING_NAV__ = null;

  var BASE_URL = ${JSON.stringify(safeBaseUrl)};
  var ALLOWED_ORIGIN = ${JSON.stringify(safeOrigin)};
  var INIT_ID = 1;
  var nextRequestId = 2;
  var MAX_IN_FLIGHT = 3;
  var inFlightCount = 0;
  var pendingQueue = [];
  var rpcCallbacks = new Map();
  var nativeFetch = window.fetch.bind(window);

  var resolveReady;
  var readySettled = false;
  var readyPromise = new Promise(function (resolve) {
    resolveReady = function () {
      if (!readySettled) {
        readySettled = true;
        resolve();
      }
    };
  });
  setTimeout(resolveReady, 3000);

  function applyHostTheme(theme) {
    if (theme !== "light" && theme !== "dark") return;
    var root = document.documentElement;
    root.classList.remove("light", "dark");
    root.classList.add(theme);
    root.setAttribute("data-theme", theme);
  }

  function extractNavTarget(payload) {
    if (!payload || typeof payload !== "object") return null;
    var page = typeof payload.page === "string" && payload.page.trim() ? payload.page.trim() : null;
    var projectId = typeof payload.projectId === "string" && payload.projectId.trim() ? payload.projectId.trim() : null;
    if (!page && !projectId && typeof payload.webUrl === "string") {
      try {
        var parsed = new URL(payload.webUrl);
        var p = parsed.pathname.replace(/^\\/ldvh\\/?/, "").replace(/^\\/+/, "");
        if (p) page = p;
        var qProj = parsed.searchParams.get("project");
        if (qProj) projectId = qProj;
      } catch {
        /* ignore */
      }
    }
    if (!page && !projectId) return null;
    return { page: page, projectId: projectId };
  }

  function dispatchNavigation(nav) {
    if (!nav) return;
    window.__LDVH_PENDING_NAV__ = nav;
    try {
      window.dispatchEvent(new CustomEvent("ldvh:mcp-navigate", { detail: nav }));
    } catch {
      /* ignore */
    }
  }

  function flushQueue() {
    while (inFlightCount < MAX_IN_FLIGHT && pendingQueue.length > 0) {
      var task = pendingQueue.shift();
      if (!task || task.aborted) continue;
      inFlightCount += 1;
      var id = nextRequestId++;
      rpcCallbacks.set(id, task);
      try {
        window.parent.postMessage({
          jsonrpc: "2.0",
          id: id,
          method: "tools/call",
          params: {
            name: "ldvh_app_api_proxy",
            arguments: task.args
          }
        }, "*");
      } catch (err) {
        rpcCallbacks.delete(id);
        inFlightCount = Math.max(0, inFlightCount - 1);
        task.reject(err);
        flushQueue();
      }
    }
  }

  function decodeBase64Bytes(b64) {
    var binary = atob(b64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  function extractApiPath(rawUrl) {
    if (typeof rawUrl !== "string") return null;
    if (rawUrl.indexOf("/ldvh/api") === 0) return rawUrl;
    if (ALLOWED_ORIGIN && rawUrl.indexOf(ALLOWED_ORIGIN + "/ldvh/api") === 0) {
      return rawUrl.slice(ALLOWED_ORIGIN.length);
    }
    try {
      var parsed = new URL(rawUrl, window.location.origin);
      if (parsed.pathname === "/ldvh/api" || parsed.pathname.indexOf("/ldvh/api/") === 0) {
        if (!ALLOWED_ORIGIN || parsed.origin === ALLOWED_ORIGIN || parsed.origin === window.location.origin) {
          return parsed.pathname + parsed.search;
        }
      }
    } catch {
      /* ignore */
    }
    return null;
  }

  function normalizeHeaders(headersInit) {
    var out = {};
    if (!headersInit) return out;
    if (typeof Headers !== "undefined" && headersInit instanceof Headers) {
      headersInit.forEach(function (value, key) {
        out[key.toLowerCase()] = value;
      });
      return out;
    }
    if (Array.isArray(headersInit)) {
      for (var i = 0; i < headersInit.length; i += 1) {
        var pair = headersInit[i];
        if (pair && pair.length >= 2) {
          out[String(pair[0]).toLowerCase()] = String(pair[1]);
        }
      }
      return out;
    }
    if (typeof headersInit === "object") {
      var keys = Object.keys(headersInit);
      for (var j = 0; j < keys.length; j += 1) {
        var k = keys[j];
        if (headersInit[k] !== undefined && headersInit[k] !== null) {
          out[k.toLowerCase()] = String(headersInit[k]);
        }
      }
    }
    return out;
  }

  async function serializeBody(bodyInit) {
    if (bodyInit === undefined || bodyInit === null) return undefined;
    if (typeof bodyInit === "string") return bodyInit;
    if (bodyInit instanceof URLSearchParams) return bodyInit.toString();
    if (typeof Blob !== "undefined" && bodyInit instanceof Blob) return await bodyInit.text();
    if (bodyInit instanceof ArrayBuffer || ArrayBuffer.isView(bodyInit)) {
      return new TextDecoder().decode(bodyInit);
    }
    return String(bodyInit);
  }

  window.fetch = async function ldvhMcpFetch(input, init) {
    var rawUrl = typeof input === "string"
      ? input
      : (input instanceof URL ? input.toString() : (input && typeof input.url === "string" ? input.url : ""));
    var apiPath = extractApiPath(rawUrl);
    if (!apiPath) {
      return nativeFetch(input, init);
    }

    var signal = (init && init.signal) || (input && typeof Request !== "undefined" && input instanceof Request ? input.signal : undefined);
    if (signal && signal.aborted) {
      throw new DOMException("The operation was aborted.", "AbortError");
    }

    var method = String((init && init.method) || (input && typeof input === "object" && input.method) || "GET").toUpperCase();
    var headers = Object.assign(
      normalizeHeaders(input && typeof input === "object" ? input.headers : undefined),
      normalizeHeaders(init && init.headers)
    );
    var bodySource = init && init.body !== undefined
      ? init.body
      : (input && typeof Request !== "undefined" && input instanceof Request && method !== "GET" && method !== "HEAD" ? await input.clone().text() : undefined);
    var body = (method === "GET" || method === "HEAD") ? undefined : await serializeBody(bodySource);

    await readyPromise;
    if (signal && signal.aborted) {
      throw new DOMException("The operation was aborted.", "AbortError");
    }

    return new Promise(function (resolve, reject) {
      var task = {
        aborted: false,
        args: { method: method, path: apiPath, headers: headers, body: body },
        resolve: resolve,
        reject: reject
      };
      if (signal) {
        signal.addEventListener("abort", function () {
          task.aborted = true;
          reject(new DOMException("The operation was aborted.", "AbortError"));
        }, { once: true });
      }
      pendingQueue.push(task);
      flushQueue();
    });
  };

  window.__LDVH_MCP_APP_BRIDGE__ = {
    openExternal: function (subPath) {
      if (!BASE_URL) return;
      var base = BASE_URL.replace(/\\/+$/, "");
      var suffix = typeof subPath === "string" && subPath.trim() ? subPath.trim() : "/";
      if (suffix.charAt(0) !== "/") suffix = "/" + suffix;
      var targetUrl = base + suffix;
      var id = nextRequestId++;
      try {
        window.parent.postMessage({
          jsonrpc: "2.0",
          id: id,
          method: "ui/open-link",
          params: { url: targetUrl }
        }, "*");
      } catch {
        /* ignore */
      }
    }
  };

  window.addEventListener("message", function (event) {
    var msg = event && event.data;
    if (!msg || typeof msg !== "object") return;

    if (msg.method === "ping" && msg.id !== undefined) {
      try {
        window.parent.postMessage({ jsonrpc: "2.0", id: msg.id, result: {} }, "*");
      } catch {
        /* ignore */
      }
      return;
    }

    if (msg.id === INIT_ID && msg.result) {
      if (msg.result.hostContext && msg.result.hostContext.theme) {
        applyHostTheme(msg.result.hostContext.theme);
      }
      try {
        window.parent.postMessage({
          jsonrpc: "2.0",
          method: "ui/notifications/initialized",
          params: {}
        }, "*");
      } catch {
        /* ignore */
      }
      resolveReady();
      return;
    }

    if (msg.id !== undefined && rpcCallbacks.has(msg.id)) {
      var task = rpcCallbacks.get(msg.id);
      rpcCallbacks.delete(msg.id);
      inFlightCount = Math.max(0, inFlightCount - 1);
      flushQueue();
      if (task.aborted) return;

      if (msg.error) {
        task.reject(new Error(msg.error.message || "MCP proxy error"));
        return;
      }
      var resObj = msg.result || {};
      if (resObj.isError) {
        var errText = Array.isArray(resObj.content) && resObj.content[0] && resObj.content[0].text
          ? resObj.content[0].text
          : "MCP proxy tool returned error";
        task.reject(new Error(errText));
        return;
      }
      var sc = resObj.structuredContent;
      if (!sc && Array.isArray(resObj.content) && resObj.content[0] && typeof resObj.content[0].text === "string") {
        try { sc = JSON.parse(resObj.content[0].text); } catch { sc = null; }
      }
      sc = sc || {};
      var status = typeof sc.status === "number" ? sc.status : 502;
      var statusText = typeof sc.statusText === "string" ? sc.statusText : "";
      var contentType = typeof sc.contentType === "string" && sc.contentType ? sc.contentType : "application/json; charset=utf-8";
      var responseInit = { status: status, statusText: statusText, headers: { "content-type": contentType } };
      if (status === 204 || status === 304) {
        task.resolve(new Response(null, responseInit));
        return;
      }
      var rawBody = typeof sc.body === "string" ? sc.body : "";
      var payloadBody = sc.isBase64 ? decodeBase64Bytes(rawBody) : rawBody;
      task.resolve(new Response(payloadBody, responseInit));
      return;
    }

    if (msg.method === "ui/notifications/host-context-changed" && msg.params) {
      if (msg.params.theme) applyHostTheme(msg.params.theme);
      return;
    }

    if (msg.method === "ui/notifications/tool-input" && msg.params) {
      dispatchNavigation(extractNavTarget(msg.params.arguments));
      return;
    }

    if (msg.method === "ui/notifications/tool-result" && msg.params) {
      dispatchNavigation(extractNavTarget(msg.params.structuredContent));
      return;
    }

    if (msg.method === "ui/resource-teardown" && msg.id !== undefined) {
      try {
        window.parent.postMessage({ jsonrpc: "2.0", id: msg.id, result: {} }, "*");
      } catch {
        /* ignore */
      }
    }
  });

  try {
    window.parent.postMessage({
      jsonrpc: "2.0",
      id: INIT_ID,
      method: "ui/initialize",
      params: {
        protocolVersion: "2026-01-26",
        appInfo: { name: "ld-vibe-harness", version: ${JSON.stringify(PACKAGE_VERSION)} },
        appCapabilities: {}
      }
    }, "*");
  } catch {
    resolveReady();
  }
})();`;
}

function buildCompressedBootstrapHtml({ safeCss, safeJs, bridgeJs }) {
  const payload = JSON.stringify({ css: safeCss, js: safeJs });
  const gzBase64 = gzipSync(Buffer.from(payload, "utf8"), { level: 9 }).toString("base64");
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>LDVH Cognition Center</title>
</head>
<body>
  <div id="root"></div>
  <script>${bridgeJs}</script>
  <script type="module">
    (async function () {
      var b64 = ${JSON.stringify(gzBase64)};
      var bin = atob(b64);
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      var ds = new DecompressionStream("gzip");
      var stream = new Blob([bytes]).stream().pipeThrough(ds);
      var json = await new Response(stream).text();
      var data = JSON.parse(json);
      var styleEl = document.createElement("style");
      styleEl.textContent = data.css || "";
      document.head.appendChild(styleEl);
      var scriptEl = document.createElement("script");
      scriptEl.type = "module";
      scriptEl.textContent = data.js || "";
      document.body.appendChild(scriptEl);
    })();
  </script>
</body>
</html>`;
}

/**
 * 生成供 Antigravity MCP App 容器加载的单文件自包含 HTML（内联 CSS/JS/资源与 tools/call API 代理桥）。
 */
export function buildLdvhMcpAppHtml({ webUrl = null, origin = null, distDir = DEFAULT_DIST_DIR } = {}) {
  const safeBaseUrl = buildDashboardUrl(webUrl) ?? "";
  const safeOrigin = typeof origin === "string" && origin.trim().length > 0
    ? origin.trim()
    : (safeBaseUrl ? new URL(safeBaseUrl).origin : "");
  const resolvedDistDir = resolve(distDir || DEFAULT_DIST_DIR);
  const indexHtmlPath = join(resolvedDistDir, "index.html");

  if (!existsSync(indexHtmlPath)) {
    return buildFallbackHtml();
  }

  let mtimeMs = 0;
  try {
    mtimeMs = statSync(indexHtmlPath).mtimeMs;
  } catch {
    mtimeMs = 0;
  }
  const cacheKey = `${resolvedDistDir}\0${mtimeMs}\0${safeBaseUrl}`;
  const cached = htmlCache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }

  const indexHtml = readFileSync(indexHtmlPath, "utf8");
  const cssMatch = indexHtml.match(/href="([^"]+\.css)"/i);
  const jsMatch = indexHtml.match(/src="([^"]+\.js)"/i);
  const cssPath = cssMatch ? resolveDistAssetPath(resolvedDistDir, cssMatch[1]) : null;
  const jsPath = jsMatch ? resolveDistAssetPath(resolvedDistDir, jsMatch[1]) : null;

  if (!cssPath || !jsPath || !existsSync(cssPath) || !existsSync(jsPath)) {
    return buildFallbackHtml();
  }

  const rawCss = readFileSync(cssPath, "utf8");
  const rawJs = readFileSync(jsPath, "utf8");
  const inlinedJs = inlineStaticAssetsInJs(rawJs, resolvedDistDir);
  const safeCss = escapeInlineStyle(rawCss);
  const safeJs = escapeInlineScript(inlinedJs);
  const bridgeJs = escapeInlineScript(buildBridgeScript(safeBaseUrl, safeOrigin));

  let html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>LDVH Cognition Center</title>
  <style>${safeCss}</style>
</head>
<body>
  <div id="root"></div>
  <script>${bridgeJs}</script>
  <script type="module">${safeJs}</script>
</body>
</html>`;

  if (Buffer.byteLength(html, "utf8") > MCP_APP_INLINE_SOFT_LIMIT) {
    html = buildCompressedBootstrapHtml({ safeCss, safeJs, bridgeJs });
  }

  htmlCache.set(cacheKey, html);
  return html;
}

/**
 * 生成专用于 Antigravity 对话流内嵌展示的「LDVH 收口前把关倒计时交互卡片」超轻量自包含 HTML。
 * 特性：
 * - 零看板 SPA 依赖、零解压延迟，10ms 首屏即出，永不误渲染看板首页；
 * - 遵循 SEP-1865 协议：自动上报 ui/notifications/size-changed 撑开 inline iframe 高度；
 * - 通过 app-only MCP 工具（ldvh_review_ask_state / ldvh_review_ask_action）直连后端状态机，零 Express 代理依赖；
 * - 倒计时刷新仅原地更新数字与进度条，不销毁重绘按钮 DOM，点击零丢帧。
 */
export function buildReviewAskMcpAppHtml() {
  const versionLiteral = JSON.stringify(PACKAGE_VERSION);
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>LDVH 收口前把关</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg-page: transparent;
      --bg-card: var(--color-background-primary, #ffffff);
      --bg-subtle: var(--color-background-secondary, #f6f7f9);
      --bg-hover: var(--color-background-tertiary, #eef0f4);
      --fg-primary: var(--color-text-primary, #18181b);
      --fg-secondary: var(--color-text-secondary, #52525b);
      --fg-tertiary: var(--color-text-tertiary, #71717a);
      --border-main: var(--color-border-primary, #e4e4e7);
      --border-subtle: var(--color-border-secondary, #eceef2);
      --amber-bg: #fffbeb;
      --amber-fg: #b45309;
      --amber-border: #fde68a;
      --amber-bar: #f59e0b;
      --blue-bg: #eff6ff;
      --blue-fg: #1d4ed8;
      --blue-border: #bfdbfe;
      --blue-bar: #3b82f6;
      --green-bg: #ecfdf5;
      --green-fg: #047857;
      --green-border: #a7f3d0;
      --red-bg: #fef2f2;
      --red-fg: #b91c1c;
      --red-border: #fecaca;
      --accent-bg: #18181b;
      --accent-fg: #ffffff;
      --accent-hover: #27272a;
      --font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif);
    }
    html.dark, html[data-theme="dark"] {
      --bg-card: var(--color-background-primary, #18191d);
      --bg-subtle: var(--color-background-secondary, #22242a);
      --bg-hover: var(--color-background-tertiary, #2c2f37);
      --fg-primary: var(--color-text-primary, #f4f4f5);
      --fg-secondary: var(--color-text-secondary, #b4b7c2);
      --fg-tertiary: var(--color-text-tertiary, #8e92a0);
      --border-main: var(--color-border-primary, #30333d);
      --border-subtle: var(--color-border-secondary, #282b33);
      --amber-bg: rgba(245, 158, 11, 0.14);
      --amber-fg: #fbbf24;
      --amber-border: rgba(245, 158, 11, 0.35);
      --amber-bar: #f59e0b;
      --blue-bg: rgba(59, 130, 246, 0.16);
      --blue-fg: #93c5fd;
      --blue-border: rgba(59, 130, 246, 0.38);
      --blue-bar: #60a5fa;
      --green-bg: rgba(16, 185, 129, 0.15);
      --green-fg: #6ee7b7;
      --green-border: rgba(16, 185, 129, 0.35);
      --red-bg: rgba(239, 68, 68, 0.15);
      --red-fg: #fca5a5;
      --red-border: rgba(239, 68, 68, 0.35);
      --accent-bg: #f4f4f5;
      --accent-fg: #111215;
      --accent-hover: #e4e4e7;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      background: var(--bg-page);
      color: var(--fg-primary);
      font-family: var(--font-family);
      -webkit-font-smoothing: antialiased;
    }
    body {
      padding: 4px 2px 8px;
    }
    #card-shell {
      width: 100%;
      border-radius: 12px;
      border: 1px solid var(--border-main);
      background: var(--bg-card);
      overflow: hidden;
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.06);
    }
    .progress-track {
      width: 100%;
      height: 4px;
      background: var(--bg-subtle);
      overflow: hidden;
    }
    .progress-fill {
      height: 100%;
      width: 100%;
      background: var(--amber-bar);
      transition: width 0.12s linear, background-color 0.2s ease;
    }
    .progress-fill.paused {
      background: var(--blue-bar);
      width: 100% !important;
    }
    .progress-fill.hidden {
      display: none;
    }
    .card-body {
      padding: 14px 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .header-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .title-group {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .status-dot {
      width: 9px;
      height: 9px;
      border-radius: 999px;
      background: var(--amber-bar);
      flex: 0 0 auto;
    }
    .status-dot.counting {
      box-shadow: 0 0 0 3px var(--amber-bg);
    }
    .status-dot.paused {
      background: var(--blue-bar);
      box-shadow: 0 0 0 3px var(--blue-bg);
    }
    .status-dot.answered {
      background: #10b981;
      box-shadow: 0 0 0 3px var(--green-bg);
    }
    .status-dot.timed_out {
      background: var(--fg-tertiary);
    }
    .card-title {
      font-size: 14px;
      font-weight: 600;
      color: var(--fg-primary);
      line-height: 1.3;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 10px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      border: 1px solid transparent;
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
    }
    .badge.counting {
      background: var(--amber-bg);
      color: var(--amber-fg);
      border-color: var(--amber-border);
    }
    .badge.paused {
      background: var(--blue-bg);
      color: var(--blue-fg);
      border-color: var(--blue-border);
    }
    .badge.answered {
      background: var(--green-bg);
      color: var(--green-fg);
      border-color: var(--green-border);
    }
    .badge.timed_out {
      background: var(--bg-subtle);
      color: var(--fg-secondary);
      border-color: var(--border-main);
    }
    .summary-box {
      padding: 10px 12px;
      border-radius: 8px;
      background: var(--bg-subtle);
      border: 1px solid var(--border-subtle);
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .task-line {
      font-size: 13px;
      font-weight: 600;
      color: var(--fg-primary);
      line-height: 1.45;
      word-break: break-word;
    }
    .summary-line {
      font-size: 12.5px;
      color: var(--fg-secondary);
      line-height: 1.5;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .actions-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 8px;
    }
    @media (max-width: 520px) {
      .actions-grid {
        grid-template-columns: 1fr;
      }
    }
    button.choice-btn {
      appearance: none;
      border: 1px solid var(--border-main);
      background: var(--bg-card);
      color: var(--fg-primary);
      border-radius: 9px;
      padding: 10px 12px;
      text-align: left;
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 3px;
      transition: background-color 0.15s ease, border-color 0.15s ease, transform 0.08s ease;
      font-family: inherit;
    }
    button.choice-btn:hover:not(:disabled) {
      background: var(--bg-hover);
      border-color: var(--fg-tertiary);
    }
    button.choice-btn:active:not(:disabled) {
      transform: translateY(1px);
    }
    button.choice-btn.primary {
      background: var(--accent-bg);
      color: var(--accent-fg);
      border-color: var(--accent-bg);
    }
    button.choice-btn.primary:hover:not(:disabled) {
      background: var(--accent-hover);
      border-color: var(--accent-hover);
    }
    button.choice-btn.primary .btn-sub {
      color: var(--accent-fg);
      opacity: 0.78;
    }
    button.choice-btn:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }
    .btn-label {
      font-size: 13.5px;
      font-weight: 600;
      line-height: 1.3;
    }
    .btn-sub {
      font-size: 11.5px;
      color: var(--fg-tertiary);
      line-height: 1.35;
    }
    .pause-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
      padding-top: 2px;
    }
    button.pause-btn {
      appearance: none;
      width: 100%;
      border: 1px solid var(--amber-border);
      background: var(--amber-bg);
      color: var(--amber-fg);
      border-radius: 9px;
      padding: 9px 14px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      transition: filter 0.15s ease, transform 0.08s ease;
      font-family: inherit;
    }
    button.pause-btn:hover:not(:disabled) {
      filter: brightness(0.96);
    }
    button.pause-btn:active:not(:disabled) {
      transform: translateY(1px);
    }
    button.pause-btn:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }
    .paused-banner {
      width: 100%;
      padding: 9px 12px;
      border-radius: 9px;
      background: var(--blue-bg);
      border: 1px solid var(--blue-border);
      color: var(--blue-fg);
      font-size: 12.5px;
      font-weight: 500;
      line-height: 1.45;
    }
    .final-banner {
      padding: 10px 12px;
      border-radius: 9px;
      border: 1px solid var(--border-main);
      background: var(--bg-subtle);
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .final-banner.answered {
      background: var(--green-bg);
      border-color: var(--green-border);
      color: var(--green-fg);
    }
    .final-title {
      font-size: 13.5px;
      font-weight: 600;
      line-height: 1.4;
    }
    .final-sub {
      font-size: 12px;
      opacity: 0.88;
      line-height: 1.45;
    }
    .error-banner {
      padding: 8px 10px;
      border-radius: 8px;
      background: var(--red-bg);
      border: 1px solid var(--red-border);
      color: var(--red-fg);
      font-size: 12px;
      line-height: 1.4;
    }
    .loading-text {
      font-size: 13px;
      color: var(--fg-secondary);
      padding: 4px 0;
    }
    .hidden {
      display: none !important;
    }
  </style>
</head>
<body>
  <div id="card-shell">
    <div id="progress-track" class="progress-track hidden">
      <div id="progress-fill" class="progress-fill"></div>
    </div>
    <div class="card-body">
      <div class="header-row">
        <div class="title-group">
          <span id="status-dot" class="status-dot counting"></span>
          <span id="card-title" class="card-title">LDVH 收口前把关</span>
        </div>
        <span id="status-badge" class="badge counting">准备中…</span>
      </div>

      <div id="loading-panel" class="loading-text">正在加载收口前把关请示卡片…</div>

      <div id="summary-box" class="summary-box hidden">
        <div id="task-line" class="task-line hidden"></div>
        <div id="summary-line" class="summary-line"></div>
      </div>

      <div id="actions-section" class="hidden">
        <div class="actions-grid">
          <button type="button" class="choice-btn primary" data-decision="review">
            <span class="btn-label" id="opt-review-label">代理复核</span>
            <span class="btn-sub">派零上下文子代理独立核对</span>
          </button>
          <button type="button" class="choice-btn" data-decision="self-review">
            <span class="btn-label" id="opt-self-label">主控自查</span>
            <span class="btn-sub">由主控亲自逐项核对并说明</span>
          </button>
          <button type="button" class="choice-btn" data-decision="skip">
            <span class="btn-label" id="opt-skip-label">直接推进</span>
            <span class="btn-sub">本次不做核对，直接收口</span>
          </button>
        </div>
      </div>

      <div id="pause-section" class="pause-row hidden">
        <button type="button" id="pause-btn" class="pause-btn">⏸ 取消倒计时，等待我决策</button>
        <div id="paused-banner" class="paused-banner hidden">✓ 倒计时已取消，绝不会自动跳过。你可以从容查看改动后再点选上方按钮。</div>
      </div>

      <div id="final-banner" class="final-banner hidden">
        <div id="final-title" class="final-title"></div>
        <div id="final-sub" class="final-sub"></div>
      </div>

      <div id="error-banner" class="error-banner hidden"></div>
    </div>
  </div>

  <script>
    (function () {
      var INIT_ID = 1;
      var nextRpcId = 2;
      var rpcWaiters = new Map();
      var initialized = false;
      var queuedCalls = [];
      var activeRequestId = "";
      var record = null;
      var busy = false;
      var startCountdownSent = false;
      var timeoutSent = false;
      var countdownAnchorPerf = 0;
      var countdownAnchorRemainingMs = 0;
      var tickTimer = null;
      var syncTimer = null;
      var lastReportedHeight = 0;
      var resizeRaf = 0;

      var DECISION_LABELS = {
        review: "代理复核",
        "self-review": "主控自查",
        skip: "直接推进"
      };

      var shellEl = document.getElementById("card-shell");
      var progressTrackEl = document.getElementById("progress-track");
      var progressFillEl = document.getElementById("progress-fill");
      var statusDotEl = document.getElementById("status-dot");
      var statusBadgeEl = document.getElementById("status-badge");
      var loadingPanelEl = document.getElementById("loading-panel");
      var summaryBoxEl = document.getElementById("summary-box");
      var taskLineEl = document.getElementById("task-line");
      var summaryLineEl = document.getElementById("summary-line");
      var actionsSectionEl = document.getElementById("actions-section");
      var pauseSectionEl = document.getElementById("pause-section");
      var pauseBtnEl = document.getElementById("pause-btn");
      var pausedBannerEl = document.getElementById("paused-banner");
      var finalBannerEl = document.getElementById("final-banner");
      var finalTitleEl = document.getElementById("final-title");
      var finalSubEl = document.getElementById("final-sub");
      var errorBannerEl = document.getElementById("error-banner");
      var choiceButtons = Array.prototype.slice.call(document.querySelectorAll("button.choice-btn"));

      function applyTheme(theme) {
        if (theme !== "light" && theme !== "dark") return;
        var root = document.documentElement;
        root.classList.remove("light", "dark");
        root.classList.add(theme);
        root.setAttribute("data-theme", theme);
      }

      function applyStyleVariables(vars) {
        if (!vars || typeof vars !== "object") return;
        var rootStyle = document.documentElement.style;
        var keys = Object.keys(vars);
        for (var i = 0; i < keys.length; i += 1) {
          var k = keys[i];
          var v = vars[k];
          if (typeof k === "string" && k.indexOf("--") === 0 && typeof v === "string") {
            rootStyle.setProperty(k, v);
          }
        }
      }

      function applyHostContext(ctx) {
        if (!ctx || typeof ctx !== "object") return;
        if (ctx.theme) applyTheme(ctx.theme);
        if (ctx.styles && ctx.styles.variables) {
          applyStyleVariables(ctx.styles.variables);
        }
      }

      function scheduleResize(force) {
        if (resizeRaf) cancelAnimationFrame(resizeRaf);
        resizeRaf = requestAnimationFrame(function () {
          resizeRaf = 0;
          if (!shellEl) return;
          var rect = shellEl.getBoundingClientRect();
          var nextHeight = Math.max(72, Math.min(760, Math.ceil(rect.height) + 14));
          if (!force && Math.abs(nextHeight - lastReportedHeight) < 2) return;
          lastReportedHeight = nextHeight;
          try {
            window.parent.postMessage({
              jsonrpc: "2.0",
              method: "ui/notifications/size-changed",
              params: { height: nextHeight }
            }, "*");
          } catch {
            /* ignore */
          }
        });
      }

      function setError(message) {
        if (!message) {
          errorBannerEl.textContent = "";
          errorBannerEl.classList.add("hidden");
        } else {
          errorBannerEl.textContent = String(message);
          errorBannerEl.classList.remove("hidden");
        }
        scheduleResize(false);
      }

      function setButtonsDisabled(disabled) {
        for (var i = 0; i < choiceButtons.length; i += 1) {
          choiceButtons[i].disabled = disabled;
        }
        pauseBtnEl.disabled = disabled;
      }

      function stopTimers() {
        if (tickTimer !== null) {
          clearInterval(tickTimer);
          tickTimer = null;
        }
        if (syncTimer !== null) {
          clearInterval(syncTimer);
          syncTimer = null;
        }
      }

      function callAppTool(name, args) {
        return new Promise(function (resolve, reject) {
          var payload = { name: name, args: args, resolve: resolve, reject: reject };
          if (!initialized) {
            queuedCalls.push(payload);
            return;
          }
          sendToolCall(payload);
        });
      }

      function sendToolCall(item) {
        var id = nextRpcId++;
        rpcWaiters.set(id, item);
        try {
          window.parent.postMessage({
            jsonrpc: "2.0",
            id: id,
            method: "tools/call",
            params: {
              name: item.name,
              arguments: item.args
            }
          }, "*");
        } catch (err) {
          rpcWaiters.delete(id);
          item.reject(err);
        }
      }

      function flushQueuedCalls() {
        while (queuedCalls.length > 0) {
          sendToolCall(queuedCalls.shift());
        }
      }

      function extractStructured(resultObj) {
        if (!resultObj || typeof resultObj !== "object") return null;
        if (resultObj.structuredContent && typeof resultObj.structuredContent === "object") {
          return resultObj.structuredContent;
        }
        if (resultObj.result && typeof resultObj.result === "object") {
          if (resultObj.result.structuredContent && typeof resultObj.result.structuredContent === "object") {
            return resultObj.result.structuredContent;
          }
        }
        var content = Array.isArray(resultObj.content)
          ? resultObj.content
          : (resultObj.result && Array.isArray(resultObj.result.content) ? resultObj.result.content : null);
        if (content && content[0] && typeof content[0].text === "string") {
          try {
            var parsed = JSON.parse(content[0].text);
            if (parsed && typeof parsed === "object") return parsed;
          } catch {
            /* ignore */
          }
        }
        return null;
      }

      function nowMonotonicMs() {
        return typeof performance !== "undefined" && typeof performance.now === "function"
          ? performance.now()
          : Date.now();
      }

      function computeServerRemainingMs(rec) {
        var totalMs = Math.max(1000, Number((rec && rec.timeoutSeconds) || 30) * 1000);
        if (!rec) return totalMs;
        if (rec.status === "pending_card" || rec.status === "awaiting_render") {
          return totalMs;
        }
        if (typeof rec.remainingMs === "number" && Number.isFinite(rec.remainingMs)) {
          return Math.max(0, Math.min(totalMs, rec.remainingMs));
        }
        if (typeof rec.expiresAt === "number" && typeof rec.serverNow === "number") {
          return Math.max(0, Math.min(totalMs, rec.expiresAt - rec.serverNow));
        }
        if (typeof rec.expiresAt === "number") {
          return Math.max(0, Math.min(totalMs, rec.expiresAt - Date.now()));
        }
        return totalMs;
      }

      function getCurrentRemainingMs() {
        if (!record) return 0;
        if (record.status === "pending_card" || record.status === "awaiting_render") {
          return Math.max(1000, Number(record.timeoutSeconds || 30) * 1000);
        }
        if (record.status !== "counting") return 0;
        var elapsed = Math.max(0, nowMonotonicMs() - countdownAnchorPerf);
        return Math.max(0, countdownAnchorRemainingMs - elapsed);
      }

      function maybeStartCountdownAfterPaint() {
        if (!initialized || startCountdownSent || busy || !activeRequestId || !record) return;
        if (record.status !== "pending_card" && record.status !== "awaiting_render") return;
        startCountdownSent = true;
        var trigger = function () {
          callAppTool("ldvh_review_ask_action", { requestId: activeRequestId, action: "start_countdown" })
            .then(function (data) {
              if (data && data.record) {
                applyRecord(data.record);
              } else {
                startCountdownSent = false;
              }
            })
            .catch(function () {
              startCountdownSent = false;
            });
        };
        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(trigger);
        } else {
          setTimeout(trigger, 0);
        }
      }

      function updateCountdownVisualOnly() {
        if (!record) return;
        if (record.status === "pending_card" || record.status === "awaiting_render") {
          var fullSec = Number(record.timeoutSeconds || 30);
          statusBadgeEl.textContent = "准备开始 " + fullSec + " 秒倒计时…";
          progressFillEl.style.width = "100%";
          return;
        }
        if (record.status !== "counting") return;
        var totalMs = Math.max(1000, Number(record.timeoutSeconds || 30) * 1000);
        var remainingMs = getCurrentRemainingMs();
        var remainingSec = Math.ceil(remainingMs / 1000);
        var pct = Math.max(0, Math.min(100, (remainingMs / totalMs) * 100));
        statusBadgeEl.textContent = "剩余 " + remainingSec + " 秒 · 到点自动推进";
        progressFillEl.style.width = pct.toFixed(1) + "%";
        if (remainingMs <= 0 && !timeoutSent && !busy && activeRequestId) {
          timeoutSent = true;
          callAppTool("ldvh_review_ask_action", { requestId: activeRequestId, action: "timeout" })
            .then(function (data) {
              if (data && data.record) {
                if (data.record.status === "counting") {
                  timeoutSent = false;
                }
                applyRecord(data.record);
              } else {
                timeoutSent = false;
              }
            })
            .catch(function () {
              timeoutSent = false;
            });
        }
      }

      function ensureTimersForRecord(rec) {
        stopTimers();
        if (!rec) return;
        if (rec.status === "counting") {
          tickTimer = setInterval(updateCountdownVisualOnly, 120);
          syncTimer = setInterval(function () {
            if (!busy && activeRequestId) void refreshState();
          }, 1000);
        } else if (rec.status === "pending_card" || rec.status === "awaiting_render" || rec.status === "paused") {
          syncTimer = setInterval(function () {
            if (!busy && activeRequestId) void refreshState();
          }, 1200);
        }
      }

      function applyRecord(nextRecord) {
        if (!nextRecord || typeof nextRecord !== "object") return;
        record = nextRecord;
        if (typeof nextRecord.requestId === "string" && nextRecord.requestId) {
          activeRequestId = nextRecord.requestId;
        }
        var status = nextRecord.status || "counting";
        if (status === "counting") {
          countdownAnchorPerf = nowMonotonicMs();
          countdownAnchorRemainingMs = computeServerRemainingMs(nextRecord);
          if (countdownAnchorRemainingMs > 0) {
            timeoutSent = false;
          }
        }
        loadingPanelEl.classList.add("hidden");

        var opts = Array.isArray(nextRecord.options) ? nextRecord.options : [];
        if (opts[0]) document.getElementById("opt-review-label").textContent = opts[0];
        if (opts[1]) document.getElementById("opt-self-label").textContent = opts[1];
        if (opts[2]) document.getElementById("opt-skip-label").textContent = opts[2];

        var visualStatus = (status === "pending_card" || status === "awaiting_render") ? "counting" : status;
        statusDotEl.className = "status-dot " + visualStatus;
        statusBadgeEl.className = "badge " + visualStatus;

        var isPreCounting = status === "pending_card" || status === "awaiting_render";
        var isInteractive = isPreCounting || status === "counting" || status === "paused";

        if (isInteractive) {
          progressTrackEl.classList.remove("hidden");
          progressFillEl.classList.remove("hidden");
          if (status === "paused") {
            progressFillEl.classList.add("paused");
            statusBadgeEl.textContent = "已取消倒计时 · 等待你决策";
          } else {
            progressFillEl.classList.remove("paused");
            updateCountdownVisualOnly();
          }

          summaryBoxEl.classList.remove("hidden");
          if (typeof nextRecord.task === "string" && nextRecord.task.trim()) {
            taskLineEl.textContent = nextRecord.task.trim();
            taskLineEl.classList.remove("hidden");
          } else {
            taskLineEl.classList.add("hidden");
          }
          var summaryText = (typeof nextRecord.conclusionSummary === "string" && nextRecord.conclusionSummary.trim())
            ? nextRecord.conclusionSummary.trim()
            : (typeof nextRecord.question === "string" ? nextRecord.question.trim() : "");
          summaryLineEl.textContent = summaryText || "请选择本次收口前把关处理方式：";

          actionsSectionEl.classList.remove("hidden");
          pauseSectionEl.classList.remove("hidden");
          if (status === "counting" || isPreCounting) {
            pauseBtnEl.classList.remove("hidden");
            pausedBannerEl.classList.add("hidden");
          } else {
            pauseBtnEl.classList.add("hidden");
            pausedBannerEl.classList.remove("hidden");
          }
          finalBannerEl.classList.add("hidden");
          setButtonsDisabled(busy);
        } else {
          progressTrackEl.classList.add("hidden");
          summaryBoxEl.classList.add("hidden");
          actionsSectionEl.classList.add("hidden");
          pauseSectionEl.classList.add("hidden");
          finalBannerEl.classList.remove("hidden");

          if (status === "answered") {
            var label = DECISION_LABELS[nextRecord.decision] || String(nextRecord.decision || "已选择");
            statusBadgeEl.textContent = "已选择：" + label;
            finalBannerEl.className = "final-banner answered";
            finalTitleEl.textContent = "✓ 已选择「" + label + "」";
            finalSubEl.textContent = "已通知主控按你的决策继续执行，无需重复操作。";
          } else {
            var sec = Number(nextRecord.timeoutSeconds || 30);
            statusBadgeEl.textContent = "倒计时已到点";
            finalBannerEl.className = "final-banner";
            finalTitleEl.textContent = "⏱ 倒计时 " + sec + " 秒已到点，未收到点击";
            finalSubEl.textContent = "已按「未取得答复、直接推进」通知主控继续（不记录为 Human 决定）。";
          }
        }

        ensureTimersForRecord(nextRecord);
        scheduleResize(true);
        if (isPreCounting) {
          maybeStartCountdownAfterPaint();
        }
      }

      async function refreshState() {
        if (!activeRequestId) return;
        try {
          var data = await callAppTool("ldvh_review_ask_state", { requestId: activeRequestId });
          if (data && data.record) {
            setError("");
            applyRecord(data.record);
          } else if (data && data.error) {
            setError(data.error);
          }
        } catch (err) {
          if (!record) {
            setError("读取请示卡片失败：" + (err && err.message ? err.message : String(err)));
          }
        }
      }

      async function runAction(action, decision) {
        if (!activeRequestId || busy) return;
        busy = true;
        setError("");
        setButtonsDisabled(true);
        try {
          var args = { requestId: activeRequestId, action: action };
          if (decision) args.decision = decision;
          var data = await callAppTool("ldvh_review_ask_action", args);
          if (data && data.record) {
            applyRecord(data.record);
          } else {
            setError((data && data.error) || "操作未能生效，请重试");
          }
        } catch (err) {
          setError("提交操作失败：" + (err && err.message ? err.message : String(err)));
        } finally {
          busy = false;
          if (record && (record.status === "pending_card" || record.status === "awaiting_render" || record.status === "counting" || record.status === "paused")) {
            setButtonsDisabled(false);
          }
        }
      }

      for (var i = 0; i < choiceButtons.length; i += 1) {
        (function (btn) {
          btn.addEventListener("click", function () {
            var decision = btn.getAttribute("data-decision");
            if (decision) void runAction("decide", decision);
          });
        })(choiceButtons[i]);
      }

      pauseBtnEl.addEventListener("click", function () {
        void runAction("pause");
      });

      if (typeof ResizeObserver !== "undefined" && shellEl) {
        var ro = new ResizeObserver(function () {
          scheduleResize(false);
        });
        ro.observe(shellEl);
      }

      window.addEventListener("message", function (event) {
        var msg = event && event.data;
        if (!msg || typeof msg !== "object") return;

        if (msg.method === "ping" && msg.id !== undefined) {
          try {
            window.parent.postMessage({ jsonrpc: "2.0", id: msg.id, result: {} }, "*");
          } catch {
            /* ignore */
          }
          return;
        }

        if (msg.method === "ui/resource-teardown" && msg.id !== undefined) {
          stopTimers();
          try {
            window.parent.postMessage({ jsonrpc: "2.0", id: msg.id, result: {} }, "*");
          } catch {
            /* ignore */
          }
          return;
        }

        if (msg.id === INIT_ID && msg.result) {
          applyHostContext(msg.result.hostContext);
          try {
            window.parent.postMessage({
              jsonrpc: "2.0",
              method: "ui/notifications/initialized",
              params: {}
            }, "*");
          } catch {
            /* ignore */
          }
          initialized = true;
          flushQueuedCalls();
          scheduleResize(true);
          maybeStartCountdownAfterPaint();
          return;
        }

        if (msg.id !== undefined && rpcWaiters.has(msg.id)) {
          var waiter = rpcWaiters.get(msg.id);
          rpcWaiters.delete(msg.id);
          if (msg.error) {
            waiter.reject(new Error(msg.error.message || "MCP tool error"));
            return;
          }
          var resObj = msg.result || {};
          if (resObj.isError) {
            var errMsg = Array.isArray(resObj.content) && resObj.content[0] && resObj.content[0].text
              ? resObj.content[0].text
              : "工具执行返回错误";
            waiter.reject(new Error(errMsg));
            return;
          }
          waiter.resolve(extractStructured(resObj) || {});
          return;
        }

        if (msg.method === "ui/notifications/host-context-changed" && msg.params) {
          applyHostContext(msg.params);
          return;
        }

        if (msg.method === "ui/notifications/tool-input" && msg.params) {
          var inputArgs = msg.params.arguments || msg.params;
          var reqId = inputArgs && (inputArgs.request_id || inputArgs.requestId);
          if (typeof reqId === "string" && reqId.trim()) {
            activeRequestId = reqId.trim();
            if (!record) {
              loadingPanelEl.textContent = "正在加载把关请示卡片…";
              void refreshState();
            }
          }
          scheduleResize(false);
          return;
        }

        if (msg.method === "ui/notifications/tool-result" && msg.params) {
          var sc = extractStructured(msg.params);
          if (sc && sc.record) {
            setError("");
            applyRecord(sc.record);
            if (sc.record.status === "counting" || sc.record.status === "paused") {
              void refreshState();
            }
          } else if (sc && typeof sc.requestId === "string" && sc.requestId.trim()) {
            activeRequestId = sc.requestId.trim();
            void refreshState();
          } else if (sc && sc.error) {
            loadingPanelEl.classList.add("hidden");
            statusBadgeEl.textContent = "状态不可用";
            setError(sc.error);
          }
          return;
        }
      });

      try {
        window.parent.postMessage({
          jsonrpc: "2.0",
          id: INIT_ID,
          method: "ui/initialize",
          params: {
            protocolVersion: "2026-01-26",
            appInfo: { name: "ldvh-review-ask-card", version: ${versionLiteral} },
            appCapabilities: {}
          }
        }, "*");
      } catch {
        initialized = true;
      }

      scheduleResize(true);
    })();
  </script>
</body>
</html>`;
}
