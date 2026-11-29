export const LDVH_APP_RESOURCE_URI = "ui://ldvh/app.html";
export const LDVH_APP_MIME_TYPE = "text/html;profile=mcp-app";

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
  const targetPath = cleanPage ? `${baseNormalized}/${cleanPage}` : baseNormalized;
  const url = new URL(targetPath);
  if (typeof projectId === "string" && projectId.trim().length > 0) {
    url.searchParams.set("project", projectId.trim());
  }
  return url.toString();
}

function escapeHtmlAttr(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("\"", "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/**
 * 生成供 Antigravity MCP App 容器加载的轻量自包含 HTML 壳，通过安全回环 iframe 嵌入本地 Web 看板。
 */
export function buildLdvhMcpAppHtml({ webUrl = null, origin = null } = {}) {
  const safeBaseUrl = typeof webUrl === "string" && webUrl.trim().length > 0 ? webUrl.trim() : "";
  const safeOrigin = typeof origin === "string" && origin.trim().length > 0
    ? origin.trim()
    : (safeBaseUrl ? new URL(safeBaseUrl).origin : "");

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>LDVH 治理看板</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #ffffff;
      --fg: #18181b;
      --muted: #52525b;
      --border: #e4e4e7;
    }
    html[data-theme="dark"] {
      --bg: #101114;
      --fg: #f4f4f5;
      --muted: #a1a1aa;
      --border: #27272a;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      overflow: hidden;
      display: flex;
      flex-direction: column;
      background: var(--bg);
      color: var(--fg);
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    #ldvh-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      height: 34px;
      padding: 0 10px;
      flex-shrink: 0;
      border-bottom: 1px solid var(--border);
      background: var(--bg);
      font-size: 12px;
    }
    #ldvh-toolbar[hidden] {
      display: none;
    }
    .ldvh-toolbar-left {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .ldvh-toolbar-title {
      font-weight: 600;
      white-space: nowrap;
    }
    #ldvh-url-label {
      color: var(--muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 11px;
    }
    .ldvh-toolbar-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .ldvh-tb-btn {
      height: 24px;
      padding: 0 8px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: transparent;
      color: var(--fg);
      font-size: 12px;
      line-height: 1;
      cursor: pointer;
    }
    .ldvh-tb-btn:hover {
      background: rgba(127, 127, 127, 0.12);
    }
    #ldvh-frame {
      display: block;
      flex: 1;
      min-height: 0;
      width: 100%;
      border: 0;
      background: var(--bg);
    }
    #ldvh-frame[hidden] {
      display: none;
    }
    #offline-state {
      display: none;
      place-items: center;
      width: 100%;
      height: 100%;
      padding: 24px;
      text-align: center;
    }
    #offline-state.visible {
      display: grid;
    }
    .card {
      max-width: 480px;
      padding: 20px 24px;
      border-radius: 10px;
      border: 1px solid var(--border);
    }
    .card h1 {
      margin: 0 0 8px;
      font-size: 16px;
    }
    .card p {
      margin: 0;
      font-size: 13px;
      line-height: 1.6;
      color: var(--muted);
    }
  </style>
