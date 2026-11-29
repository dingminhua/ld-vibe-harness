import { runHook } from "./_client.mjs";

await runHook("pre-tool-use", "handlePreToolUse", { decision: "allow" });
