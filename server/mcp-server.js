import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { dirname, join, resolve } from "node:path";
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
import { consumeHumanGateGrant, createHookEngine, createHookSharedState } from "../hooks/hook-engine.js";
import { computePluginCodeFingerprint, startLocalDaemon } from "./local-daemon.js";
import { appendGateEvent, toolEventReferences } from "../lib/gate-events.js";
import { codexSessionForMcp } from "../lib/codex-session.js";
import { CODEX_EXPERIENCE_AGENT } from "../lib/codex-agent-roles.js";
import { createCodexHostSeams } from "../lib/codex-host-seams.js";
import {
  buildDashboardUrl,
  buildLdvhMcpAppHtml,
  buildReviewAskMcpAppHtml,
  LDVH_APP_MIME_TYPE,
  LDVH_APP_RESOURCE_URI,
  LDVH_REVIEW_ASK_RESOURCE_URI,
} from "./mcp-app-html.js";
import {
  decidePendingAsk,
  enrichPendingAskSnapshot,
  getPendingAsk,
  markPendingAskCardShown,
  pausePendingAsk,
  startPendingAskCountdown,
  timeoutPendingAsk,
} from "../lib/pending-asks.js";

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PACKAGE_VERSION = (() => {
  try {
    return JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")).version || "0.1.0";
  } catch {
    return "0.1.0";
  }
})();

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

const APP_API_PROXY_TOOL_NAME = "ldvh_app_api_proxy";
const APP_API_PROXY_ALLOWED_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
const APP_API_PROXY_MAX_BYTES = 4 * 1024 * 1024;
const RETRYABLE_CONNECT_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EHOSTUNREACH", "EADDRNOTAVAIL"]);

function extractErrorCodes(error, visited = new Set()) {
  const codes = [];
  if (!error || typeof error !== "object" || visited.has(error)) return codes;
  visited.add(error);
  if (typeof error.code === "string" && error.code.length > 0) codes.push(error.code);
  if (error.cause) codes.push(...extractErrorCodes(error.cause, visited));
  if (Array.isArray(error.errors)) {
    for (const sub of error.errors) codes.push(...extractErrorCodes(sub, visited));
  }
  return codes;
}

function isConnectionNotEstablishedError(error) {
  return extractErrorCodes(error).some((code) => RETRYABLE_CONNECT_CODES.has(code));
}

function formatProxyErrorDetail(error, targetUrlText) {
  const parts = [];
  const msg = String(error?.message ?? error);
  if (msg) parts.push(msg);
  const codes = [...new Set(extractErrorCodes(error))];
  if (codes.length > 0) parts.push(`code=${codes.join(",")}`);
  const cause = error?.cause;
  if (cause) {
    if (Array.isArray(cause.errors) && cause.errors.length > 0) {
      const subMsgs = cause.errors.map((e) => [e?.code, e?.message].filter(Boolean).join(": ")).filter(Boolean);
      if (subMsgs.length > 0) parts.push(`cause=[${subMsgs.join("; ")}]`);
    } else if (typeof cause.message === "string" && cause.message.length > 0 && cause.message !== msg) {
      parts.push(`cause=${cause.message}`);
    }
  }
  if (targetUrlText) parts.push(`target=${targetUrlText}`);
  return parts.join(" | ");
}

const APP_API_PROXY_TOOL_DEFINITION = Object.freeze({
  name: APP_API_PROXY_TOOL_NAME,
  description: "供 LDVH MCP App 前端内部调用的本地看板 API 代理工具（模型不可见）。",
  inputSchema: {
    type: "object",
    properties: {
      method: {
        type: "string",
        enum: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"],
        description: "HTTP 请求方法。",
      },
      path: {
        type: "string",
        description: "必须以 /ldvh/api 开头的相对路径及查询串。",
      },
      headers: {
        type: "object",
        additionalProperties: { type: "string" },
        description: "可选请求头。",
      },
      body: {
        type: "string",
        description: "可选请求体文本。",
      },
    },
    required: ["path"],
    additionalProperties: false,
  },
  _meta: {
    ui: {
      visibility: ["app"],
    },
  },
});

