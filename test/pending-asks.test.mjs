import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDataPathResolver } from "../lib/data-paths.js";
import {
	createPendingAsk,
	decidePendingAsk,
	enrichPendingAskSnapshot,
	getPendingAsk,
	markPendingAskCardShown,
	pausePendingAsk,
	startPendingAskCountdown,
	timeoutPendingAsk,
	waitPendingAsk,
} from "../lib/pending-asks.js";
import { createAntigravityHostSeams } from "../lib/host-seams.js";
import { executeReviewAsk } from "../lib/review-ask-tool.js";

test("pending-asks 三阶段状态机：未展卡/未到期严禁提前超时，渲染后足额起算，暂停后永不超时", async () => {
	const sandbox = await mkdtemp(join(tmpdir(), "ldvh-pending-ask-"));
	const dataPath = createDataPathResolver(sandbox);
	try {
		// 1) 创建后处于 pending_card，绝不启动倒计时；未展卡或未到期时 timeoutPendingAsk 必须拒绝
		const r1 = await createPendingAsk(dataPath, {
			requestId: "req-timeout-1",
			fingerprint: "fp1",
			point: "post-work",
			task: "测试三阶段超时",
			conclusionSummary: "结论1",
			question: "Q1?",
			timeoutSeconds: 10,
		});
		assert.equal(r1.status, "pending_card");
		assert.equal(r1.expiresAt, null);
		assert.equal(r1.cardShownAt, null);
		assert.equal((await timeoutPendingAsk(dataPath, "req-timeout-1")).status, "pending_card", "未展卡时绝不得超时");

		// 2) 派发展卡进入 awaiting_render，仍不扣减用户倒计时，重复展卡不续命
		const shown1 = await markPendingAskCardShown(dataPath, "req-timeout-1", { renderGraceMs: 15000 });
		assert.equal(shown1.status, "awaiting_render");
		assert.equal(typeof shown1.cardDispatchedAt, "number");
		assert.equal(typeof shown1.renderGraceDeadline, "number");
		assert.equal(shown1.expiresAt, null);
		assert.equal((await timeoutPendingAsk(dataPath, "req-timeout-1")).status, "awaiting_render", "待渲染阶段绝不得提前超时");
		await new Promise((resolve) => setTimeout(resolve, 30));
		const shown2 = await markPendingAskCardShown(dataPath, "req-timeout-1");
		assert.equal(shown2.cardDispatchedAt, shown1.cardDispatchedAt, "重复展卡不得刷新派发时间");
		assert.equal(shown2.renderGraceDeadline, shown1.renderGraceDeadline, "重复展卡不得续命宽限期");

		// 3) 卡片渲染完成触发 startPendingAskCountdown，才正式起算足额倒计时，且未到 expiresAt 时拒绝提前强杀
		const started1 = await startPendingAskCountdown(dataPath, "req-timeout-1");
		assert.equal(started1.status, "counting");
		assert.equal(typeof started1.countdownStartedAt, "number");
		assert.equal(started1.expiresAt - started1.countdownStartedAt, 10000);
		const snap = enrichPendingAskSnapshot(started1, started1.countdownStartedAt + 1000);
		assert.equal(snap.remainingMs, 9000);

		await new Promise((resolve) => setTimeout(resolve, 30));
		const started2 = await startPendingAskCountdown(dataPath, "req-timeout-1");
		assert.equal(started2.expiresAt, started1.expiresAt, "已开始倒计时后重复 start_countdown 不得续命");

		const earlyTimeout = await timeoutPendingAsk(dataPath, "req-timeout-1");
		assert.equal(earlyTimeout.status, "counting", "未到达 expiresAt 前绝不得被提前标记 timed_out");

		const forcedTimeout = await timeoutPendingAsk(dataPath, "req-timeout-1", { force: true });
		assert.equal(forcedTimeout.status, "timed_out");
		assert.equal(forcedTimeout.decision, null);

		// 4) 任意未决态点击「取消倒计时，等待我决策」，之后即使 force 之外也绝不得超时，直到人工点选
		await createPendingAsk(dataPath, {
			requestId: "req-pause-1",
			fingerprint: "fp2",
			point: "post-work",
			task: "测试暂停",
			conclusionSummary: "结论2",
			question: "Q2?",
			timeoutSeconds: 10,
		});
		await markPendingAskCardShown(dataPath, "req-pause-1");
		const paused = await pausePendingAsk(dataPath, "req-pause-1");
		assert.equal(paused.status, "paused");
		assert.ok(typeof paused.pausedAt === "number");

		const tryTimeoutWhilePaused = await timeoutPendingAsk(dataPath, "req-pause-1", { force: true });
		assert.equal(tryTimeoutWhilePaused.status, "paused", "暂停后绝不得被标记为超时");

		const decided = await decidePendingAsk(dataPath, "req-pause-1", "review");
		assert.equal(decided.status, "answered");
		assert.equal(decided.decision, "review");

		// 5) waitPendingAsk：在 awaiting_render 超过宽限期时自动切入 counting，并响应暂停/决策唤醒
		await createPendingAsk(dataPath, {
			requestId: "req-wait-grace",
			fingerprint: "fp3",
			point: "post-work",
			task: "测试渲染宽限期自动兜底",
			conclusionSummary: "结论3",
			question: "Q3?",
			timeoutSeconds: 10,
		});
		await markPendingAskCardShown(dataPath, "req-wait-grace", { renderGraceMs: 60 });
		setTimeout(async () => {
			const mid = await getPendingAsk(dataPath, "req-wait-grace");
			assert.equal(mid.status, "counting", "超过渲染宽限期后后台应自动启动倒计时，防止挂机死锁");
			await decidePendingAsk(dataPath, "req-wait-grace", "skip");
		}, 180);
		const waited = await waitPendingAsk(dataPath, "req-wait-grace", { pollMs: 25, maxWaitMs: 5000, renderGraceMs: 60 });
		assert.equal(waited.status, "answered");
		assert.equal(waited.decision, "skip");

		// 6) waitPendingAsk：若模型彻底漏调展卡，pending_card 超过兜底上限安全返回 card_never_shown
		await createPendingAsk(dataPath, {
			requestId: "req-never-shown",
			fingerprint: "fp5",
			point: "post-work",
			task: "测试漏调展卡防死锁",
			conclusionSummary: "结论5",
			question: "Q5?",
			timeoutSeconds: 10,
		});
		const neverShown = await waitPendingAsk(dataPath, "req-never-shown", {
			pollMs: 20,
			maxWaitMs: 3000,
			pendingCardGraceMs: 70,
		});
		assert.equal(neverShown.status, "timed_out");
		assert.equal(neverShown.reason, "card_never_shown");
	} finally {
		await rm(sandbox, { recursive: true, force: true });
	}
});

