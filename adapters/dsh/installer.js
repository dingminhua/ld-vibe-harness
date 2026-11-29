import { join, resolve } from "node:path";
import { pathKind, readJsonIfExists } from "../_fs.js";

export const host = "dsh";
export const displayName = "DSH";
export const manifestPaths = Object.freeze(["adapters/dsh/package.json", "adapters/dsh/cordis.patch.yml", "adapters/dsh/index.js"]);
export const capabilities = Object.freeze({
  mcp: false,
  hooks: false,
  subagents: true,
  embeddedUi: true,
  webDashboard: true,
  gitGate: true,
});

export async function inspect({ repoRoot } = {}) {
  const root = resolve(repoRoot);
  const present = {};
  for (const rel of manifestPaths) present[rel] = (await pathKind(join(root, rel))) === "file";
  const dist = (await pathKind(join(root, "web", "dist", "index.html"))) === "file";
  const pkg = await readJsonIfExists(join(root, "adapters", "dsh", "package.json"));
  const missing = Object.entries(present).filter(([, ok]) => !ok).map(([rel]) => rel);
  if (!dist) missing.push("web/dist/index.html");
  return {
    host,
    adapterVersion: pkg?.version ?? null,
    manifests: present,
    webDistBuilt: dist,
    missing,
    ready: missing.length === 0,
  };
}

export async function install({ repoRoot, apply = false } = {}) {
  const state = await inspect({ repoRoot });
  const adapterDir = join(resolve(repoRoot), "adapters", "dsh");
  return {
    ok: state.ready,
    host,
    applied: false,
    state,
    command: `dsh plugin --profile <profile> add "${adapterDir}"`,
    note: apply === true
      ? "DSH 的插件由其自身的 plugin 命令登记，这里不代写 profile；请执行上面的命令"
      : "仅为演练；DSH 插件需用上面的命令登记",
  };
}

export function describeSetup({ repoRoot } = {}) {
  const adapterDir = join(resolve(repoRoot ?? "."), "adapters", "dsh");
  return [
    "DSH 接入：",
    "1. 先在仓库根执行 pnpm 构建看板：cd web && pnpm run build:dsh。",
    `2. 执行 dsh plugin --profile <profile> add "${adapterDir}"。`,
    "3. 重启 DSH，访问宿主 webServer 下的 /ldvh/。数据目录与其他宿主共享 ~/.ldvh。",
  ].join("\n");
}

export default { host, displayName, manifestPaths, capabilities, inspect, install, describeSetup };