</head>
<body>
  <header id="ldvh-toolbar"${safeBaseUrl ? "" : " hidden"}>
    <div class="ldvh-toolbar-left">
      <span class="ldvh-toolbar-title">LDVH</span>
      <span id="ldvh-url-label">${escapeHtmlAttr(safeBaseUrl)}</span>
    </div>
    <div class="ldvh-toolbar-actions">
      <button id="ldvh-reload-btn" class="ldvh-tb-btn" type="button" title="刷新看板">刷新</button>
      <button id="ldvh-open-external-btn" class="ldvh-tb-btn" type="button" title="在系统浏览器中打开当前看板">在浏览器打开 ↗</button>
    </div>
  </header>
  <iframe id="ldvh-frame" title="LDVH 治理看板" referrerpolicy="strict-origin-when-cross-origin"${safeBaseUrl ? ` src="${escapeHtmlAttr(safeBaseUrl)}"` : " hidden"}></iframe>
  <div id="offline-state"${safeBaseUrl ? "" : ` class="visible"`}>
    <div class="card">
      <h1>LDVH 本地 Web 服务未启用</h1>
      <p>当前 MCP 会话未启动本地回环 Web 服务（可能设置了 LDVH_DISABLE_DAEMON=1）。请通过标准插件配置启动 MCP Server 后重试。</p>
    </div>
  </div>
  <script>
    (function () {
      const BASE_URL = ${JSON.stringify(safeBaseUrl)};
      const ALLOWED_ORIGIN = ${JSON.stringify(safeOrigin)};
      const frame = document.getElementById("ldvh-frame");
      const toolbar = document.getElementById("ldvh-toolbar");
      const urlLabel = document.getElementById("ldvh-url-label");
      const reloadBtn = document.getElementById("ldvh-reload-btn");
      const openExternalBtn = document.getElementById("ldvh-open-external-btn");
      const offline = document.getElementById("offline-state");
      let currentTheme = null;
      let currentUrl = BASE_URL;
      let initRequestId = 1;
      let nextRequestId = 2;
      const openLinkRequests = new Map();

      function applyTheme(theme) {
        if (theme !== "light" && theme !== "dark") return;
        currentTheme = theme;
        document.documentElement.setAttribute("data-theme", theme);
        try {
          if (frame && frame.contentWindow && ALLOWED_ORIGIN) {
            frame.contentWindow.postMessage({ type: "ldvh:host-theme", theme }, ALLOWED_ORIGIN);
          }
        } catch {
          /* ignore */
        }
      }

      function isAllowedUrl(candidate) {
        if (typeof candidate !== "string" || !candidate || !ALLOWED_ORIGIN) return false;
        try {
          const parsed = new URL(candidate);
          return parsed.origin === ALLOWED_ORIGIN && (parsed.protocol === "http:" || parsed.protocol === "https:");
        } catch {
          return false;
        }
      }

      function navigateFrame(nextUrl) {
        if (!frame || !isAllowedUrl(nextUrl)) return;
        currentUrl = nextUrl;
        if (urlLabel) urlLabel.textContent = nextUrl;
        if (toolbar) toolbar.hidden = false;
        frame.hidden = false;
        if (offline) offline.classList.remove("visible");
        if (frame.getAttribute("src") !== nextUrl) {
          frame.setAttribute("src", nextUrl);
        }
      }

      if (reloadBtn) {
        reloadBtn.addEventListener("click", function () {
          if (!frame || !isAllowedUrl(currentUrl)) return;
          frame.setAttribute("src", currentUrl);
        });
      }

      async function fallbackOpenExternal(targetUrl) {
        try {
          const opened = window.open(targetUrl, "_blank", "noopener,noreferrer");
          if (opened) return;
        } catch {
          /* ignore */
        }
        try {
          if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
            await navigator.clipboard.writeText(targetUrl);
            if (openExternalBtn) {
              const prev = openExternalBtn.textContent;
              openExternalBtn.textContent = "已复制地址";
              setTimeout(function () { openExternalBtn.textContent = prev; }, 1600);
            }
          }
        } catch {
          /* ignore */
        }
      }

      if (openExternalBtn) {
        openExternalBtn.addEventListener("click", function () {
          if (!isAllowedUrl(currentUrl)) return;
          const reqId = nextRequestId++;
          openLinkRequests.set(reqId, currentUrl);
          try {
            window.parent.postMessage({
              jsonrpc: "2.0",
              id: reqId,
              method: "ui/open-link",
              params: { url: currentUrl }
            }, "*");
          } catch {
            openLinkRequests.delete(reqId);
            void fallbackOpenExternal(currentUrl);
          }
        });
      }

      function buildUrlFromArgs(args) {
        if (!BASE_URL || !args || typeof args !== "object") return BASE_URL;
        const base = BASE_URL.replace(/\\/+$/, "");
        let cleanPage = "";
        if (typeof args.page === "string") {
          const trimmed = args.page.trim().replace(/^\\/+/, "");
          if (trimmed && /^[A-Za-z0-9/_-]+$/.test(trimmed) && !trimmed.includes("..") && !trimmed.includes("//")) {
            cleanPage = trimmed;
          }
        }
        const url = new URL(cleanPage ? base + "/" + cleanPage : base);
        if (typeof args.projectId === "string" && args.projectId.trim()) {
          url.searchParams.set("project", args.projectId.trim());
        }
        return url.toString();
      }

      if (frame) {
        frame.addEventListener("load", function () {
          if (currentTheme) applyTheme(currentTheme);
        });
      }

      window.addEventListener("message", function (event) {
        const msg = event && event.data;
        if (!msg || typeof msg !== "object") return;

        if (openLinkRequests.has(msg.id)) {
          const targetUrl = openLinkRequests.get(msg.id);
          openLinkRequests.delete(msg.id);
          if (msg.error && targetUrl) {
            void fallbackOpenExternal(targetUrl);
          }
          return;
        }

        if (msg.id === initRequestId && msg.result) {
          if (msg.result.hostContext && msg.result.hostContext.theme) {
            applyTheme(msg.result.hostContext.theme);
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
          return;
        }

        if (msg.method === "ui/notifications/host-context-changed" && msg.params) {
          if (msg.params.theme) applyTheme(msg.params.theme);
          return;
        }

        if (msg.method === "ui/notifications/tool-input" && msg.params) {
          const nextUrl = buildUrlFromArgs(msg.params.arguments);
          navigateFrame(nextUrl);
          return;
        }

        if (msg.method === "ui/notifications/tool-result" && msg.params) {
          const sc = msg.params.structuredContent;
          if (sc && typeof sc.webUrl === "string") {
            navigateFrame(sc.webUrl);
            return;
          }
          const content = Array.isArray(msg.params.content) ? msg.params.content : [];
          for (const item of content) {
            if (item && typeof item.text === "string" && ALLOWED_ORIGIN) {
              const prefix = ALLOWED_ORIGIN + "/ldvh";
              const idx = item.text.indexOf(prefix);
              if (idx !== -1) {
                let end = idx + prefix.length;
                while (end < item.text.length && !/[\\s"'<>]/.test(item.text[end])) {
                  end += 1;
                }
                navigateFrame(item.text.slice(idx, end));
                return;
              }
            }
          }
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
          id: initRequestId,
          method: "ui/initialize",
          params: {
            protocolVersion: "2026-01-26",
            appInfo: { name: "ld-vibe-harness", version: "2.0.0" },
            appCapabilities: {}
          }
        }, "*");
      } catch {
        /* ignore */
      }
    })();
  </script>
</body>
</html>`;
}