test("Antigravity 接缝与 executeReviewAsk：三阶段异步卡片与带 request_id 免重抄摘要回读", async () => {
	const sandbox = await mkdtemp(join(tmpdir(), "ldvh-ag-async-ask-"));
	const dataPath = createDataPathResolver(sandbox);
	try {
		const seams = createAntigravityHostSeams({ dataPath });
		const deps = {
			hostSeams: seams,
			getReviewAskSettings: () => ({
				postWork: true,
				postWorkKnown: true,
				silentRun: false,
				timeoutEnabled: true,
				timeoutSeconds: 30,
			}),
		};
		const exec = { agent: { session: { header: { sessionId: "conv-1", cwd: sandbox } } } };

		// 1) 首次调用生成 pending_card 态 async_card，不走阻塞的 ask_question
		const first = await executeReviewAsk(
			{ point: "post-work", task: "测试异步卡片", conclusion_summary: "完成修改并验证通过" },
			exec,
			deps,
		);
		const r1 = first.result;
		assert.equal(r1.async_card, true);
		assert.equal(r1.needs_ask_question, undefined);
		assert.equal(r1.timeout_seconds, 30);
		assert.match(r1.page, /^review-ask\?requestId=/);
		assert.match(r1.wait_command, /review-ask-wait --request-id /);

		const saved = await getPendingAsk(dataPath, r1.request_id);
		assert.equal(saved.status, "pending_card");
		assert.equal(saved.expiresAt, null);

		// 2) 展卡 -> 渲染起算 -> 暂停 -> 点选「直接推进」-> 仅传 point + request_id（免重抄 conclusion_summary）一次回读成功
		await markPendingAskCardShown(dataPath, r1.request_id);
		await startPendingAskCountdown(dataPath, r1.request_id);
		await pausePendingAsk(dataPath, r1.request_id);
		await decidePendingAsk(dataPath, r1.request_id, "skip");

		const second = await executeReviewAsk(
			{
				point: "post-work",
				request_id: r1.request_id,
			},
			exec,
			deps,
		);
		assert.equal(second.outcome, "completed");
		assert.equal(second.result.decision, "skip");
		assert.equal(second.result.task, "测试异步卡片");

		// 3) 另一张卡片超时未点 -> 仅传 point + request_id 返回 timed_out: true, decision: null
		const third = await executeReviewAsk(
			{ point: "post-work", task: "测试卡片超时", conclusion_summary: "第二项结论" },
			exec,
			deps,
		);
		const reqTimeoutId = third.result.request_id;
		await markPendingAskCardShown(dataPath, reqTimeoutId);
		await startPendingAskCountdown(dataPath, reqTimeoutId);
		await timeoutPendingAsk(dataPath, reqTimeoutId, { force: true });
		const afterTimeout = await executeReviewAsk(
			{
				point: "post-work",
				request_id: reqTimeoutId,
			},
			exec,
			deps,
		);
		assert.equal(afterTimeout.outcome, "partial");
		assert.equal(afterTimeout.result.decision, null);
		assert.equal(afterTimeout.result.timed_out, true);
	} finally {
		await rm(sandbox, { recursive: true, force: true });
	}
});
