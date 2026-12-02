import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  currentRouteValues,
  currentRouteValuesFromShellEnvironment,
  getActiveHost,
  isDshHost,
  isDshShellHost,
  setActiveHost,
} from "../lib/session-signature.js";

const DSH_KEYS = ["DSH_HOME", "DSH_SESSION_ID", "DSH_SESSION_JSONL", "DSH_SHELL"];

async function withEnv(overrides, fn) {
  const saved = {};
  for (const key of [...DSH_KEYS, "LDVH_HOST", "LDVH_MODEL_NAME", "LDVH_PROVIDER", "LDVH_ACTIVE_GIT_SESSION", "CODEX_THREAD_ID", "CODEX_SESSION_ID"]) {
    saved[key] = process.env[key];
    if (process.env[key] !== undefined) delete process.env[key];
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) continue;
    process.env[key] = value;
  }
  const prevHost = getActiveHost();
  try {
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    setActiveHost(prevHost);
  }
}

async function dshSessionEnv({ provider = "dsh-opencode-go", model = "hy4-flash-free" } = {}) {
  const home = await mkdtemp(join(tmpdir(), "ldvh-dsh-sig-"));
  const sessionId = "session-dsh-test";
  const dir = join(home, "sessions", "enc-cwd", sessionId);
  const { mkdir } = await import("node:fs/promises");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "session.v4.jsonl.zstd"), [
    JSON.stringify({ type: "session", id: sessionId }),
    JSON.stringify({ type: "model/selection", data: { provider: "should-be-ignored", model: "stale" } }),
    JSON.stringify({ type: "request/context", data: { provider, model }, seq: 42 }),
  ].join("\n"), "utf8");
  return { DSH_HOME: home, DSH_SESSION_ID: sessionId };
}

test("宿主判断：宿主进程只认显式声明，独立进程才认 DSH_* 环境信号", async () => {
  await withEnv({}, async () => {
    setActiveHost(null);
    assert.equal(isDshHost(), false, "无声明时为非 DSH");
    setActiveHost("dsh");
    assert.equal(isDshHost(), true, "适配层声明 dsh 后为 DSH");
    setActiveHost("antigravity");
    assert.equal(isDshHost(), false, "其它宿主声明不触发 DSH 通道");
  });
  await withEnv({ DSH_SHELL: "1" }, async () => {
    setActiveHost(null);
    assert.equal(isDshHost(), false, "宿主进程不认继承的 DSH_* 信号（防 MCP 工具面误判）");
    assert.equal(isDshShellHost(), true, "Git Hook 子进程由 DSH_SHELL 判定为 DSH");
  });
});

test("DSH 下 shell 通道不采用 Antigravity 的 LDVH_MODEL_NAME 兜底", async () => {
  const env = await dshSessionEnv();
  await withEnv({ ...env, LDVH_MODEL_NAME: "gemini-2.5-pro", DSH_SHELL: "1" }, async () => {
    const route = await currentRouteValuesFromShellEnvironment();
    assert.equal(route.ok, true);
    assert.equal(route.value.provider, "dsh-opencode-go");
    assert.equal(route.value.model, "hy4-flash-free");
    assert.equal(route.value.eventType, "request/context");
    assert.equal(route.value.seq, 42, "取会话日志中的最后一条路由事件");
  });
});

test("非 DSH 下仍保留 Antigravity 的 LDVH_MODEL_NAME 兜底", async () => {
  await withEnv({ LDVH_MODEL_NAME: "gemini-2.5-pro", LDVH_PROVIDER: "google" }, async () => {
    setActiveHost("antigravity");
    const route = await currentRouteValuesFromShellEnvironment();
    assert.equal(route.ok, true);
    assert.equal(route.value.provider, "google");
    assert.equal(route.value.model, "gemini-2.5-pro");
    assert.equal(route.value.eventType, "antigravity/env");
  });
});

test("DSH 下 host 通道不采用 agent.header.modelName 兜底，走 sessionPersistence", async () => {
  const env = await dshSessionEnv();
  await withEnv({ ...env, DSH_SHELL: "1" }, async () => {
    setActiveHost("dsh");
    let opened = 0;
    const sessionPersistence = {
      open: async (id) => {
        opened += 1;
        assert.equal(id, "session-dsh-test");
        return {
          read: async () => ({
            events: [
              { type: "session", id },
              { type: "request/context", data: { provider: "dsh-opencode-go", model: "host-channel" }, seq: 7 },
            ],
          }),
          close: async () => {},
        };
      },
    };
    const agent = { session: { header: { id: "session-dsh-test", modelName: "must-not-be-used" } } };
    const route = await currentRouteValues(sessionPersistence, agent);
    assert.equal(route.ok, true);
    assert.equal(opened, 1, "必须经 sessionPersistence 读会话记录");
    assert.equal(route.value.provider, "dsh-opencode-go");
    assert.equal(route.value.model, "host-channel");
  });
});

test("非 DSH 下 host 通道保留 header.modelName 直读兜底", async () => {
  await withEnv({}, async () => {
    setActiveHost("antigravity");
    const agent = { session: { header: { id: "s1", modelName: "gemini-4-hydrogen" } } };
    const route = await currentRouteValues(null, agent);
    assert.equal(route.ok, true);
    assert.equal(route.value.provider, "antigravity");
    assert.equal(route.value.model, "gemini-4-hydrogen");
    assert.equal(route.value.eventType, "antigravity/context");
  });
});
