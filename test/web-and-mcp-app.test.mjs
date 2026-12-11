import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createDataPathResolver } from "../lib/data-paths.js";
import { createHookEngine } from "../hooks/hook-engine.js";
import { startLocalDaemon } from "../server/local-daemon.js";

const execFileAsync = promisify(execFile);
const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

async function initTempGitRepo(rootDir) {
  await execFileAsync("git", ["init", "-b", "main"], { cwd: rootDir });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: rootDir });
  await execFileAsync("git", ["config", "user.name", "Test User"], { cwd: rootDir });
  await writeFile(join(rootDir, "README.md"), "# temp\n", "utf8");
  await execFileAsync("git", ["add", "README.md"], { cwd: rootDir });
  await execFileAsync("git", ["commit", "-m", "chore: init"], { cwd: rootDir });
}

test("阶段3：本地 Web 服务、设置读写、跨站校验、管辖项目生命周期与 SPA 托管", async () => {
  const sandbox = await realpath(await mkdtemp(join(tmpdir(), "ldvh-web-daemon-")));
  const dataDir = join(sandbox, "plugin-data");
  const projectDir = join(sandbox, "demo-repo");
  await mkdir(dataDir, { recursive: true });
  await mkdir(projectDir, { recursive: true });
  await initTempGitRepo(projectDir);

  const dataPath = createDataPathResolver(dataDir);
  const hookEngine = createHookEngine({ dataPath, workspaceRoot: REPO_ROOT });
  const daemon = await startLocalDaemon({
    dataPath,
    hookEngine,
    repoRoot: REPO_ROOT,
    workspaceRoot: REPO_ROOT,
    enableWeb: true,
  });

  try {
    assert.equal(daemon.listenHost, "0.0.0.0");
    assert.ok(Array.isArray(daemon.lanUrls));
    assert.ok(daemon.webUrl && daemon.webUrl.endsWith("/ldvh/"), `非法 webUrl: ${daemon.webUrl}`);
    const origin = new URL(daemon.webUrl).origin;

    // 1. /ldvh/api/health
    const healthRes = await fetch(`${origin}/ldvh/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);

    // 2. SPA 首页（已构建产物非占位页）
    const spaRes = await fetch(`${origin}/ldvh/`);
    assert.equal(spaRes.status, 200);
    const noSlashRes = await fetch(`${origin}/ldvh`, { redirect: "manual" });
    assert.equal(noSlashRes.status, 302);
    assert.equal(noSlashRes.headers.get("location"), "/ldvh/");
    const spaHtml = await spaRes.text();
    assert.match(spaHtml, /<div id="root"><\/div>/);

    // 3. 设置读取与保存
    const settingsGet = await fetch(`${origin}/ldvh/api/plugin-settings`);
    assert.equal(settingsGet.status, 200);
    const settingsGetJson = await settingsGet.json();
    assert.equal(settingsGetJson.ok, true);
    assert.equal(settingsGetJson.settings.injectionBudgetTier, 10);
    assert.equal(settingsGetJson.settings.reviewAskTimeoutEnabled, false);
    assert.equal(settingsGetJson.settings.reviewAskTimeoutSeconds, 30);
    assert.equal(settingsGetJson.runtime.webUrl, daemon.webUrl);
    assert.equal(settingsGetJson.runtime.platform, process.platform);

    // 3b. 系统原生目录选择器跨站拦截
    const evilPick = await fetch(`${origin}/ldvh/api/fs/pick-directory`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://evil.example",
      },
      body: JSON.stringify({ initialPath: projectDir }),
    });
    assert.equal(evilPick.status, 403);

    const settingsPost = await fetch(`${origin}/ldvh/api/plugin-settings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        injectionBudgetTier: 30,
        postWorkReviewAskEnabled: true,
        reviewAskTimeoutEnabled: true,
        reviewAskTimeoutSeconds: 60,
      }),
    });
    assert.equal(settingsPost.status, 200);
    const settingsPostJson = await settingsPost.json();
    assert.equal(settingsPostJson.ok, true);
    assert.equal(settingsPostJson.settings.injectionBudgetTier, 30);
    assert.equal(settingsPostJson.settings.postWorkReviewAskEnabled, true);
    assert.equal(settingsPostJson.settings.reviewAskTimeoutEnabled, true);
    assert.equal(settingsPostJson.settings.reviewAskTimeoutSeconds, 60);

    const badTimeoutPost = await fetch(`${origin}/ldvh/api/plugin-settings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reviewAskTimeoutSeconds: 45 }),
    });
    assert.equal(badTimeoutPost.status, 400);

    const settingsVerify = await fetch(`${origin}/ldvh/api/plugin-settings`).then((r) => r.json());
    assert.equal(settingsVerify.settings.injectionBudgetTier, 30);
    assert.equal(settingsVerify.settings.postWorkReviewAskEnabled, true);
    assert.equal(settingsVerify.settings.reviewAskTimeoutEnabled, true);
    assert.equal(settingsVerify.settings.reviewAskTimeoutSeconds, 60);

    // 4. 局域网 Origin 放行 & 公网跨站非法 Origin 拦截
    const lanPost = await fetch(`${origin}/ldvh/api/plugin-settings`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://192.168.1.20:3299",
      },
      body: JSON.stringify({ injectionBudgetTier: 40 }),
    });
    assert.equal(lanPost.status, 200);
    await fetch(`${origin}/ldvh/api/plugin-settings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ injectionBudgetTier: 30 }),
    });

    const evilPost = await fetch(`${origin}/ldvh/api/plugin-settings`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://evil.example",
      },
      body: JSON.stringify({ injectionBudgetTier: 50 }),
    });
    assert.equal(evilPost.status, 403);

    // 5. 管辖项目 inspect -> install(缺确认拒) -> install(确认通过) -> color -> unregister
    const inspectRes = await fetch(`${origin}/ldvh/api/governed-projects/inspect`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: projectDir }),
    }).then((r) => r.json());
    assert.equal(inspectRes.ok, true);
    assert.equal(inspectRes.value.projectRoot, projectDir);

    const installNoConfirm = await fetch(`${origin}/ldvh/api/governed-projects/install`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "demo", path: projectDir }),
    }).then((r) => r.json());
    assert.equal(installNoConfirm.ok, false);
    assert.equal(installNoConfirm.error.code, "human_intent_required");

    // 回归校验：即使宿主存在未过期 active-git-session.json 与 LDVH_MODEL_NAME，安装 Hook 的 preflight 也不应被覆盖干扰
    const prevPluginData = process.env.LDVH_DATA_DIR;
    const prevModelName = process.env.LDVH_MODEL_NAME;
    await mkdir(join(dataDir, "ldvh"), { recursive: true });
    await writeFile(
      join(dataDir, "ldvh", "active-git-session.json"),
      JSON.stringify({
        provider: "antigravity",
        modelName: "gemini-4-hydrogen-high",
        conversationId: "reg-conv",
        cwd: projectDir,
        at: Date.now(),
      }),
      "utf8",
    );
    process.env.LDVH_DATA_DIR = dataDir;
    process.env.LDVH_MODEL_NAME = "gemini-4-hydrogen-high";
    let installOk;
    try {
      installOk = await fetch(`${origin}/ldvh/api/governed-projects/install`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: "demo", path: projectDir, human_confirmed: true }),
      }).then((r) => r.json());
    } finally {
      if (prevPluginData === undefined) delete process.env.LDVH_DATA_DIR;
      else process.env.LDVH_DATA_DIR = prevPluginData;
      if (prevModelName === undefined) delete process.env.LDVH_MODEL_NAME;
      else process.env.LDVH_MODEL_NAME = prevModelName;
    }
    assert.equal(installOk.ok, true, `install 失败: ${JSON.stringify(installOk)}`);

    const colorOk = await fetch(`${origin}/ldvh/api/governed-projects/color`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId: "demo", color: "emerald" }),
    }).then((r) => r.json());
    assert.equal(colorOk.ok, true);
    assert.equal(colorOk.value.projects.find((p) => p.id === "demo")?.color, "emerald");

    const unregisterOk = await fetch(`${origin}/ldvh/api/governed-projects/unregister`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "demo", path: projectDir, human_confirmed: true }),
    }).then((r) => r.json());
    assert.equal(unregisterOk.ok, true);
  } finally {
    await daemon.close();
    await rm(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("阶段3：Antigravity MCP App 协议端到端校验（tools/_meta、resources/ui://、callTool）", async () => {
  const sandbox = await realpath(await mkdtemp(join(tmpdir(), "ldvh-mcp-app-")));
  const dataDir = join(sandbox, "plugin-data");
  await mkdir(dataDir, { recursive: true });

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(REPO_ROOT, "server", "mcp-server.js")],
    env: {
      ...process.env,
      PLUGIN_ROOT: REPO_ROOT,
      LDVH_DATA_DIR: dataDir,
    },
  });
  const client = new Client({ name: "ldvh-mcp-app-test-client", version: "1.0.0" });

  try {
    await client.connect(transport);

    // 1. tools/list 包含 ldvh_open_dashboard 及 Antigravity UI entrypoints
    const listToolsRes = await client.listTools();
    const dashTool = listToolsRes.tools.find((t) => t.name === "ldvh_open_dashboard");
    assert.ok(dashTool, "未在 tools/list 中发现 ldvh_open_dashboard");
    assert.equal(dashTool._meta?.ui?.resourceUri, "ui://ldvh/app.html");
    const entrypoints = dashTool._meta?.["com.google.antigravity/ui"]?.entrypoints ?? [];
    const types = entrypoints.map((e) => e.type);
    assert.ok(types.includes("aux_pane"), "entrypoints 缺少 aux_pane");
    assert.ok(types.includes("global"), "entrypoints 缺少 global");

    const proxyTool = listToolsRes.tools.find((t) => t.name === "ldvh_app_api_proxy");
    assert.ok(proxyTool, "未在 tools/list 中发现 ldvh_app_api_proxy");
    assert.deepEqual(proxyTool._meta?.ui?.visibility, ["app"]);

    const reviewAskTool = listToolsRes.tools.find((t) => t.name === "ldvh_review_ask");
    assert.ok(reviewAskTool, "未在 tools/list 中发现 ldvh_review_ask");
    assert.equal(reviewAskTool._meta?.ui, undefined, "ldvh_review_ask 不得绑定看板资源，避免非卡片态误弹 UI");

    const reviewCardTool = listToolsRes.tools.find((t) => t.name === "ldvh_review_ask_card");
    assert.ok(reviewCardTool, "未在 tools/list 中发现 ldvh_review_ask_card");
    assert.equal(reviewCardTool._meta?.ui?.resourceUri, "ui://ldvh/review-ask.html");

    const reviewStateTool = listToolsRes.tools.find((t) => t.name === "ldvh_review_ask_state");
    assert.ok(reviewStateTool, "未在 tools/list 中发现 ldvh_review_ask_state");
    assert.deepEqual(reviewStateTool._meta?.ui?.visibility, ["app"]);

    const reviewActionTool = listToolsRes.tools.find((t) => t.name === "ldvh_review_ask_action");
    assert.ok(reviewActionTool, "未在 tools/list 中发现 ldvh_review_ask_action");
    assert.deepEqual(reviewActionTool._meta?.ui?.visibility, ["app"]);

    // 2. resources/list 包含 ui://ldvh/app.html 与独立倒计时卡片 ui://ldvh/review-ask.html
    const listResourcesRes = await client.listResources();
    const appResource = listResourcesRes.resources.find((r) => r.uri === "ui://ldvh/app.html");
    assert.ok(appResource, "resources/list 缺少 ui://ldvh/app.html");
    assert.equal(appResource.mimeType, "text/html;profile=mcp-app");

    const reviewCardResource = listResourcesRes.resources.find((r) => r.uri === "ui://ldvh/review-ask.html");
    assert.ok(reviewCardResource, "resources/list 缺少 ui://ldvh/review-ask.html");
    assert.equal(reviewCardResource.mimeType, "text/html;profile=mcp-app");

    const reviewCardHtmlRes = await client.readResource({ uri: "ui://ldvh/review-ask.html" });
    assert.equal(reviewCardHtmlRes.contents.length, 1);
    const cardHtml = reviewCardHtmlRes.contents[0].text;
    assert.equal(reviewCardHtmlRes.contents[0].mimeType, "text/html;profile=mcp-app");
    assert.ok(Buffer.byteLength(cardHtml, "utf8") < 64 * 1024, "独立把关卡片 HTML 须保持超轻量 (< 64 KiB)");
    assert.match(cardHtml, /ui\/notifications\/size-changed/);
    assert.match(cardHtml, /ldvh_review_ask_action/);
    assert.match(cardHtml, /start_countdown/);
    assert.match(cardHtml, /performance\.now/);
    assert.match(cardHtml, /取消倒计时，等待我决策/);
    assert.doesNotMatch(cardHtml, /LDVH Cognition Center/);
    assert.doesNotMatch(cardHtml, /<iframe/i);

    // 3. resources/read 返回单文件自包含 MCP App HTML（无 iframe、无地址栏、< 10 MiB）
    const readRes = await client.readResource({ uri: "ui://ldvh/app.html" });
    assert.equal(readRes.contents.length, 1);
    const content = readRes.contents[0];
    assert.equal(content.mimeType, "text/html;profile=mcp-app");
    assert.equal(content._meta?.ui?.prefersBorder, false);
    assert.doesNotMatch(content.text, /<iframe/i);
    assert.doesNotMatch(content.text, /ldvh-toolbar/);
    assert.match(content.text, /ui\/initialize/);
    assert.match(content.text, /ldvh_app_api_proxy/);
    assert.match(content.text, /__LDVH_MCP_APP__/);
    assert.match(content.text, /<div id="root"><\/div>/);
    assert.match(content.text, /<style>/);
    assert.match(content.text, /<script type="module">/);
    assert.doesNotMatch(content.text, /\/ldvh\/assets\/ldvh-plugin-icon/);
    const serializedBytes = Buffer.byteLength(
      JSON.stringify({ contents: [{ uri: content.uri, mimeType: content.mimeType, text: content.text }] }),
      "utf8",
    );
    assert.ok(serializedBytes < 1.5 * 1024 * 1024, `JSON-RPC 序列化后体积不得超过 1.5 MiB（实际 ${serializedBytes} 字节），以远离远程代理 2 MiB 硬上限`);

    // 4. callTool ldvh_open_dashboard({}) 与 ({ page: "settings" }) 返回真实可访问回环 URL
    const rootCallRes = await client.callTool({
      name: "ldvh_open_dashboard",
      arguments: {},
    });
    assert.equal(rootCallRes.isError, false);
    const rootWebUrl = rootCallRes.structuredContent?.webUrl;
    assert.match(rootWebUrl, /^http:\/\/127\.0\.0\.1:\d+\/ldvh\/$/);
    const daemonOrigin = new URL(rootWebUrl).origin;

    const callRes = await client.callTool({
      name: "ldvh_open_dashboard",
      arguments: { page: "settings" },
    });
    assert.equal(callRes.isError, false);
    const webUrl = callRes.structuredContent?.webUrl;
    assert.equal(webUrl, `${daemonOrigin}/ldvh/settings`);
    assert.ok(Array.isArray(callRes.structuredContent?.lanUrls));

    // 5. callTool ldvh_app_api_proxy 正反例校验
    const proxyOk = await client.callTool({
      name: "ldvh_app_api_proxy",
      arguments: { method: "GET", path: "/ldvh/api/health" },
    });
    assert.equal(proxyOk.isError, false);
    assert.equal(proxyOk.structuredContent?.status, 200);
    const proxyJson = JSON.parse(proxyOk.structuredContent?.body ?? "{}");
    assert.equal(proxyJson.ok, true);

    for (const badPath of ["/etc/passwd", "http://evil.com/ldvh/api/health", "/ldvh/api/../health"]) {
      const proxyBad = await client.callTool({
        name: "ldvh_app_api_proxy",
        arguments: { method: "GET", path: badPath },
      });
      assert.equal(proxyBad.isError, true, `非法路径应被拒绝: ${badPath}`);
    }

    const pageResp = await fetch(webUrl);
    assert.equal(pageResp.status, 200);
    const pageHtml = await pageResp.text();
    assert.match(pageHtml, /<div id="root"><\/div>/);

    // 5b. MCP App 沙盒 iframe 禁止原生 window.confirm / alert / prompt（无 allow-modals 时会静默返回 false）
    const settingsSrc = await readFile(join(REPO_ROOT, "web", "src", "pages", "Settings.tsx"), "utf8");
    assert.doesNotMatch(settingsSrc, /\bwindow\.(?:confirm|alert|prompt)\s*\(/, "Settings.tsx 不得使用原生弹窗，须改用内联确认 UI");

    // 6. 收口前倒计时把关卡片完整 MCP 闭环（发起 -> 展卡 -> 暂停倒计时防超时 -> 决策 -> 回读）
    await mkdir(join(dataDir, "ldvh"), { recursive: true });
    await writeFile(
      join(dataDir, "ldvh", "settings.yaml"),
      [
        "postWorkReviewAskEnabled: true",
        "reviewAskSilentRunEnabled: false",
        "reviewAskTimeoutEnabled: true",
        "reviewAskTimeoutSeconds: 30",
        "",
      ].join("\n"),
      "utf8",
    );
    const askStart = await client.callTool({
      name: "ldvh_review_ask",
      arguments: {
        point: "post-work",
        task: "MCP 端到端倒计时卡片测试",
        conclusion_summary: "完成独立倒计时卡片与 app-only 工具接入，待人工点选决策。",
      },
    });
    assert.equal(askStart.isError, false);
    const askText = askStart.content?.[0]?.text ?? "";
    const reqMatch = askText.match(/request_id:\s*([A-Za-z0-9._-]+)/);
    assert.ok(reqMatch, `ldvh_review_ask 应返回 request_id，实际输出：\n${askText}`);
    const reqId = reqMatch[1];

    const cardShow = await client.callTool({
      name: "ldvh_review_ask_card",
      arguments: { request_id: reqId },
    });
    assert.equal(cardShow.isError, false);
    assert.equal(cardShow.structuredContent?.ok, true);
    assert.equal(cardShow.structuredContent?.record?.status, "awaiting_render");
    assert.equal(cardShow.structuredContent?.record?.remainingMs, 30000);
    assert.equal(typeof cardShow.structuredContent?.record?.cardShownAt, "number");

    const blockedPreRenderTimeout = await client.callTool({
      name: "ldvh_review_ask_action",
      arguments: { requestId: reqId, action: "timeout" },
    });
    assert.equal(blockedPreRenderTimeout.structuredContent?.record?.status, "awaiting_render", "卡片尚未渲染完成前不得被提前超时");

    const startRes = await client.callTool({
      name: "ldvh_review_ask_action",
      arguments: { requestId: reqId, action: "start_countdown" },
    });
    assert.equal(startRes.structuredContent?.ok, true);
    assert.equal(startRes.structuredContent?.record?.status, "counting");
    assert.equal(typeof startRes.structuredContent?.record?.countdownStartedAt, "number");
    assert.equal(typeof startRes.structuredContent?.record?.serverNow, "number");
    assert.ok(startRes.structuredContent?.record?.remainingMs > 25000);

    const blockedEarlyTimeout = await client.callTool({
      name: "ldvh_review_ask_action",
      arguments: { requestId: reqId, action: "timeout" },
    });
    assert.equal(blockedEarlyTimeout.structuredContent?.record?.status, "counting", "未到 expiresAt 前必须拒绝前端提前 timeout 请求");

    const pauseRes = await client.callTool({
      name: "ldvh_review_ask_action",
      arguments: { requestId: reqId, action: "pause" },
    });
    assert.equal(pauseRes.structuredContent?.ok, true);
    assert.equal(pauseRes.structuredContent?.record?.status, "paused");

    const blockedTimeoutRes = await client.callTool({
      name: "ldvh_review_ask_action",
      arguments: { requestId: reqId, action: "timeout" },
    });
    assert.equal(blockedTimeoutRes.structuredContent?.record?.status, "paused", "暂停后不得被超时覆盖");

    const decideRes = await client.callTool({
      name: "ldvh_review_ask_action",
      arguments: { requestId: reqId, action: "decide", decision: "review" },
    });
    assert.equal(decideRes.structuredContent?.ok, true);
    assert.equal(decideRes.structuredContent?.record?.status, "answered");
    assert.equal(decideRes.structuredContent?.record?.decision, "review");

    const stateRes = await client.callTool({
      name: "ldvh_review_ask_state",
      arguments: { requestId: reqId },
    });
    assert.equal(stateRes.structuredContent?.ok, true);
    assert.equal(stateRes.structuredContent?.record?.decision, "review");

    // 唤醒回读时仅传 point + request_id（免重抄 conclusion_summary 与 task）即可一次成功
    const askFinal = await client.callTool({
      name: "ldvh_review_ask",
      arguments: {
        point: "post-work",
        request_id: reqId,
      },
    });
    assert.equal(askFinal.isError, false);
    assert.match(askFinal.content?.[0]?.text ?? "", /decision:\s*review/);
  } finally {
    try { await client.close(); } catch { /* ignore */ }
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("阶段3：Express 业务 API 懒启动与反代冒烟测试", async () => {
  const sandbox = await realpath(await mkdtemp(join(tmpdir(), "ldvh-web-proxy-")));
  const dataDir = join(sandbox, "plugin-data");
  const projectDir = join(sandbox, "proxy-repo");
  await mkdir(dataDir, { recursive: true });
  await mkdir(projectDir, { recursive: true });
  await initTempGitRepo(projectDir);

  const dataPath = createDataPathResolver(dataDir);
  const hookEngine = createHookEngine({ dataPath, workspaceRoot: REPO_ROOT });
  const daemon = await startLocalDaemon({
    dataPath,
    hookEngine,
    repoRoot: REPO_ROOT,
    workspaceRoot: REPO_ROOT,
    enableWeb: true,
    webWatchSource: false,
  });

  try {
    const origin = new URL(daemon.webUrl).origin;

    const installOk = await fetch(`${origin}/ldvh/api/governed-projects/install`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "proxy-demo", path: projectDir, human_confirmed: true }),
    }).then((r) => r.json());
    assert.equal(installOk.ok, true);

    // 首次请求 /ldvh/api/settings/governed-projects 会懒启动 tsx Express 子进程
    const exprRes = await fetch(`${origin}/ldvh/api/settings/governed-projects`);
    assert.equal(exprRes.status, 200);
    const exprJson = await exprRes.json();
    assert.equal(exprJson.ok, true);
    assert.ok(Array.isArray(exprJson.projects));
    assert.ok(exprJson.projects.some((p) => p.id === "proxy-demo"), "Express 后端未读取到已登记项目");
  } finally {
    await daemon.close();
    await rm(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});


test("事件账直读：四来源聚合、异常与待确认分离、新分类命中、筛选及清空闭环", async () => {
  const { appendGateEvent } = await import("../lib/gate-events.js");
  const sandbox = await realpath(await mkdtemp(join(tmpdir(), "ldvh-gate-report-")));
  const dataDir = join(sandbox, "ldvh-data");
  await mkdir(dataDir, { recursive: true });
  const dataPath = createDataPathResolver(dataDir);
  const otherProject = join(sandbox, "other-repo");

  const objectUid = "b650b81d-4624-4f5c-8715-16d8c8147434";
  const snapshotIdentity = "f".repeat(64);
  await appendGateEvent(dataPath, {
    tool: "ldvh_goal_read", status: "completed", sessionId: "s1", turnId: "turn-a",
    parentSessionId: "s2", agentId: "s1", objectUid, cwd: REPO_ROOT, source: "mcp", durationMs: 12,
  });
  await appendGateEvent(dataPath, {
    tool: "ldvh_goal_read", status: "completed", sessionId: "s1", turnId: "turn-a",
    snapshotIdentity, cwd: REPO_ROOT, source: "mcp", durationMs: 8,
  });
  await appendGateEvent(dataPath, {
    tool: "ldvh_intent_write", status: "needs_human_gate", codes: ["force_ask"], detail: "需要 Human 确认", sessionId: "s2", cwd: REPO_ROOT, source: "hook",
  });
  await appendGateEvent(dataPath, {
    tool: "ldvh_review_ask", status: "partial", codes: ["请原样使用 question"], detail: "待调用宿主 ask_question", sessionId: "s2", cwd: REPO_ROOT, source: "mcp",
  });
  await appendGateEvent(dataPath, {
    tool: "ldvh_session_signature", status: "partial", codes: ["shell_channel unavailable"], detail: "shell environment carries no DSH_HOME", sessionId: "s2", cwd: REPO_ROOT, source: "mcp",
  });
  await appendGateEvent(dataPath, {
    tool: "cli:host/inspect", status: "invalid_request", codes: ["unknown_host"], detail: "--host 必须是 antigravity | codex | dsh 之一", cwd: otherProject, source: "cli", durationMs: 5,
  });
  await appendGateEvent(dataPath, {
    tool: "git-gate:commit-msg", status: "rejected", codes: ["validation/header_invalid"], detail: "validation/header_invalid: bad header", cwd: REPO_ROOT, source: "git-gate", durationMs: 22,
    snapshotIdentity,
  });

  const hookEngine = createHookEngine({ dataPath, workspaceRoot: REPO_ROOT });
  const daemon = await startLocalDaemon({
    dataPath,
    hookEngine,
    repoRoot: REPO_ROOT,
    workspaceRoot: REPO_ROOT,
    enableWeb: true,
    webWatchSource: false,
  });
  try {
    const origin = new URL(daemon.webUrl).origin;
    const res = await fetch(`${origin}/ldvh/api/diagnostics/gate`);
    assert.equal(res.status, 200);
    const report = await res.json();
    assert.equal(report.ok, true);
    assert.equal(report.totals.calls, 7);
    assert.equal(report.totals.completed, 2);
    assert.equal(report.totals.failed, 5);
    assert.equal(report.totals.pending, 3);
    assert.equal(report.totals.errors, 2);
    assert.equal(report.scope.sessionsScanned, 2);

    const goalRead = report.byTool.find((item) => item.tool === "ldvh_goal_read");
    assert.equal(goalRead.calls, 2);
    assert.ok(report.byStatus.some((item) => item.status === "needs_human_gate" && item.count === 1 && item.severity === "pending"));
    assert.ok(report.byCode.some((item) => item.code === "force_ask"));

    // 四来源聚合验证
    assert.deepEqual(report.bySource.map((s) => s.source), ["mcp", "hook", "cli", "git-gate"]);
    assert.equal(report.bySource.find((s) => s.source === "cli").errors, 1);
    assert.equal(report.bySource.find((s) => s.source === "git-gate").errors, 1);
    assert.equal(report.bySource.find((s) => s.source === "hook").pending, 1);

    // 新分类验证
    const categories = new Set(report.byCategory.map((c) => c.category));
    assert.ok(categories.has("human_gate_pending"));
    assert.ok(categories.has("review_ask_pending"));
    assert.ok(categories.has("signature_single_channel"));
    assert.ok(categories.has("cli_usage_error"));
    assert.ok(categories.has("git_gate_blocked"));

    // 实际异常排序在待确认之前
    assert.ok(["git-gate:commit-msg", "cli:host/inspect"].includes(report.byTool[0].tool));

    // 按来源过滤
    const cliOnly = await (await fetch(`${origin}/ldvh/api/diagnostics/gate?source=cli`)).json();
    assert.equal(cliOnly.totals.calls, 1);
    assert.equal(cliOnly.totals.errors, 1);

    // 按当前项目过滤（otherProject 应被排除，剩 6 条）
    const currentOnly = await (await fetch(`${origin}/ldvh/api/diagnostics/gate?projectScope=current`)).json();
    assert.equal(currentOnly.totals.calls, 6);
    assert.equal(currentOnly.scope.totalUnfiltered, 7);

    const lookup = async (relationField, relationId) => {
      const query = new URLSearchParams({ relationField, relationId });
      const response = await fetch(`${origin}/ldvh/api/diagnostics/gate?${query}`);
      assert.equal(response.status, 200);
      return (await response.json()).recentEvents;
    };
    assert.equal((await lookup("turnId", "turn-a")).length, 2);
    assert.equal((await lookup("sessionId", "s2")).length, 4);
    assert.equal((await lookup("agentId", "s1"))[0].objectUid, objectUid);
    assert.deepEqual((await lookup("objectUid", objectUid)).map((row) => row.status), ["completed"]);
    assert.deepEqual((await lookup("snapshotIdentity", snapshotIdentity)).map((row) => row.source), ["git-gate", "mcp"]);
    assert.equal((await fetch(`${origin}/ldvh/api/diagnostics/gate?relationField=cwd&relationId=x`)).status, 400);

    // 清空接口验证
    const clearRes = await fetch(`${origin}/ldvh/api/diagnostics/gate/clear`, { method: "POST" });
    assert.equal(clearRes.status, 200);
    const afterClear = await (await fetch(`${origin}/ldvh/api/diagnostics/gate`)).json();
    assert.equal(afterClear.totals.calls, 0);
  } finally {
    await daemon.close();
    await rm(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("MCP 服务每次工具调用都落事件账，且会话上下文能准确解析受管辖项目", async () => {
  const { readGateEvents } = await import("../lib/gate-events.js");
  const { installProject } = await import("../lib/governed-projects.js");
  const sandbox = await realpath(await mkdtemp(join(tmpdir(), "ldvh-mcp-events-e2e-")));
  const dataDir = join(sandbox, "ldvh-data");
  const projectDir = join(sandbox, "demo-repo");
  await mkdir(dataDir, { recursive: true });
  await mkdir(projectDir, { recursive: true });
  await initTempGitRepo(projectDir);
  const dataPath = createDataPathResolver(dataDir);
  const installed = await installProject(
    dataPath,
    { id: "events-demo", path: projectDir },
    { runnerPath: join(REPO_ROOT, "lib", "git-gate-runner.js"), workspaceRoot: REPO_ROOT },
  );
  assert.equal(installed.ok, true);

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(REPO_ROOT, "server", "mcp-server.js")],
    env: { ...process.env, PLUGIN_ROOT: REPO_ROOT, LDVH_DATA_DIR: dataDir, LDVH_DEFAULT_CWD: projectDir },
  });
  const client = new Client({ name: "ldvh-mcp-events-test-client", version: "1.0.0" });
  const context = { cwd: projectDir, conversationId: "mcp-events-conv", providerName: "antigravity", modelName: "test-model" };
  try {
    await client.connect(transport);
    const scope = await client.callTool({ name: "ldvh_resolve_governance_scope", arguments: { _ldvh_context: context } });
    assert.match(scope.content.map((c) => c.text).join("\n"), /governed/);

    const listed = await client.callTool({ name: "ldvh_pitfall_list", arguments: { _ldvh_context: context } });
    assert.match(listed.content.map((c) => c.text).join("\n"), /completed/);

    const events = await readGateEvents(dataPath);
    assert.ok(events.length >= 2, `每次工具调用都应落账，实际 ${events.length} 条`);
    assert.ok(events.every((event) => event.source === "mcp"));
    assert.ok(events.some((event) => event.tool === "ldvh_resolve_governance_scope"));
    assert.ok(events.some((event) => event.tool === "ldvh_pitfall_list"));
  } finally {
    try { await client.close(); } catch { /* ignore */ }
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("Web API 安全栅栏与无项目降级：cross-site 拒绝、私有局域网放行、无管辖项目 cognition 返回 503", async () => {
  const sandbox = await mkdtemp(join(tmpdir(), "ldvh-web-sec-"));
  const dataDir = join(sandbox, "data");
  await mkdir(dataDir, { recursive: true });
  const dataPath = createDataPathResolver(dataDir);
  const hookEngine = createHookEngine({ dataPath });
  const daemon = await startLocalDaemon({
    dataPath,
    hookEngine,
    host: "127.0.0.1",
    port: 0,
  });
  try {
    const base = new URL(daemon.webUrl).origin;
    const crossSite = await fetch(`${base}/ldvh/api/cognition`, {
      headers: { "Sec-Fetch-Site": "cross-site" },
    });
    assert.equal(crossSite.status, 403, "无来源的 cross-site 请求应被拒绝");

    const embeddedIframeGet = await fetch(`${base}/ldvh/api/cognition`, {
      headers: {
        "Sec-Fetch-Site": "cross-site",
        Referer: `${base}/ldvh/`,
      },
    });
    assert.equal(embeddedIframeGet.status, 503, "内嵌同源 iframe 的 cross-site GET 请求应放行（无项目时透传到 503）");

    const embeddedIframePostOrigin = await fetch(`${base}/ldvh/api/cognition`, {
      headers: {
        "Sec-Fetch-Site": "cross-site",
        Origin: base,
      },
    });
    assert.equal(embeddedIframePostOrigin.status, 503, "内嵌同源 iframe 带本机 Origin 的 cross-site 请求应放行");

    const evilCrossSiteOrigin = await fetch(`${base}/ldvh/api/cognition`, {
      headers: {
        "Sec-Fetch-Site": "cross-site",
        Origin: "https://evil.example.com",
      },
    });
    assert.equal(evilCrossSiteOrigin.status, 403, "外部 Origin 的 cross-site 请求应被拒绝");

    const evilCrossSiteReferer = await fetch(`${base}/ldvh/api/cognition`, {
      headers: {
        "Sec-Fetch-Site": "cross-site",
        Referer: "https://evil.example.com/pwn",
      },
    });
    assert.equal(evilCrossSiteReferer.status, 403, "外部 Referer 的 cross-site 请求应被拒绝");

    const { default: expressApp } = await import("../web/api-js/app.js");
    const http = await import("node:http");
    const apiServer = http.createServer(expressApp);
    await new Promise((resolveListen) => apiServer.listen(0, "127.0.0.1", resolveListen));
    try {
      const apiPort = apiServer.address().port;
      const sendWithHost = (hostHeader) => new Promise((resolveReq, rejectReq) => {
        const req = http.request({
          hostname: "127.0.0.1",
          port: apiPort,
          path: "/api/cognition",
          method: "GET",
          headers: { Host: hostHeader },
        }, (res) => {
          res.resume();
          res.on("end", () => resolveReq(res.statusCode));
        });
        req.on("error", rejectReq);
        req.end();
      });

      const lanStatus = await sendWithHost("192.168.1.50:3299");
      assert.notEqual(lanStatus, 403, "私有局域网 IPv4 Host 应放行（不被来源栅栏拦截）");

      const badHostStatus = await sendWithHost("evil.example.com");
      assert.equal(badHostStatus, 403, "公网恶意 Host 应被拒绝");
    } finally {
      await new Promise((resolveClose) => apiServer.close(resolveClose));
    }

    const cog = await fetch(`${base}/ldvh/api/cognition`);
    assert.equal(cog.status, 503, "无管辖项目时 /api/cognition 应返回 503");
    const cogBody = await cog.json();
    assert.equal(cogBody.exitCode, "governance_unavailable");
  } finally {
    await daemon.close();
    await rm(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("阶段3：/admin/reload-web 热重载后真实 Express 反代可自动懒拉起（非 503）且不关停看板", async () => {
  const sandbox = await realpath(await mkdtemp(join(tmpdir(), "ldvh-reload-web-")));
  const dataDir = join(sandbox, "plugin-data");
  await mkdir(dataDir, { recursive: true });
  const dataPath = createDataPathResolver(dataDir);
  const { ensureRegistrationCarrier } = await import("../lib/governed-projects.js");
  await ensureRegistrationCarrier(dataPath);
  const hookEngine = createHookEngine({ dataPath, workspaceRoot: REPO_ROOT });
  const daemon = await startLocalDaemon({ dataPath, hookEngine, port: 0 });
  const base = `http://127.0.0.1:${daemon.port}`;
  try {
    const unauth = await fetch(`${base}/admin/reload-web`, { method: "POST" });
    assert.equal(unauth.status, 401);

    const beforeApi = await fetch(`${base}/ldvh/api/settings/governed-projects`);
    assert.equal(beforeApi.status, 200);
    const healthBefore = await (await fetch(`${base}/ldvh/api/health`)).json();
    assert.equal(healthBefore.webApiRunning, true);

    const reloadRes = await fetch(`${base}/admin/reload-web`, {
      method: "POST",
      headers: { "x-ldvh-token": daemon.token },
    });
    assert.equal(reloadRes.status, 200);
    const reloadBody = await reloadRes.json();
    assert.equal(reloadBody.ok, true);
    assert.equal(reloadBody.reloaded, true);
    assert.equal(daemon.isClosed(), false);
    await readFile(daemon.runtimeFile, "utf8");

    const afterApi = await fetch(`${base}/ldvh/api/settings/governed-projects`);
    assert.equal(afterApi.status, 200, "热重载后再次访问真实 Express 反代接口应自动懒拉起（非 503）");
  } finally {
    await daemon.close();
    await rm(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("阶段3：MCP Server 内嵌看板遭 /admin/shutdown 后并发代理自动自愈，退出时无泄漏清理", async () => {
  const sandbox = await realpath(await mkdtemp(join(tmpdir(), "ldvh-mcp-heal-")));
  const dataDir = join(sandbox, "plugin-data");
  await mkdir(dataDir, { recursive: true });

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(REPO_ROOT, "server", "mcp-server.js")],
    env: { ...process.env, LDVH_DATA_DIR: dataDir, LDVH_DAEMON_PORT: "0" },
  });
  const client = new Client({ name: "ldvh-heal-test", version: "1.0.0" });
  let rebuiltPort = null;
  const runtimeFile = join(dataDir, "ldvh", "runtime.json");

  try {
    await client.connect(transport);
    const runtimeBefore = JSON.parse(await readFile(runtimeFile, "utf8"));
    const oldPort = runtimeBefore.port;

    const shutdownRes = await fetch(`http://127.0.0.1:${oldPort}/admin/shutdown`, {
      method: "POST",
      headers: { "x-ldvh-token": runtimeBefore.token },
    });
    assert.equal(shutdownRes.status, 200);
    for (let i = 0; i < 40; i += 1) {
      const alive = await fetch(`http://127.0.0.1:${oldPort}/health`).then(() => true, () => false);
      if (!alive) break;
      await new Promise((r) => setTimeout(r, 25));
    }

    // 并发发起 3 路 ldvh_app_api_proxy 请求，验证单飞自愈恢复且不互相覆盖
    const results = await Promise.all([
      client.callTool({ name: "ldvh_app_api_proxy", arguments: { method: "GET", path: "/ldvh/api/health" } }),
      client.callTool({ name: "ldvh_app_api_proxy", arguments: { method: "GET", path: "/ldvh/api/plugin-settings" } }),
      client.callTool({ name: "ldvh_app_api_proxy", arguments: { method: "GET", path: "/ldvh/api/health" } }),
    ]);
    for (const r of results) {
      assert.equal(r.isError, false, `自愈后代理请求应成功: ${JSON.stringify(r.content)}`);
      assert.equal(r.structuredContent?.status, 200);
    }

    const dash = await client.callTool({ name: "ldvh_open_dashboard", arguments: {} });
    assert.equal(dash.isError, false);
    const rebuiltUrl = new URL(dash.structuredContent?.webUrl);
    rebuiltPort = Number(rebuiltUrl.port);
    assert.ok(Number.isInteger(rebuiltPort) && rebuiltPort > 0);

    const resRead = await client.readResource({ uri: "ui://ldvh/app.html" });
    assert.match(resRead.contents[0].text, new RegExp(`127\\.0\\.0\\.1:${rebuiltPort}`));

    const runtimeAfter = JSON.parse(await readFile(runtimeFile, "utf8"));
    assert.equal(runtimeAfter.port, rebuiltPort);
  } finally {
    try { await client.close(); } catch { /* ignore */ }
    if (rebuiltPort !== null) {
      for (let i = 0; i < 40; i += 1) {
        const alive = await fetch(`http://127.0.0.1:${rebuiltPort}/health`).then(() => true, () => false);
        if (!alive) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const stillAlive = await fetch(`http://127.0.0.1:${rebuiltPort}/health`).then(() => true, () => false);
      assert.equal(stillAlive, false, "MCP 客户端关闭后重建出的新端口必须停止监听");
    }
    const runtimeExists = await readFile(runtimeFile, "utf8").then(() => true, () => false);
    assert.equal(runtimeExists, false, "MCP 客户端关闭后 runtime.json 必须已清理");
    await rm(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