const REVIEW_ASK_CARD_TOOL_NAME = "ldvh_review_ask_card";
const REVIEW_ASK_STATE_TOOL_NAME = "ldvh_review_ask_state";
const REVIEW_ASK_ACTION_TOOL_NAME = "ldvh_review_ask_action";

const REVIEW_ASK_CARD_TOOL_DEFINITION = Object.freeze({
  name: REVIEW_ASK_CARD_TOOL_NAME,
  description: "在 Antigravity 对话流中展开展示 LDVH 收口前把关倒计时交互卡片（含「取消倒计时，等待我决策」按钮与三档决策按钮）。须在 ldvh_review_ask 返回 async_card=true 且已通过 run_command 启动后台等待命令之后、作为本回合最后一个工具调用。",
  inputSchema: {
    type: "object",
    properties: {
      request_id: {
        type: "string",
        description: "由 ldvh_review_ask 返回的 request_id。",
      },
      _ldvh_context: { ...CONTEXT_PROPERTY_SCHEMA },
    },
    required: ["request_id"],
    additionalProperties: false,
  },
  _meta: {
    ui: {
      resourceUri: LDVH_REVIEW_ASK_RESOURCE_URI,
    },
  },
});

const REVIEW_ASK_STATE_TOOL_DEFINITION = Object.freeze({
  name: REVIEW_ASK_STATE_TOOL_NAME,
  description: "供 LDVH 把关倒计时交互卡片内部轮询状态的 app-only 工具（模型不可见）。",
  inputSchema: {
    type: "object",
    properties: {
      requestId: {
        type: "string",
        description: "待查询的请示卡片 requestId。",
      },
    },
    required: ["requestId"],
    additionalProperties: false,
  },
  _meta: {
    ui: {
      visibility: ["app"],
    },
  },
});

const REVIEW_ASK_ACTION_TOOL_DEFINITION = Object.freeze({
  name: REVIEW_ASK_ACTION_TOOL_NAME,
  description: "供 LDVH 把关倒计时交互卡片内部提交暂停倒计时/选项决策/超时的 app-only 工具（模型不可见）。",
  inputSchema: {
    type: "object",
    properties: {
      requestId: {
        type: "string",
        description: "待操作的请示卡片 requestId。",
      },
      action: {
        type: "string",
        enum: ["start_countdown", "pause", "decide", "timeout"],
        description: "操作类型：start_countdown（卡片首帧渲染就绪后正式起算倒计时）/ pause（取消倒计时等待决策）/ decide（提交决策）/ timeout（到期触发超时）。",
      },
      decision: {
        type: "string",
        enum: ["review", "self-review", "skip"],
        description: "当 action=decide 时必填的三档决策值。",
      },
    },
    required: ["requestId", "action"],
    additionalProperties: false,
  },
  _meta: {
    ui: {
      visibility: ["app"],
    },
  },
});

const HUMAN_GATE_TOOLS = new Set([
  "ldvh_register_governed_project",
  "ldvh_unregister_governed_project",
  "ldvh_intent_write",
  "ldvh_norm_write",
]);

function buildMcpInputSchema(descriptor, codex) {
  const base = descriptor?.inputJsonSchema;
  const schema = base && typeof base === "object"
    ? JSON.parse(JSON.stringify(base))
    : { type: "object", properties: {}, additionalProperties: true };
  if (schema.type !== "object") schema.type = "object";
  if (!schema.properties || typeof schema.properties !== "object") schema.properties = {};
  if (!codex) schema.properties._ldvh_context = { ...CONTEXT_PROPERTY_SCHEMA };
  const existingGate = HUMAN_GATE_TOOLS.has(descriptor?.name);
  const codexGoalGate = codex && descriptor?.name === "ldvh_goal_write";
  if ((existingGate || codexGoalGate) && !schema.properties.human_confirmed) {
    schema.properties.human_confirmed = {
      type: "boolean",
      description: "在 Codex 等显式确认宿主中，向 Human 呈报并取得明确同意后传 true；Antigravity 下仅认 Hook 验签的 ask_question Human Gate。",
    };
  }
  return schema;
}

