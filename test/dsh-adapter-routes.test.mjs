import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { apply } from "../adapters/dsh/index.js";
import { createPreStepHandler } from "../lib/guidance.js";

/**
 * DSH 适配层的路由面。这些端点服务于 Client 平面（lib/client.js）：
 * 缺了 health.webPort，iframe 会退到猜测端口；缺了 state 路由，Tab 无法跟随会话所属项目。
 * 故在适配层单独钉住，不依赖宿主真的起来。
 */

function createHarness({ config = {}, webPort = 0, scopes = new Map() } = {}) {
	const routes = [];
	const registered = new Map();
	// health 首次调用会触发 webApiProcess.ensureReady() 预热出一个真实子进程；
	// 测试必须收集 effect 返回的 disposer 并在结束时调用，否则子进程泄漏、测试挂住。
	const disposers = [];
	const runEffect = (register) => {
		const dispose = register();
		if (typeof dispose === "function") disposers.push(dispose);
	};
	const ctx = {
		tools: { register: () => () => {} },
		get: (key) => (key === "connection" ? { requestRejection: () => undefined } : undefined),
		inject(names, callback) {
			if (!names.includes("webServer")) return () => {};
			const webServer = {
				register(definition) {
					routes.push(definition);
					registered.set(definition.path, definition);
					return () => {};
				},
			};
			callback({
				webServer,
				logger: { info() {}, warn() {}, error() {} },
				effect: runEffect,
				get() { return undefined; },
			});
			return () => {};
		},
		effect: runEffect,
		logger: { info() {}, warn() {}, error() {} },
	};
	apply(ctx, config);
	const disposeAll = () => {
		for (const dispose of disposers.splice(0).reverse()) {
			try { dispose(); } catch { /* ignore */ }
		}
	};
	return { routes, registered, webPort, scopes, disposeAll };
}

/** 在临时数据根下起一个最小 http 服务，把路由 handler 接进去。 */
async function withRoutes(run) {
	const sandbox = await mkdtemp(join(tmpdir(), "ldvh-dsh-routes-"));
	const harness = createHarness();
	const servers = [];
	try {
		await run({ ...harness, sandbox });
	} finally {
		for (const server of servers) {
			server.closeAllConnections?.();
			await new Promise((resolve) => server.close(resolve));
		}
		await rm(sandbox, { recursive: true, force: true });
	}
}

async function serveRoute(definition, path) {
	const server = http.createServer((req, res) => definition.handler(req, res));
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const base = `http://127.0.0.1:${server.address().port}`;
	return { server, base, url: base + path };
}

test("三条前缀路由齐备：api、spa、state", () => {
	const harness = createHarness();
	const { routes } = harness;
	const prefixes = routes.map((route) => `${route.kind} ${route.path}`);
	assert.ok(prefixes.includes("prefix /ldvh/api"), "须注册 API 前缀");
	assert.ok(prefixes.includes("prefix /ldvh"), "须注册 SPA 前缀");
	assert.ok(prefixes.includes("prefix /ldvh/state"), "须注册 state 前缀（Client 平面会话跟随依赖它）");
	harness.disposeAll();
});

test("health 首次调用即预热并返回真实 webPort（对话 Tab 不再卡在不可用）", async () => {
	const harness = createHarness();
	const definition = harness.registered.get("/ldvh/api");
	const { server, url } = await serveRoute(definition, "/ldvh/api/health");
	try {
		const response = await fetch(url);
		assert.equal(response.status, 200);
		const body = await response.json();
		assert.equal(body.ok, true);
		assert.equal(body.status, "ok", "客户端以 ok+status 判健康");
		assert.equal(body.host, "dsh");
		assert.equal(body.prefix, "/ldvh/api");
		assert.equal(typeof body.webPort, "number", "webPort 必须是数字");
		// 这是本次修复的核心断言：首次 health 就必须预热出真实端口，而不是 0。
		assert.ok(body.webPort > 0, `首次 health 的 webPort 必须有效，实得 ${body.webPort}`);
	} finally {
		server.closeAllConnections?.();
		await new Promise((resolve) => server.close(resolve));
		harness.disposeAll();
	}
});

test("state 路由：缺查询参数回 400，未知会话回 unknown，cwd 走真实判定", async () => {
	const definition = createHarness().registered.get("/ldvh/state");
	const { server, base } = await serveRoute(definition, "/ldvh/state/governance");
	try {
		const missing = await fetch(`${base}/ldvh/state/governance`);
		assert.equal(missing.status, 400);
		const missingBody = await missing.json();
		assert.equal(missingBody.error.code, "MISSING_QUERY", "缺 sessionId 与 cwd 时须显式拒绝");

		const unknown = await fetch(`${base}/ldvh/state/governance?sessionId=never-seen`);
		assert.equal(unknown.status, 200);
		const unknownBody = await unknown.json();
		assert.equal(unknownBody.state, "unknown", "未登记的会话回 unknown，交回客户端回落 cwd");
		assert.equal(unknownBody.project, null);

		const notFound = await fetch(`${base}/ldvh/state/nope`);
		assert.equal(notFound.status, 404);
	} finally {
		server.closeAllConnections?.();
		await new Promise((resolve) => server.close(resolve));
	}
});

