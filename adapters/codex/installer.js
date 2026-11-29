import { cp, mkdir, readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { writeFileAtomic } from "../../lib/atomic-write.js";
import { pathKind } from "../_fs.js";

export const host = "codex";
export const displayName = "Codex";
export const manifestPaths = Object.freeze([".codex-plugin/plugin.json", ".mcp.json", "skills/"]);
export const capabilities = Object.freeze({
  mcp: true,
  hooks: false,
  subagents: false,
  embeddedUi: false,
  webDashboard: true,
  gitGate: true,
});

const SERVER_NAME = "ldvh";

export function defaultCodexHome() {
  return join(homedir(), ".codex");
}

function slash(path) {
  return resolve(path).replace(/\\/g, "/");
}

/** 生成可直接追加到 config.toml 的 MCP 段，路径一律用绝对路径。 */
export function renderMcpToml({ repoRoot, serverName = SERVER_NAME } = {}) {
  const root = slash(repoRoot);
  return [
    `[mcp_servers.${serverName}]`,
    `command = "node"`,
    `args = ["${root}/server/mcp-server.js"]`,
    ``,
    `[mcp_servers.${serverName}.env]`,
    `PLUGIN_ROOT = "${root}"`,
    ``,
  ].join("\n");
}

async function readConfig(codexHome) {
  try {
    return await readFile(join(codexHome, "config.toml"), "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return "";
    throw error;
  }
}

function hasServer(text, serverName) {
  const escaped = serverName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^\\s*\\[mcp_servers\\.${escaped}\\]\\s*$`, "m").test(text);
}

async function listSkills(repoRoot) {
  const entries = await readdir(join(resolve(repoRoot), "skills"), { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory() && entry.name.startsWith("ldvh-")).map((entry) => entry.name);
}

export async function inspect({ repoRoot, codexHome = defaultCodexHome(), serverName = SERVER_NAME } = {}) {
  const home = resolve(codexHome);
  const config = await readConfig(home);
  const skills = await listSkills(repoRoot);
  const synced = [];
  const missing = [];
  for (const name of skills) {
    if (await pathKind(join(home, "skills", name, "SKILL.md")) === "file") synced.push(name);
    else missing.push(name);
  }
  return {
    host,
    codexHome: home,
    configExists: await pathKind(join(home, "config.toml")) === "file",
    mcpConfigured: hasServer(config, serverName),
    skillsSynced: synced,
    skillsMissing: missing,
  };
}

export async function install({ repoRoot, codexHome = defaultCodexHome(), apply = false, serverName = SERVER_NAME } = {}) {
  const home = resolve(codexHome);
  const tomlSnippet = renderMcpToml({ repoRoot, serverName });
  const skills = await listSkills(repoRoot);
  const state = await inspect({ repoRoot, codexHome: home, serverName });
  const plan = {
    appendMcpSection: !state.mcpConfigured,
    syncSkills: skills,
    configPath: join(home, "config.toml"),
  };
  if (apply !== true) {
    return { ok: true, host, applied: false, plan, tomlSnippet, note: "仅为演练；加 --apply 才会写入" };
  }
  await mkdir(home, { recursive: true });
  let appended = false;
  if (!state.mcpConfigured) {
    const current = await readConfig(home);
    const separator = current.length === 0 || current.endsWith("\n\n") ? "" : (current.endsWith("\n") ? "\n" : "\n\n");
    await writeFileAtomic(join(home, "config.toml"), `${current}${separator}${tomlSnippet}`, { mode: 0o600, dirMode: 0o700 });
    appended = true;
  }
  for (const name of skills) {
    await cp(join(resolve(repoRoot), "skills", name), join(home, "skills", name), { recursive: true, force: true });
  }
  const after = await inspect({ repoRoot, codexHome: home, serverName });
  return {
    ok: after.mcpConfigured && after.skillsMissing.length === 0,
    host,
    applied: true,
    alreadyConfigured: !appended,
    state: after,
  };
}

export function describeSetup({ repoRoot } = {}) {
  const cli = join(resolve(repoRoot ?? "."), "cli", "ldvh.mjs");
  return [
    "Codex 接入（二选一）：",
    `A. 直连：node "${cli}" host setup --host codex --apply，写入 ~/.codex/config.toml 的 [mcp_servers.ldvh] 并同步 skills。`,
    "B. 插件：把本仓库作为 Codex 插件目录安装，清单见 .codex-plugin/plugin.json 与 .mcp.json。",
    "Codex 暂无等价的 Hook 与子代理接口，三把关退化为按 skills 指引由主控自觉调用；工具、事实源与 Git Gate 不受影响。",
  ].join("\n");
}

export default { host, displayName, manifestPaths, capabilities, inspect, install, describeSetup };