async function buildExecFromArguments(rawArgs, { codex, metadata, includeTurnText } = {}) {
  const obj = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? rawArgs : {};
  const ctxObj = !codex && obj._ldvh_context && typeof obj._ldvh_context === "object" ? obj._ldvh_context : {};
  const explicitHumanConfirmed = obj.human_confirmed === true;
  const hasHookChannel = Boolean(
    (typeof ctxObj.cwd === "string" && ctxObj.cwd.length > 0)
    || (typeof ctxObj.conversationId === "string" && ctxObj.conversationId.length > 0),
  );
  const cleanArgs = { ...obj };
  delete cleanArgs._ldvh_context;
  delete cleanArgs.human_confirmed;

  const codexSession = codex ? await codexSessionForMcp(metadata, { includeTurnText }) : null;
  const nativeSession = codexSession?.value;
  const conversationId = nativeSession?.id ?? (typeof ctxObj.conversationId === "string" && ctxObj.conversationId.length > 0
    ? ctxObj.conversationId
    : "mcp-default");
  const cwd = nativeSession?.cwd ?? (typeof ctxObj.cwd === "string" && ctxObj.cwd.length > 0
    ? ctxObj.cwd
    : (process.env.LDVH_DEFAULT_CWD || process.cwd()));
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
          modelName: codex ? nativeSession?.route.model : modelName,
          origin: nativeSession?.origin ?? (isSubagent ? "subagent" : "root"),
          hasHookChannel,
          humanApprovedViaHook: ctxObj.humanApprovedViaHook === true,
          humanGateFingerprint: typeof ctxObj.humanGateFingerprint === "string" && ctxObj.humanGateFingerprint.length > 0
            ? ctxObj.humanGateFingerprint
            : null,
          explicitHumanConfirmed,
          transcriptPath: nativeSession?.transcriptPath ?? (typeof ctxObj.transcriptPath === "string" ? ctxObj.transcriptPath : null),
          ...(codex ? { host: "codex", codexSession } : {}),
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
  const codex = (options.host ?? process.env.LDVH_HOST) === "codex";
  const dataPath = typeof options.dataPath === "function"
    ? options.dataPath
    : createDataPathResolver(options.dataDir);
  const experienceArming = options.experienceArming ?? createExperienceArming({ dshHomePath: dataPath });
  const children = options.children ?? new Map();
  const hookState = options.hookState ?? createHookSharedState();

  const registry = collectLdvhTools({
    ...options,
    hostSeams: options.hostSeams ?? (codex ? createCodexHostSeams(dataPath) : undefined),
    readCurrentTurnText: options.readCurrentTurnText ?? (codex
      ? (agent) => agent?.session?.header?.codexSession?.value?.turnText
      : undefined),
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

  const resolvedRepoRoot = options.repoRoot ?? REPO_ROOT;
  const bootCodeFingerprint = computePluginCodeFingerprint(resolvedRepoRoot);
  const envPort = Number.parseInt(process.env.LDVH_DAEMON_PORT ?? "", 10);
  const preferredPort = options.daemonPort ?? (Number.isInteger(envPort) && envPort > 0 ? envPort : 3299);
  let daemon = null;
  let daemonStartPromise = null;
  let shuttingDown = false;

  async function ensureDaemon({ replaceIfSame = null } = {}) {
    if (options.enableDaemon !== true || shuttingDown) return null;
    if (daemon && daemon.isClosed?.() !== true && (replaceIfSame === null || daemon !== replaceIfSame)) {
      return daemon;
    }
    if (daemonStartPromise) {
      return daemonStartPromise;
    }
    const previous = daemon;
    daemonStartPromise = (async () => {
      try {
        await previous?.close?.();
      } catch {
        // ignore
      }
      if (shuttingDown) return null;
      const started = await startLocalDaemon({
        dataPath: registry.dataPath,
        hookEngine,
        host: options.daemonHost ?? process.env.LDVH_BIND_HOST ?? "0.0.0.0",
        port: preferredPort,
        fallbackRandomPort: options.daemonPort === undefined,
        repoRoot: resolvedRepoRoot,
        workspaceRoot: registry.workspaceRoot,
        enableWeb: options.enableWeb !== false,
        codeFingerprint: bootCodeFingerprint,
      });
      if (shuttingDown) {
        try {
          await started.close();
        } catch {
          // ignore
        }
        return null;
      }
      daemon = started;
      return daemon;
    })();
    try {
      return await daemonStartPromise;
    } finally {
      daemonStartPromise = null;
    }
  }

  async function closeDaemon() {
    shuttingDown = true;
    if (daemonStartPromise) {
      try {
        await daemonStartPromise;
      } catch {
        // ignore
      }
    }
    const target = daemon;
    daemon = null;
    if (target) {
      await target.close();
    }
  }

  if (options.enableDaemon === true) {
    await ensureDaemon();
  }

  const server = new Server(
    { name: "ld-vibe-harness", version: PACKAGE_VERSION },
    { capabilities: { tools: {}, resources: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const tools = [...registry.tools.values()].map((descriptor) => ({
      name: descriptor.name,
      description: descriptor.description,
      inputSchema: buildMcpInputSchema(descriptor, codex),
    }));
    tools.push(codex ? {
      ...DASHBOARD_TOOL_DEFINITION,
      description: "获取 LDVH 本地治理看板的浏览器链接，可指定看板子页面或预选管辖项目。",
    } : DASHBOARD_TOOL_DEFINITION);
    if (!codex) {
      tools.push(
        REVIEW_ASK_CARD_TOOL_DEFINITION,
        REVIEW_ASK_STATE_TOOL_DEFINITION,
        REVIEW_ASK_ACTION_TOOL_DEFINITION,
      );
    }
    tools.push(APP_API_PROXY_TOOL_DEFINITION);
    return { tools };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const toolName = request?.params?.name;

    if (toolName === DASHBOARD_TOOL_NAME) {
      let activeDaemon = daemon;
      try {
        activeDaemon = await ensureDaemon();
      } catch (error) {
        return {
          isError: true,
          content: [{ type: "text", text: `启动或恢复 LDVH 本地治理看板失败: ${String(error?.message ?? error)}` }],
        };
      }
      const { cleanArgs } = await buildExecFromArguments(request?.params?.arguments, { codex, metadata: request?.params?._meta });
      const page = typeof cleanArgs.page === "string" ? cleanArgs.page : undefined;
      const projectId = typeof cleanArgs.projectId === "string" ? cleanArgs.projectId : undefined;
      const baseWebUrl = activeDaemon?.webUrl ?? null;
      const targetUrl = buildDashboardUrl(baseWebUrl, { page, projectId });
      const targetLanUrls = (activeDaemon?.lanUrls ?? [])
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
          listenHost: activeDaemon?.listenHost ?? null,
          page: page ?? null,
          projectId: projectId ?? null,
        },
        content: [{ type: "text", text: lines.join("\n") }],
      };
    }

    if (toolName === REVIEW_ASK_CARD_TOOL_NAME) {
      const { cleanArgs } = await buildExecFromArguments(request?.params?.arguments, { codex, metadata: request?.params?._meta });
      const requestId = typeof cleanArgs.request_id === "string" ? cleanArgs.request_id.trim() : "";
      if (!requestId) {
        return {
          isError: true,
          content: [{ type: "text", text: "缺少必填参数 request_id。" }],
        };
      }
      const record = await markPendingAskCardShown(registry.dataPath, requestId).catch(() => null);
      if (!record) {
        return {
          isError: false,
          structuredContent: {
            ok: false,
            requestId,
            error: "未找到对应的把关请示记录（可能已过期或编号无效）。",
          },
          content: [{ type: "text", text: `未找到把关请示记录（request_id=${requestId}）。` }],
        };
      }
      const snapshot = enrichPendingAskSnapshot(record);
      return {
        isError: false,
        structuredContent: {
          ok: true,
          requestId: snapshot.requestId,
          record: snapshot,
        },
        content: [{
          type: "text",
          text: `已在对话流展开 LDVH 收口前把关倒计时交互卡片（request_id=${snapshot.requestId}，status=${snapshot.status}，timeout=${snapshot.timeoutSeconds}s；卡片渲染到屏幕后开始完整 ${snapshot.timeoutSeconds}s 倒计时）。请立即结束本回合，等待用户在卡片上点击按钮或倒计时到期唤醒。`,
        }],
      };
    }

    if (toolName === REVIEW_ASK_STATE_TOOL_NAME) {
      const args = request?.params?.arguments && typeof request.params.arguments === "object"
        ? request.params.arguments
        : {};
      const requestId = typeof args.requestId === "string" ? args.requestId.trim() : "";
      if (!requestId) {
        return {
          isError: false,
          structuredContent: { ok: false, error: "缺少 requestId 参数" },
          content: [{ type: "text", text: JSON.stringify({ ok: false, error: "缺少 requestId 参数" }) }],
        };
      }
      let record = await getPendingAsk(registry.dataPath, requestId).catch(() => null);
      if (!record) {
        return {
          isError: false,
          structuredContent: { ok: false, error: "未找到对应的把关请示记录" },
          content: [{ type: "text", text: JSON.stringify({ ok: false, error: "未找到对应的把关请示记录" }) }],
        };
      }
      const now = Date.now();
      if (record.status === "awaiting_render" && typeof record.renderGraceDeadline === "number" && now >= record.renderGraceDeadline) {
        record = (await startPendingAskCountdown(registry.dataPath, requestId).catch(() => null)) ?? record;
      }
      if (record.status === "counting" && typeof record.expiresAt === "number" && now >= record.expiresAt) {
        record = (await timeoutPendingAsk(registry.dataPath, requestId).catch(() => null)) ?? record;
      }
      const snapshot = enrichPendingAskSnapshot(record);
      return {
        isError: false,
        structuredContent: { ok: true, record: snapshot },
        content: [{ type: "text", text: JSON.stringify({ ok: true, record: snapshot }) }],
      };
    }

    if (toolName === REVIEW_ASK_ACTION_TOOL_NAME) {
      const args = request?.params?.arguments && typeof request.params.arguments === "object"
        ? request.params.arguments
        : {};
      const requestId = typeof args.requestId === "string" ? args.requestId.trim() : "";
      const action = typeof args.action === "string" ? args.action.trim() : "";
      const decision = typeof args.decision === "string" ? args.decision.trim() : "";
      if (!requestId) {
        return {
          isError: false,
          structuredContent: { ok: false, error: "缺少 requestId 参数" },
          content: [{ type: "text", text: JSON.stringify({ ok: false, error: "缺少 requestId 参数" }) }],
        };
      }
      let updated = null;
      try {
        if (action === "start_countdown") {
          updated = await startPendingAskCountdown(registry.dataPath, requestId);
        } else if (action === "pause") {
          updated = await pausePendingAsk(registry.dataPath, requestId);
        } else if (action === "decide") {
          if (!decision) {
            return {
              isError: false,
              structuredContent: { ok: false, error: "action=decide 时必须提供 decision" },
              content: [{ type: "text", text: JSON.stringify({ ok: false, error: "action=decide 时必须提供 decision" }) }],
            };
          }
          updated = await decidePendingAsk(registry.dataPath, requestId, decision);
        } else if (action === "timeout") {
          updated = await timeoutPendingAsk(registry.dataPath, requestId);
        } else {
          return {
            isError: false,
            structuredContent: { ok: false, error: `不支持的 action: ${action}` },
            content: [{ type: "text", text: JSON.stringify({ ok: false, error: `不支持的 action: ${action}` }) }],
          };
        }
      } catch (error) {
        const msg = String(error?.message ?? error);
        return {
          isError: false,
          structuredContent: { ok: false, error: msg },
          content: [{ type: "text", text: JSON.stringify({ ok: false, error: msg }) }],
        };
      }
      if (!updated) {
        return {
          isError: false,
          structuredContent: { ok: false, error: "未找到对应的把关请示记录" },
          content: [{ type: "text", text: JSON.stringify({ ok: false, error: "未找到对应的把关请示记录" }) }],
        };
      }
      const snapshot = enrichPendingAskSnapshot(updated);
      return {
        isError: false,
        structuredContent: { ok: true, record: snapshot },
        content: [{ type: "text", text: JSON.stringify({ ok: true, record: snapshot }) }],
      };
    }

    if (toolName === APP_API_PROXY_TOOL_NAME) {
      let activeDaemon = daemon;
      try {
        activeDaemon = await ensureDaemon();
      } catch (error) {
        return {
          isError: true,
          content: [{ type: "text", text: `代理请求本地看板失败（自愈启动失败）: ${formatProxyErrorDetail(error)}` }],
        };
      }
      if (!activeDaemon?.webUrl) {
        return {
          isError: true,
          content: [{ type: "text", text: "LDVH 本地 Web 服务未启用，无法代理 API 请求。" }],
        };
      }
      const args = request?.params?.arguments && typeof request.params.arguments === "object"
        ? request.params.arguments
        : {};
      const rawMethod = typeof args.method === "string" ? args.method.trim().toUpperCase() : "GET";
      if (!APP_API_PROXY_ALLOWED_METHODS.has(rawMethod)) {
        return {
          isError: true,
          content: [{ type: "text", text: `不支持的 HTTP 方法: ${rawMethod}` }],
        };
      }
      const rawPath = typeof args.path === "string" ? args.path.trim() : "";
      if (
        !rawPath.startsWith("/ldvh/api")
        || rawPath.includes("\0")
        || rawPath.includes("://")
        || rawPath.includes("\\")
        || rawPath.includes("..")
      ) {
        return {
          isError: true,
          content: [{ type: "text", text: `非法代理路径（必须为安全的 /ldvh/api 相对路径）: ${rawPath}` }],
        };
      }
      const hasBody = rawMethod !== "GET" && rawMethod !== "HEAD" && typeof args.body === "string";
      const extraHeaders = {};
      if (args.headers && typeof args.headers === "object") {
        for (const [k, v] of Object.entries(args.headers)) {
          const lower = String(k).toLowerCase();
          if ((lower === "content-type" || lower === "accept") && typeof v === "string") {
            extraHeaders[lower] = v;
          }
        }
      }

      let lastTargetUrl = null;
      const executeProxyRequest = async (targetDaemon) => {
        const daemonOrigin = new URL(targetDaemon.webUrl).origin;
        let targetUrl;
        try {
          targetUrl = new URL(rawPath, daemonOrigin);
        } catch {
          return { invalidPath: true, targetUrlText: null };
        }
        if (
          targetUrl.origin !== daemonOrigin
          || (targetUrl.pathname !== "/ldvh/api" && !targetUrl.pathname.startsWith("/ldvh/api/"))
        ) {
          return { outOfScope: true, targetUrlText: targetUrl.toString() };
        }
        lastTargetUrl = targetUrl.toString();
        const forwardHeaders = {
          origin: daemonOrigin,
          referer: `${daemonOrigin}/ldvh/`,
          ...extraHeaders,
        };
        const upstream = await fetch(lastTargetUrl, {
          method: rawMethod,
          headers: forwardHeaders,
          body: hasBody ? args.body : undefined,
        });
        const buf = Buffer.from(await upstream.arrayBuffer());
        return { upstream, buf };
      };

      const renderUpstreamResult = ({ invalidPath, outOfScope, targetUrlText, upstream, buf }) => {
        if (invalidPath) {
          return {
            isError: true,
            content: [{ type: "text", text: `无法解析代理路径: ${rawPath}` }],
          };
        }
        if (outOfScope) {
          return {
            isError: true,
            content: [{ type: "text", text: `代理目标越界被拒绝: ${targetUrlText}` }],
          };
        }
        if (buf.byteLength > APP_API_PROXY_MAX_BYTES) {
          return {
            isError: true,
            content: [{ type: "text", text: `代理响应体积超出限制 (${buf.byteLength} bytes)` }],
          };
        }
        const contentType = upstream.headers.get("content-type") ?? "application/json; charset=utf-8";
        const isText = /^(text\/|application\/json|application\/javascript|application\/xml|image\/svg\+xml)/i.test(contentType)
          || /charset=/i.test(contentType);
        const bodyText = isText ? buf.toString("utf8") : buf.toString("base64");
        return {
          isError: false,
          structuredContent: {
            status: upstream.status,
            statusText: upstream.statusText,
            contentType,
            body: bodyText,
            isBase64: !isText,
          },
          content: [{ type: "text", text: JSON.stringify({ status: upstream.status, contentType }) }],
        };
      };

      try {
        const outcome = await executeProxyRequest(activeDaemon);
        return renderUpstreamResult(outcome);
      } catch (error) {
        const shouldRetry = !shuttingDown
          && (activeDaemon.isClosed?.() === true || isConnectionNotEstablishedError(error));
        if (shouldRetry) {
          try {
            const rebuilt = await ensureDaemon({ replaceIfSame: activeDaemon });
            if (rebuilt?.webUrl) {
              const retried = await executeProxyRequest(rebuilt);
              return renderUpstreamResult(retried);
            }
          } catch (retryError) {
            return {
              isError: true,
              content: [{ type: "text", text: `代理请求本地看板失败: ${formatProxyErrorDetail(retryError, lastTargetUrl)}` }],
            };
          }
        }
        return {
          isError: true,
          content: [{ type: "text", text: `代理请求本地看板失败: ${formatProxyErrorDetail(error, lastTargetUrl)}` }],
        };
      }
    }

    const descriptor = registry.tools.get(toolName);
    if (!descriptor) {
      return {
        isError: true,
        content: [{ type: "text", text: `未知的 LDVH 工具: ${String(toolName ?? "")}` }],
      };
    }

    const { cleanArgs, exec } = await buildExecFromArguments(request?.params?.arguments, {
      codex, metadata: request?.params?._meta, includeTurnText: toolName === "ldvh_review_ask",
    });
    exec.signal = extra.signal;
    const header = exec?.agent?.session?.header ?? {};
    if (codex && server.getClientCapabilities()?.elicitation) {
      exec.agent.elicitLdvhChoice = (message, choices, signal) => server.elicitInput({
        mode: "form",
        message,
        requestedSchema: {
          type: "object",
          properties: { choice: { type: "string", title: "选择", enum: choices } },
          required: ["choice"],
        },
      }, { signal: signal ?? extra.signal, relatedRequestId: extra.requestId, timeout: 600000 });
    }
    const startedAt = Date.now();
    const record = (status, codes, detail, value) => appendGateEvent(registry.dataPath, {
      tool: toolName,
      status,
      codes,
      detail,
      sessionId: header.id ?? "",
      cwd: header.cwd ?? "",
      source: "mcp",
      durationMs: Date.now() - startedAt,
      ...toolEventReferences(header, value),
    });
    let value;
    try {
      const writes = HUMAN_GATE_TOOLS.has(toolName) || toolName.endsWith("_write") || toolName === "ldvh_pitfall_arm_delegate";
      const recorderCreate = header.codexSession?.value?.agentRole === CODEX_EXPERIENCE_AGENT
        && toolName === "ldvh_pitfall_write" && cleanArgs.action === "create";
      let blocked;
      if (codex && header.origin === "subagent" && writes && !recorderCreate) {
        blocked = "Codex 子代理只能在获得授权后通过 LDVH 经验记录代理创建 Pitfall。";
      } else if (codex && toolName === "ldvh_goal_write" && !header.explicitHumanConfirmed) {
        blocked = "修改 Goal 之前需要 Human 明确确认。呈报内容并取得确认后，传入 human_confirmed=true。";
      }
      value = blocked
        ? { envelope: { outcome: "rejected", gaps: [blocked] } }
        : await descriptor.execute(cleanArgs, exec);
    } catch (error) {
      await record("execution_error", ["execution_error"], String(error?.message ?? error));
      throw error;
    }
    const envelope = value?.envelope ?? null;
    const outcome = envelope?.outcome ?? "completed";
    let renderedValue = value;
    if (header.humanApprovedViaHook === true && header.humanGateFingerprint) {
      if (outcome === "completed" || outcome === "partial") {
        await consumeHumanGateGrant(registry.dataPath, header.id, header.humanGateFingerprint).catch(() => {});
      } else if (outcome === "rejected" || outcome === "invalid_request") {
        const prevFollowUp = Array.isArray(envelope?.follow_up) ? envelope.follow_up : [];
        renderedValue = {
          ...value,
          envelope: {
            ...envelope,
            follow_up: [
              ...prevFollowUp,
              "Human Gate 授权已保留（本次尚未落盘），修正上述校验问题后请直接重试写入，无需再次向 Human 请示。",
            ],
          },
        };
      }
    }
    const gaps = Array.isArray(envelope?.gaps) ? envelope.gaps : [];
    await record(
      outcome,
      gaps.slice(0, 3).map((g) => (typeof g === "string" ? g.split(":")[0] : "gap")),
      gaps.length > 0 ? String(typeof gaps[0] === "string" ? gaps[0] : JSON.stringify(gaps[0])) : "",
      value,
    );
    return {
      isError: false,
      content: renderToolResult(descriptor, cleanArgs, renderedValue),
    };
  });

  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [
      {
        uri: LDVH_APP_RESOURCE_URI,
        name: "LDVH 治理看板",
        description: "LDVH 本地治理看板与设置面板（Antigravity MCP App）",
        mimeType: LDVH_APP_MIME_TYPE,
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
      {
        uri: LDVH_REVIEW_ASK_RESOURCE_URI,
        name: "LDVH 收口前把关倒计时卡片",
        description: "LDVH 收口前把关交互卡片（含取消倒计时与三档决策按钮，Antigravity 内嵌 MCP App）",
        mimeType: LDVH_APP_MIME_TYPE,
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  }));

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const uri = request?.params?.uri;
    if (uri === LDVH_REVIEW_ASK_RESOURCE_URI) {
      return {
        contents: [
          {
            uri: LDVH_REVIEW_ASK_RESOURCE_URI,
            mimeType: LDVH_APP_MIME_TYPE,
            text: buildReviewAskMcpAppHtml(),
            _meta: {
              ui: {
                prefersBorder: false,
              },
            },
          },
        ],
      };
    }
    if (uri !== LDVH_APP_RESOURCE_URI) {
      throw new Error(`未知的资源 URI: ${String(uri ?? "")}`);
    }
    const activeDaemon = await ensureDaemon().catch(() => daemon);
    const baseWebUrl = activeDaemon?.webUrl ?? null;
    const daemonOrigin = baseWebUrl ? new URL(baseWebUrl).origin : null;
    const distDir = join(options.repoRoot ?? REPO_ROOT, "web", "dist");
    const html = buildLdvhMcpAppHtml({ webUrl: baseWebUrl, origin: daemonOrigin, distDir });
    return {
      contents: [
        {
          uri: LDVH_APP_RESOURCE_URI,
          mimeType: LDVH_APP_MIME_TYPE,
          text: html,
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    };
  });

  return {
    server,
    registry,
    hookEngine,
    get daemon() {
      return daemon;
    },
    closeDaemon,
  };
}

async function main() {
  const enableDaemon = process.env.LDVH_DISABLE_DAEMON !== "1";
  const instance = await createLdvhMcpServer({ enableDaemon });
  const transport = new StdioServerTransport();
  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    try { await instance.server.close(); } catch { /* ignore */ }
    try { await instance.closeDaemon(); } catch { /* ignore */ }
    try { instance.registry.dispose(); } catch { /* ignore */ }
  };
  await instance.server.connect(transport);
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
