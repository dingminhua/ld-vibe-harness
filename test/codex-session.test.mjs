import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { codexRouteFromShell, codexSessionForMcp, readCodexSession } from "../lib/codex-session.js";
import { currentRouteValues } from "../lib/session-signature.js";
import { withTemp } from "./helpers.mjs";

const ID = "d9f9b2da-fbcd-4976-9519-91b9d00a6c40";
const OLD = "803844b9-69a6-4d1c-90a6-16c07bd4a5f4";
const NEW = "7e899409-5246-4b42-b4f1-8c49f201e2bb";

async function fixture(root) {
  const home = join(root, "codex");
  const nested = join(root, "workspace", "src");
  const other = join(root, "other");
  const directory = join(home, "sessions", "2026", "12", "02");
  await Promise.all([mkdir(directory, { recursive: true }), mkdir(nested, { recursive: true }), mkdir(other)]);
  const events = [
    { type: "session_meta", payload: { id: ID, model_provider: "openai", cwd: nested } },
    { type: "turn_context", payload: { turn_id: OLD, model: "old-model", cwd: nested } },
    { type: "turn_context", payload: { turn_id: NEW, model: "new-model", model_provider: "new-provider", cwd: nested } },
  ];
  await writeFile(join(directory, "rollout-2026-12-02T01-00-00-" + ID + ".jsonl"),
    events.map((event) => JSON.stringify(event)).join("\n") + "\n");
  return { home, nested, other };
}

test("Codex signs the actual MCP turn, and the shell follows the latest Codex route", async () => {
  await withTemp("ldvh-codex-route-", async (root) => {
    const { home } = await fixture(root);
    const old = await codexSessionForMcp({ threadId: ID, "x-codex-turn-metadata": {
      thread_id: ID, turn_id: OLD, model: "old-model",
    } }, { home });
    assert.deepEqual(old.value.route, { provider: "openai", model: "old-model", eventType: "codex/turn_context" });
    const shell = await codexRouteFromShell({
      cwd: join(root, "workspace"),
      env: { CODEX_HOME: home, CODEX_THREAD_ID: ID, CODEX_SESSION_ID: OLD },
    });
    assert.deepEqual(shell.value, { provider: "new-provider", model: "new-model", eventType: "codex/turn_context" });
  });
});

test("missing or mismatched Codex provenance fails closed without falling back to Antigravity", async () => {
  await withTemp("ldvh-codex-unverified-", async (root) => {
    const { home, other } = await fixture(root);
    assert.equal((await readCodexSession({ id: ID, turnId: "new-but-not-persisted", home })).ok, false);
    assert.equal((await codexSessionForMcp({ threadId: ID, "x-codex-turn-metadata": {
      thread_id: ID, turn_id: NEW, model: "forged",
    } }, { home })).ok, false);
    const shell = await codexRouteFromShell({ cwd: other, env: { CODEX_HOME: home, CODEX_THREAD_ID: ID } });
    assert.equal(shell.ok, false);
    assert.match(shell.reason, /does not belong/);
    const route = await currentRouteValues(null, { session: { header: { host: "codex", modelName: "auto" } } });
    assert.equal(route.ok, false);
  });
});
