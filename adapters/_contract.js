import antigravity from "./antigravity/installer.js";
import codex from "./codex/installer.js";
import dsh from "./dsh/installer.js";

/**
 * 宿主适配器契约：新增宿主只需实现这几个字段并登记到 ADAPTERS。
 */
export const SUPPORTED_HOSTS = Object.freeze(["antigravity", "codex", "dsh"]);

const ADAPTERS = Object.freeze({ antigravity, codex, dsh });

const REQUIRED_CAPABILITIES = Object.freeze(["mcp", "hooks", "subagents", "embeddedUi", "webDashboard", "gitGate"]);

export function validateAdapterContract(adapter) {
  const problems = [];
  if (adapter === null || typeof adapter !== "object") return { ok: false, problems: ["适配器不是对象"] };
  if (typeof adapter.host !== "string" || adapter.host.length === 0) problems.push("缺少 host");
  if (typeof adapter.displayName !== "string" || adapter.displayName.length === 0) problems.push("缺少 displayName");
  if (!Array.isArray(adapter.manifestPaths) || adapter.manifestPaths.length === 0) problems.push("manifestPaths 须为非空数组");
  if (adapter.capabilities === null || typeof adapter.capabilities !== "object") {
    problems.push("缺少 capabilities");
  } else {
    for (const key of REQUIRED_CAPABILITIES) {
      if (typeof adapter.capabilities[key] !== "boolean") problems.push(`capabilities.${key} 须为布尔值`);
    }
  }
  for (const fn of ["inspect", "install", "describeSetup"]) {
    if (typeof adapter[fn] !== "function") problems.push(`缺少方法 ${fn}`);
  }
  return { ok: problems.length === 0, problems };
}

export function getHostAdapter(host) {
  return Object.prototype.hasOwnProperty.call(ADAPTERS, host) ? ADAPTERS[host] : null;
}

export function listHostAdapters() {
  return SUPPORTED_HOSTS.map((host) => ADAPTERS[host]);
}