test("state 路由：cwd 落在未管辖目录时如实回 not_governed", async () => {
	const definition = createHarness().registered.get("/ldvh/state");
	const sandbox = await mkdtemp(join(tmpdir(), "ldvh-ungoverned-"));
	const { server, base } = await serveRoute(definition, "/ldvh/state/governance");
	try {
		const response = await fetch(`${base}/ldvh/state/governance?cwd=${encodeURIComponent(sandbox)}`);
		const body = await response.json();
		assert.equal(response.status, 200);
		assert.equal(body.state, "not_governed", "未登记目录须如实回 not_governed");
		assert.equal(body.project, null);
	} finally {
		server.closeAllConnections?.();
		await new Promise((resolve) => server.close(resolve));
		await rm(sandbox, { recursive: true, force: true });
	}
});

test("webEnabled=false 时不注册任何 Web 路由", () => {
	const harness = createHarness({ config: { webEnabled: false } });
	assert.deepEqual(harness.routes, [], "总开关关闭时不得挂任何前缀路由");
	harness.disposeAll();
});

test("DSH 适配层把 sessionPersistence 宿主接缝交给工具注册（签名 host 通道）", async () => {
	const { getActiveHost } = await import("../lib/session-signature.js");
	const persistence = { open: async () => ({ read: async () => ({ events: [] }), close: async () => {} }) };
	const registeredTools = [];
	const disposers = [];
	const ctx = {
		tools: { register: (descriptor) => { registeredTools.push(descriptor); return () => {}; } },
		get: (key) => (key === "sessionPersistence" ? persistence : (key === "connection" ? { requestRejection: () => undefined } : undefined)),
		inject: () => () => {},
		effect: (register) => { const dispose = register(); if (typeof dispose === "function") disposers.push(dispose); },
		logger: { info() {}, warn() {}, error() {} },
	};
	apply(ctx, { webEnabled: false });
	assert.equal(getActiveHost(), "dsh", "apply() 必须声明宿主为 dsh，触发 DSH 专属签名通道");

	const signatureTool = registeredTools.find((tool) => tool.name === "ldvh_session_signature");
	assert.ok(signatureTool, "ldvh_session_signature 必须已注册");
	const envResult = await signatureTool.execute({}, { agent: { session: { header: { id: "s1" } } } });
	const envelope = envResult.envelope ?? envResult;
	// host 通道取到持久化的（空）事件集，shell 通道在本测试环境不可用；
	// 关键断言是 host 通道不再是 "sessionPersistence service is unavailable"。
	assert.doesNotMatch(
		JSON.stringify(envelope),
		/host_channel unavailable: sessionPersistence service is unavailable/,
		"host 通道必须接到 ctx.get('sessionPersistence')，不得再报服务不可用",
	);
	for (const dispose of disposers.splice(0).reverse()) {
		try { dispose(); } catch { /* ignore */ }
	}
});

test("DSH createPreStepHandler：Norm 目录 digest 未变更跳过重注，step > 1 支持 pathRecallRow 增量注入", async () => {
	const agent = { id: "agent-1", ctx: { logger: { warn() {} } } };
	let normDigest = "digest-v1";
	let normText = "【项目规范目录】\n· 规则甲";
	let pathHit = null;
	const preStep = createPreStepHandler(agent, {
		isGoverned: () => true,
		normDirectoryRow: async () => ({ inject: true, digest: normDigest, text: normText }),
		pathRecallRow: async ({ step }) => (step > 1 ? pathHit : null),
	});

	const nextEnter = async () => ({ kind: "enter", messages: [] });
	const step1 = await preStep.handler({ agent, step: 1 }, nextEnter);
	assert.equal(step1.messages.length, 1);
	assert.match(step1.messages[0].content[0].text, /规则甲/);

	// 新一轮 step=1 但 digest 未变化：跳过重复注入
	const step1Repeat = await preStep.handler({ agent, step: 1 }, nextEnter);
	assert.equal(step1Repeat.messages.length, 0, "Norm digest 未变更时不得重复注入");

	// step > 1 工具循环中触发 pathRecallRow 增量提醒
	pathHit = { inject: true, text: "【LDVH 路径提醒 · a.js】\n- [pitfall/active] 坑点A" };
	const step2 = await preStep.handler({ agent, step: 2 }, nextEnter);
	assert.equal(step2.messages.length, 1);
	assert.match(step2.messages[0].content[0].text, /坑点A/);

	// Norm 目录更新后 digest 变化，下一轮 step=1 重新推送一次
	normDigest = "digest-v2";
	normText = "【项目规范目录】\n· 规则甲\n· 规则乙";
	const step1Updated = await preStep.handler({ agent, step: 1 }, nextEnter);
	assert.equal(step1Updated.messages.length, 1);
	assert.match(step1Updated.messages[0].content[0].text, /规则乙/);
});
