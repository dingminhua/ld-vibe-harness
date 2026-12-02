import { execFile } from "node:child_process";
import { cp, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { writeFileAtomic } from "../../lib/atomic-write.js";
import { pathKind } from "../_fs.js";
import { prepareAgentProfiles, syncAgentProfiles } from "./agent-profiles.js";

const run = promisify(execFile);
const MARKETPLACE = "ldvh-local";
const PLUGIN_ID = "ldvh@" + MARKETPLACE;
const SOURCE_PATH = "./plugins/ldvh-codex";

async function copyPath(root, target, relative) {
  await mkdir(dirname(join(target, relative)), { recursive: true });
  await cp(join(root, relative), join(target, relative), { recursive: true });
}

function writeJson(path, value) {
  return writeFileAtomic(path, JSON.stringify(value, null, 2) + "\n");
}

function codex(home, args) {
  return run(process.platform === "win32" ? "codex.exe" : "codex", args, {
    encoding: "utf8", windowsHide: true, timeout: 45000,
    env: { ...process.env, CODEX_HOME: home },
  });
}

async function existingDirectServer(home) {
  try {
    const { stdout } = await codex(home, ["mcp", "get", "ldvh", "--json"]);
    const transport = JSON.parse(stdout).transport;
    const entry = transport?.args?.[0];
    if (typeof entry === "string" && /[\\/]server[\\/]mcp-server\.js$/.test(entry)) {
      const source = JSON.parse(await readFile(join(dirname(entry), "..", "package.json"), "utf8"));
      if (source.name === "ld-vibe-harness") return true;
    }
  } catch {
    // An unrecognized server can shadow the plugin. Only migrate the known LDVH entry.
  }
  throw new Error("A different direct MCP server already uses the name ldvh in this Codex profile.");
}

export async function installCodexPlugin({ repoRoot, home, apply, directConfigured }) {
  const marketplace = join(home, "plugins", "ldvh-local-marketplace");
  const target = join(marketplace, SOURCE_PATH);
  const index = join(marketplace, ".agents", "plugins", "marketplace.json");
  const profiles = await prepareAgentProfiles(repoRoot, home);
  const plan = { marketplace, pluginId: PLUGIN_ID, source: repoRoot, syncAgents: profiles.map((p) => p.name) };
  if (!apply) return { ok: true, host: "codex", applied: false, plan };
  if (directConfigured) await existingDirectServer(home);

  const prior = await readFile(index, "utf8").catch((error) => {
    if (error?.code === "ENOENT") return null;
    throw error;
  });
  const catalog = prior === null
    ? { name: MARKETPLACE, interface: { displayName: "LDVH Local" }, plugins: [] }
    : JSON.parse(prior);
  if (catalog.name !== MARKETPLACE || !Array.isArray(catalog.plugins)) {
    throw new Error("Unexpected marketplace configuration at " + index);
  }
  const current = catalog.plugins.find((plugin) => plugin.name === "ldvh");
  if (current && ![SOURCE_PATH, "./plugins/ldvh"].includes(current.source?.path)) {
    throw new Error("LDVH already points to a different local plugin source at " + index);
  }
  if (await pathKind(target) === "symlink") throw new Error("LDVH plugin staging directory is a symbolic link: " + target);

  for (const item of [".codex-plugin/plugin.json", "hooks/codex.json", "skills", "assets", "docs/screenshots"]) {
    if (await pathKind(join(repoRoot, item)) !== "missing") await copyPath(repoRoot, target, item);
  }
  // This Codex loader doesn't substitute PLUGIN_ROOT for MCP. Generate an
  // absolute runtime entry, while keeping the installed hook and UI manifests.
  const mcp = JSON.parse(await readFile(join(repoRoot, ".mcp.json"), "utf8"));
  mcp.mcpServers.ldvh.command = process.execPath;
  mcp.mcpServers.ldvh.args = [join(repoRoot, "server", "mcp-server.js")];
  mcp.mcpServers.ldvh.env.CODEX_HOME = home;
  await writeJson(join(target, ".mcp.json"), mcp);
  const entry = pathToFileURL(join(repoRoot, "hooks", "codex.mjs"));
  await writeFileAtomic(join(target, "hooks", "codex.mjs"),
    "export { runCodexHook } from " + JSON.stringify(entry.href) + ";\n");
  const plugin = {
    ...(current ?? { name: "ldvh", category: "Engineering", policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" } }),
    source: { source: "local", path: SOURCE_PATH },
  };
  catalog.plugins = [...catalog.plugins.filter((item) => item.name !== "ldvh"), plugin];
  await writeJson(index, catalog);
  try {
    await codex(home, ["plugin", "marketplace", "add", marketplace, "--json"]);
    const result = await codex(home, ["plugin", "add", PLUGIN_ID, "--json"]);
    const installed = JSON.parse(result.stdout);
    if (installed.pluginId !== PLUGIN_ID || typeof installed.installedPath !== "string") {
      throw new Error("Codex did not report an installed path for " + PLUGIN_ID);
    }
    await syncAgentProfiles(profiles);
    if (directConfigured) await codex(home, ["mcp", "remove", "ldvh"]);
    return { ok: true, host: "codex", applied: true, plan, installed };
  } catch (error) {
    if (prior !== null) await writeFileAtomic(index, prior);
    throw error;
  }
}
