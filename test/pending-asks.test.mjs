import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDataPathResolver } from "../lib/data-paths.js";
import {
	createPendingAsk,
	decidePendingAsk,
	getPendingAsk,
	markPendingAskCardShown,
	pausePendingAsk,
	timeoutPendingAsk,
	waitPendingAsk,
} from "../lib/pending-asks.js";
import { createAntigravityHostSeams } from "../lib/host-seams.js";
import { executeReviewAsk } from "../lib/review-ask-tool.js";

test("pending-asks 状态机：倒计时到期自动 timed_out，点击暂停后永不超时直至人为决策", async () => {
	const sandbox = await mkdtemp(join(tmpdir(), "ldvh-pending-ask-"));
	const dataPath = createDataPathResolver(sandbox);
	try {
		// 1) 超时分支
		const r1 = await createPendingAsk(dataPath, {
			requestId: "req-timeout-1",
			fingerprint: "fp1",
			point: "post-work",
			task: "测试超时",
			conclusionSummary: "结论1",
			question: "Q1?",
			timeoutSeconds: 10,
		});
		assert.equal(r1.status, "counting");
		const t1 = await timeoutPendingAsk(dataPath, "req-timeout-1");
		assert.equal(t1.status, "timed_out");
		assert.equal(t1.decision, null);

		// 2) 先点击「取消倒计时，等待我决策」，再尝试触发 timeout 必须被阻止，直到人工点选
		await createPendingAsk(dataPath, {
			requestId: "req-pause-1",
			fingerprint: "fp2",
			point: "post-work",
			task: "测试暂停",
			conclusionSummary: "结论2",
			question: "Q2?",
			timeoutSeconds: 10,
		});
		const paused = await pausePendingAsk(dataPath, "req-pause-1");
		assert.equal(paused.status, "paused");
		assert.ok(typeof paused.pausedAt === "number");

		const tryTimeoutWhilePaused = await timeoutPendingAsk(dataPath, "req-pause-1");
		assert.equal(tryTimeoutWhilePaused.status, "paused", "暂停后绝不得被标记为超时");

		const decided = await decidePendingAsk(dataPath, "req-pause-1", "review");
		assert.equal(decided.status, "answered");
		assert.equal(decided.decision, "review");

		// 3) waitPendingAsk 在暂停后等待用户点选唤醒
		await createPendingAsk(dataPath, {
			requestId: "req-wait-1",
			fingerprint: "fp3",
			point: "post-work",
			task: "测试异步等待",
			conclusionSummary: "结论3",
			question: "Q3?",
			timeoutSeconds: 10,
		});
		setTimeout(async () => {
			await pausePendingAsk(dataPath, "req-wait-1");
			await decidePendingAsk(dataPath, "req-wait-1", "skip");
		}, 120);
		const waited = await waitPendingAsk(dataPath, "req-wait-1", { pollMs: 30, maxWaitMs: 5000 });
		assert.equal(waited.status, "answered");
		assert.equal(waited.decision, "skip");

		// 4) markPendingAskCardShown 仅首次展示对齐完整倒计时，第二次不续命
		const r4 = await createPendingAsk(dataPath, {
			requestId: "req-shown-1",
			fingerprint: "fp4",
			point: "post-work",
			task: "测试首次展示重置倒计时",
			conclusionSummary: "结论4",
			question: "Q4?",
			timeoutSeconds: 30,
		});
		assert.equal(r4.cardShownAt, null);
		await new Promise((resolve) => setTimeout(resolve, 40));
		const shown1 = await markPendingAskCardShown(dataPath, "req-shown-1");
		assert.equal(typeof shown1.cardShownAt, "number");
		assert.ok(shown1.expiresAt >= r4.expiresAt, "首次展示应对齐最新完整倒计时截止时间");
		await new Promise((resolve) => setTimeout(resolve, 40));
		const shown2 = await markPendingAskCardShown(dataPath, "req-shown-1");
		assert.equal(shown2.cardShownAt, shown1.cardShownAt, "重复读取卡片不得二次续命");
		assert.equal(shown2.expiresAt, shown1.expiresAt, "重复读取卡片不得推迟 expiresAt");
	} finally {
		await rm(sandbox, { recursive: true, force: true });
	}
});

test("Antigravity 接缝与 executeReviewAsk：开启倒计时返回 MCP App async_card 并支持点击/超时回读", async () => {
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

		// 1) 首次调用生成 async_card，不走阻塞的 ask_question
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
		assert.equal(saved.status, "counting");

		// 2) 用户点击暂停后点「直接推进」
		await pausePendingAsk(dataPath, r1.request_id);
		await decidePendingAsk(dataPath, r1.request_id, "skip");

		const second = await executeReviewAsk(
			{
				point: "post-work",
				task: "测试异步卡片",
				conclusion_summary: "完成修改并验证通过",
				request_id: r1.request_id,
			},
			exec,
			deps,
		);
		assert.equal(second.outcome, "completed");
		assert.equal(second.result.decision, "skip");

		// 3) 另一张卡片超时未点 -> 返回 timed_out: true, decision: null
		const third = await executeReviewAsk(
			{ point: "post-work", task: "测试卡片超时", conclusion_summary: "第二项结论" },
			exec,
			deps,
		);
		const reqTimeoutId = third.result.request_id;
		await timeoutPendingAsk(dataPath, reqTimeoutId);
		const afterTimeout = await executeReviewAsk(
			{
				point: "post-work",
				task: "测试卡片超时",
				conclusion_summary: "第二项结论",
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
