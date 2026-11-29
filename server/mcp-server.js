import { pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { collectLdvhTools } from "./tool-registry.js";
import { createDataPathResolver } from "../lib/data-paths.js";
import { createExperienceArming } from "../lib/experience-arming.js";
import { createHookEngine, createHookSharedState } from "../hooks/hook-engine.js";
import { startLocalDaemon } from "./local-daemon.js";
import { appendGateEvent } from "../lib/gate-events.js";
import {
  buildDashboardUrl,
  buildLdvhMcpAppHtml,
  LDVH_APP_MIME_TYPE,
  LDVH_APP_RESOURCE_URI,
} from "./mcp-app-html.js";

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const CONTEXT_PROPERTY_SCHEMA = Object.freeze({
  type: "object",
  description: "由 Antigravity PreToolUse Hook 自动注入的宿主可信上下文（禁止模型手工伪造）。",
  additionalProperties: true,
});

const DASHBOARD_TOOL_NAME = "ldvh_open_dashboard";

const DASHBOARD_TOOL_DEFINITION = Object.freeze({
  name: DASHBOARD_TOOL_NAME,
  description: "在 Antigravity 面板中打开 LDVH 本地治理看板与设置页面，支持指定子页面路由与项目 ID。",
  inputSchema: {
    type: "object",
    properties: {
      page: {
        type: "string",
        description: "可选子页面路由，例如 settings、diagnostics、help、objects/intent、objects/norm。",
      },
      projectId: {
        type: "string",
        description: "可选预选管辖项目 ID。",
      },
      _ldvh_context: { ...CONTEXT_PROPERTY_SCHEMA },
    },
    additionalProperties: false,
  },
  _meta: {
    ui: {
      resourceUri: LDVH_APP_RESOURCE_URI,
    },
    "com.google.antigravity/ui": {
      entrypoints: [
        { type: "aux_pane", title: "LDVH" },
        { type: "global", title: "LDVH" },
      ],
    },
  },
});

function buildMcpInputSchema(descriptor) {
  const base = descriptor?.inputJsonSchema;
  const schema = base && typeof base === "object"
    ? JSON.parse(JSON.stringify(base))
    : { type: "object", properties: {}, additionalProperties: true };
  if (schema.type !== "object") schema.type = "object";
  if (!schema.properties || typeof schema.properties !== "object") schema.properties = {};
  schema.properties._ldvh_context = { ...CONTEXT_PROPERTY_SCHEMA };
  return schema;
}

function buildExecFromArguments(rawArgs) {
  const obj = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? rawArgs : {};
  const ctxObj = obj._ldvh_context && typeof obj._ldvh_context === "object" ? obj._ldvh_context : {};
  const cleanArgs = { ...obj };
  delete cleanArgs._ldvh_context;

  const conversationId = typeof ctxObj.conversationId === "string" && ctxObj.conversationId.length > 0
    ? ctxObj.conversationId
    : "mcp-default";
  const cwd = typeof ctxObj.cwd === "string" && ctxObj.cwd.length > 0
    ? ctxObj.cwd
    : (process.env.LDVH_DEFAULT_CWD || process.cwd());
  const modelName = typeof ctxObj.modelName === "string" && ctxObj.modelName.length > 0
    ? ctxObj.modelName
    : (process.env.LDVH_MODEL_NAME || "auto");
  const isSubagent = ctxObj.isSubagent === true;

  const exec = {
    agent: {
      id: conversationId,
      session: {
        id: conversationId,
        header: {
          id: conversationId,
          cwd,
          modelName,
          origin: isSubagent ? "subagent" : "root",
          humanApprovedViaHook: ctxObj.humanApprovedViaHook === true,
          transcriptPath: typeof ctxObj.transcriptPath === "string" ? ctxObj.transcriptPath : null,
        },
      },
    },
  };

  return { cleanArgs, exec };
}

function renderToolResult(descriptor, cleanArgs, value) {
  const rendered = descriptor?.output?.render?.(cleanArgs, value);
  if (Array.isArray(rendered) && rendered.length > 0) {
    return rendered;
  }
  const text = JSON.stringify(value?.envelope ?? value ?? null, null, 2);
  return [{ type: "text", text }];
}

function subagentRecordsFromState(childrenMap, hookState) {
  const records = new Map();
  for (const [id, entry] of childrenMap.entries()) {
    records.set(id, entry?.record ?? entry);
  }
  for (const [id, info] of hookState.subagents.entries()) {
    if (records.has(id)) continue;
    records.set(id, {
      agentId: id,
      conclusion: info.conclusion ?? null,
      snapshot: () => ({
        parentAgentId: info.parentId ?? null,
        scopeState: info.scopeState ?? null,
        startedAt: info.startedAt ?? null,
        conclusionLength: typeof info.conclusion === "string" ? info.conclusion.length : 0,
        propagationCount: 0,
        activityCount: 0,
      }),
      activitySnapshot: () => [],
    });
  }
  return [...records.values()];
}

/**
 * 创建并配置 LDVH MCP Server 实例，暴露治理工具集与 Antigravity MCP App 看板资源。
 */
export async function createLdvhMcpServer(options = {}) {
  const dataPath = typeof options.dataPath === "function"
    ? options.dataPath
    : createDataPathResolver(options.dataDir);
  const experienceArming = options.experienceArming ?? createExperienceArming({ dshHomePath: dataPath });
  const children = options.children ?? new Map();
  const hookState = options.hookState ?? createHookSharedState();

  const registry = collectLdvhTools({
    ...options,
    dataPath,
    experienceArming,
    children,
    listChildren: options.listChildren ?? (() => subagentRecordsFromState(children, hookState)),
  });

  const hookEngine = options.hookEngine ?? createHookEngine({
    dataPath: registry.dataPath,
    workspaceRoot: registry.workspaceRoot,
    experienceArming,
    state: hookState,
  });

  let daemon = null;
  if (options.enableDaemon === true) {
    const envPort = Number.parseInt(process.env.LDVH_DAEMON_PORT ?? "", 10);
    const preferredPort = options.daemonPort ?? (Number.isInteger(envPort) && envPort > 0 ? envPort : 3299);
    daemon = await startLocalDaemon({
      dataPath: registry.dataPath,
      hookEngine,
      host: options.daemonHost ?? process.env.LDVH_BIND_HOST ?? "0.0.0.0",
      port: preferredPort,
      fallbackRandomPort: options.daemonPort === undefined,
      repoRoot: options.repoRoot ?? REPO_ROOT,
      workspaceRoot: registry.workspaceRoot,
      enableWeb: options.enableWeb !== false,
    });
  }

  const server = new Server(
    { name: "ld-vibe-harness", version: "2.0.0" },
    { capabilities: { tools: {}, resources: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const tools = [...registry.tools.values()].map((descriptor) => ({
      name: descriptor.name,
      description: descriptor.description,
      inputSchema: buildMcpInputSchema(descriptor),
    }));
    tools.push(DASHBOARD_TOOL_DEFINITION);
    return { tools };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const toolName = request?.params?.name;

    if (toolName === DASHBOARD_TOOL_NAME) {
      const { cleanArgs } = buildExecFromArguments(request?.params?.arguments);
      const page = typeof cleanArgs.page === "string" ? cleanArgs.page : undefined;
      const projectId = typeof cleanArgs.projectId === "string" ? cleanArgs.projectId : undefined;
      const baseWebUrl = daemon?.webUrl ?? null;
      const targetUrl = buildDashboardUrl(baseWebUrl, { page, projectId });
      const targetLanUrls = (daemon?.lanUrls ?? [])
        .map((baseLanUrl) => buildDashboardUrl(baseLanUrl, { page, projectId }))
        .filter((u) => typeof u === "string" && u.length > 0);
      const lines = [];
      if (targetUrl) {
        lines.push(`LDVH 本地治理看板已就绪（本机）：${targetUrl}`);
        if (targetLanUrls.length > 0) {
          lines.push(`局域网访问地址：${targetLanUrls.join(" ， ")}`);
        }
      } else {
        lines.push("LDVH 本地 Web 服务当前未启用（enableDaemon=false 或 LDVH_DISABLE_DAEMON=1）。");
      }
      return {
        isError: false,
        structuredContent: {
          ok: Boolean(targetUrl),
          webUrl: targetUrl,
          lanUrls: targetLanUrls,
          listenHost: daemon?.listenHost ?? null,
          page: page ?? null,
          projectId: projectId ?? null,
        },
        content: [{ type: "text", text: lines.join("\n") }],
      };
    }

    const descriptor = registry.tools.get(toolName);
    if (!descriptor) {
      return {
        isError: true,
        content: [{ type: "text", text: `未知的 LDVH 工具: ${String(toolName ?? "")}` }],
      };
    }

    const { cleanArgs, exec } = buildExecFromArguments(request?.params?.arguments);
    const header = exec?.agent?.session?.header ?? {};
    const record = (status, codes, detail) => appendGateEvent(registry.dataPath, {
      tool: toolName,
      status,
      codes,
      detail,
      sessionId: header.id ?? "",
      cwd: header.cwd ?? "",
      source: "mcp",
    });
    let value;
    try {
      value = await descriptor.execute(cleanArgs, exec);
    } catch (error) {
      await record("execution_error", ["execution_error"], String(error?.message ?? error));
      throw error;
    }
    const envelope = value?.envelope ?? null;
    const gaps = Array.isArray(envelope?.gaps) ? envelope.gaps : [];
    await record(
      envelope?.outcome ?? "completed",
      gaps.slice(0, 3).map((g) => (typeof g === "string" ? g.split(":")[0] : "gap")),
      gaps.length > 0 ? String(typeof gaps[0] === "string" ? gaps[0] : JSON.stringify(gaps[0])) : "",
    );
    return {
      isError: false,
      content: renderToolResult(descriptor, cleanArgs, value),
    };
  });

  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [
      {
        uri: LDVH_APP_RESOURCE_URI,
        name: "LDVH 治理看板",
        description: "LDVH 本地治理看板与设置面板（Antigravity MCP App）",
        mimeType: LDVH_APP_MIME_TYPE,
      },
    ],
  }));

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const uri = request?.params?.uri;
    if (uri !== LDVH_APP_RESOURCE_URI) {
      throw new Error(`未知的资源 URI: ${String(uri ?? "")}`);
    }
    const baseWebUrl = daemon?.webUrl ?? null;
    const daemonOrigin = baseWebUrl ? new URL(baseWebUrl).origin : null;
    const html = buildLdvhMcpAppHtml({ webUrl: baseWebUrl, origin: daemonOrigin });
    return {
      contents: [
        {
          uri: LDVH_APP_RESOURCE_URI,
          mimeType: LDVH_APP_MIME_TYPE,
          text: html,
          _meta: {
            ui: {
              prefersBorder: false,
              csp: {
                frameDomains: daemonOrigin ? [daemonOrigin] : [],
                connectDomains: daemonOrigin ? [daemonOrigin] : [],
              },
            },
          },
        },
      ],
    };
  });

  return { server, registry, hookEngine, daemon };
}

async function main() {
  const enableDaemon = process.env.LDVH_DISABLE_DAEMON !== "1";
  const { server, registry, daemon } = await createLdvhMcpServer({ enableDaemon });
  const transport = new StdioServerTransport();
  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    try { await server.close(); } catch { /* ignore */ }
    try { await daemon?.close(); } catch { /* ignore */ }
    try { registry.dispose(); } catch { /* ignore */ }
  };
  await server.connect(transport);
  process.stdin.once("end", () => { void shutdown(); });
  process.once("SIGINT", () => { void shutdown(); });
  process.once("SIGTERM", () => { void shutdown(); });
}

const isDirectEntry = process.argv[1]
  && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isDirectEntry) {
  main().catch((error) => {
    process.stderr.write(`[ld-vibe-harness] MCP server failed to start: ${String(error?.stack ?? error)}\n`);
    process.exitCode = 1;
  });
}
