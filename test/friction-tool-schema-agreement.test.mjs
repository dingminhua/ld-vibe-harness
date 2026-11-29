import test from "node:test";
import assert from "node:assert/strict";
import { registerFrictionChildSurface } from "../lib/friction-tools.js";
import { createDataPathResolver } from "../lib/data-paths.js";

test("friction 工具 schema 兼容 Codex：ldvh_friction_record_observation 使用 defineTool 且无顶层 title 关键字冲突", () => {
  const dataPath = createDataPathResolver(process.env.TMPDIR || process.cwd());
  const tools = new Map();
  const ctx = {
    tools: {
      register(descriptor) {
        tools.set(descriptor.name, descriptor);
        return () => {};
      },
    },
  };
  registerFrictionChildSurface(ctx, {
    dataPath,
    workspaceRoot: process.cwd(),
    getSettings: () => ({}),
  });
  const tool = tools.get("ldvh_friction_record_observation");
  assert.ok(tool, "应注册 ldvh_friction_record_observation");
  assert.equal(tool.inputJsonSchema?.type, "object");
  assert.ok(tool.inputJsonSchema?.properties?.title, "应包含 properties.title");
  assert.equal("title" in (tool.inputJsonSchema ?? {}), false, "JSON Schema 顶层不得误带 title");
});
