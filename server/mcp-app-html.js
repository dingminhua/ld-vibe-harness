import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

export const LDVH_APP_RESOURCE_URI = "ui://ldvh/app.html";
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
      window.parent.postMessage({ jsonrpc: "2.0", id: 1, method: "ui/initialize", params: { protocolVersion: "2026-01-26", appInfo: { name: "ld-vibe-harness", version: ${JSON.stringify(PACKAGE_VERSION)} }, appCapabilities: {} } }, "*");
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
    try {
      window.postMessage({ type: "ldvh:host-theme", theme: theme }, "*");
    } catch {
      /* ignore */
    }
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
      var raw = typeof subPath === "string" ? subPath.trim() : "";
      var targetUrl = "";
      if (new RegExp("^https?://", "i").test(raw)) {
        targetUrl = raw;
      } else {
        if (!BASE_URL) return;
        var base = BASE_URL.replace(/\\/+$/, "");
        var suffix = raw ? raw : "/";
        if (suffix.charAt(0) !== "/") suffix = "/" + suffix;
        targetUrl = base + suffix;
      }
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
  <title>LDVH 治理看板</title>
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
  <title>LDVH 治理看板</title>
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
