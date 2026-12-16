import { readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parse } from "yaml";
import { CODEX_LDVH_AGENTS, CODEX_REVIEWER_AGENT } from "../../lib/codex-agent-roles.js";
import { writeFileAtomic } from "../../lib/atomic-write.js";
import { pathKind } from "../_fs.js";

const COMMENT = "# Managed by LDVH";
const OBSOLETE_CODEX_AGENTS = Object.freeze(["ldvh-pre-action-reviewer", "ldvh-researcher", "ldvh-post-work-reviewer"]);

export async function prepareAgentProfiles(repoRoot, home) {
  const profiles = [];
  for (const name of CODEX_LDVH_AGENTS) {
    const markdown = await readFile(join(repoRoot, "agents", name + ".md"), "utf8");
    const header = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
    const metadata = header ? parse(header[1]) : null;
    if (metadata?.name !== name || typeof metadata.description !== "string") {
      throw new Error("Invalid LDVH agent profile: " + name);
    }
    const target = join(home, "agents", name + ".toml");
    const kind = await pathKind(target);
    const previous = kind === "file" ? await readFile(target, "utf8") : "";
    if ((kind !== "missing" && kind !== "file") || (kind === "file" && previous.split(/\r?\n/, 1)[0] !== COMMENT)) {
      throw new Error("Existing Codex agent profile is not managed by LDVH: " + target);
    }
    const instructions = markdown.slice(header[0].length).trim();
    const lines = [
      COMMENT,
      "name = " + JSON.stringify(name),
      "description = " + JSON.stringify(metadata.description),
    ];
    if (name === CODEX_REVIEWER_AGENT) {
      lines.push("sandbox_mode = " + JSON.stringify("read-only"));
    }
    lines.push("developer_instructions = " + JSON.stringify(instructions), "");
    const text = lines.join("\n");
    profiles.push({ name, target, text, changed: text !== previous });
  }
  return profiles;
}

export async function syncAgentProfiles(profiles) {
  for (const profile of profiles) {
    if (profile.changed) await writeFileAtomic(profile.target, profile.text);
  }
  if (profiles.length > 0) {
    const agentsDir = dirname(profiles[0].target);
    for (const name of OBSOLETE_CODEX_AGENTS) {
      const target = join(agentsDir, `${name}.toml`);
      if ((await pathKind(target)) !== "file") continue;
      const existing = await readFile(target, "utf8").catch(() => "");
      if (existing.split(/\r?\n/, 1)[0] === COMMENT) {
        await rm(target, { force: true });
      }
    }
  }
}
