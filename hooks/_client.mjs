import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createDataPathResolver } from "../lib/data-paths.js";
import { computePluginCodeFingerprint } from "../server/local-daemon.js";
import { createHookEngine } from "./hook-engine.js";

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DAEMON_TIMEOUT_MS = 2500;

async function readStdinJson() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

async function tryCallDaemon(dataPath, route, payload) {
  const runtimeFile = dataPath("ldvh", "runtime.json");
  let runtime;
  try {
    runtime = JSON.parse(await readFile(runtimeFile, "utf8"));
  } catch {
    return null;
  }
  if (!runtime || typeof runtime.port !== "number" || typeof runtime.token !== "string") {
    return null;
  }
  const host = typeof runtime.host === "string" && runtime.host.length > 0 ? runtime.host : "127.0.0.1";
  const localFingerprint = computePluginCodeFingerprint(REPO_ROOT);
  if (runtime.codeFingerprint !== localFingerprint) {
    try {
      const shutdownController = new AbortController();
      const shutdownTimer = setTimeout(() => shutdownController.abort(), 800);
      await fetch(`http://${host}:${runtime.port}/admin/shutdown`, {
        method: "POST",
        headers: { "x-ldvh-token": runtime.token },
        signal: shutdownController.signal,
      }).catch(() => {});
      clearTimeout(shutdownTimer);
    } catch {
      // 忽略关闭旧 daemon 时的连接错误
    }
    return null;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DAEMON_TIMEOUT_MS);
  try {
    const res = await fetch(`http://${host}:${runtime.port}/hooks/${route}`, {
      method: "POST",
      headers: {
        "content-type": "application/json; charset=utf-8",
        "x-ldvh-token": runtime.token,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 通用 Hook 入口执行器：优先请求常驻回环服务，不可达时回退为本地冷启动执行。
 */
export async function runHook(route, methodName, fallbackResult = {}) {
  const dataPath = createDataPathResolver();
  const payload = await readStdinJson();
  let output = await tryCallDaemon(dataPath, route, payload);
  if (output === null) {
    try {
      const engine = createHookEngine({ dataPath });
      output = await engine[methodName](payload);
    } catch {
      output = fallbackResult;
    }
  }
  process.stdout.write(`${JSON.stringify(output ?? fallbackResult)}\n`);
}
