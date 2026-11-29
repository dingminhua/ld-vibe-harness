import { runHook } from "./_client.mjs";

await runHook("stop", "handleStop", { decision: "allow" });
