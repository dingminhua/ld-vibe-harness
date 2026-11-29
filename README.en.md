# LDVH · LD Vibe Harness

> **Align the vibe, coordinate the coding** — an open-source governance plugin for AI-assisted programming, across hosts.

Two chronic problems with AI coding:

- **Vibe drift** — over a long session, or a new one, the AI forgets the project's goals, agreed rules and open ideas, and starts coding on a hunch.
- **Coding out of control** — the AI writes and declares "done" itself; yesterday's pitfalls get stepped on again; recurring blockers go unrecorded; key conventions get changed in passing.

LDVH puts a harness on the AI. Goals, ideas, norms, lessons and frictions become **structured facts**, recalled automatically before each action. High-risk writes need a human's explicit approval, and a Git Gate checks commits mechanically.

## Supported hosts

| Host | Integration | MCP tools | Hook injection | Sub-agent review | Embedded dashboard |
| :--- | :--- | :---: | :---: | :---: | :---: |
| Antigravity | `plugin.json` + `mcp_config.json` + `hooks.json` | ✅ | ✅ | ✅ | ✅ |
| Codex | `.codex-plugin/plugin.json` + `.mcp.json` | ✅ | — | — | browser |
| DSH | `adapters/dsh` (Cordis plugin) | ✅ | — | ✅ | ✅ |
| Claude Code | `.claude-plugin/plugin.json` (reserved) | ✅ | — | — | browser |

"—" means the host has no equivalent interface yet; that capability falls back to the model following the guidance in `skills/`. The fact store, tools and Git Gate are unaffected.

All hosts share one data directory, **`~/.ldvh`** by default, so a goal recorded in Antigravity is recalled in Codex or DSH too. Set `LDVH_DATA_DIR` to isolate.

## Seven business systems

Goal planning · Intent capture · Dual-source recall · Gate consultation (pre-action review, post-work review, internal lookup before asking to search the web) · Research absorption · Experience accumulation · Friction write-off.

Four lines of defence: self-check → mechanical verification (controlled writes, read-back, Git Gate) → optional agent review → optional agent re-check.

## Quick start

Requires Node.js ≥ 22.15.

```bash
git clone https://github.com/dingminhua/ld-vibe-harness.git
cd ld-vibe-harness
npm install
(cd web && pnpm install && pnpm run build:dsh)             # build the dashboard (web/dist is not committed)

node cli/ldvh.mjs host list
node cli/ldvh.mjs host setup --host antigravity --apply   # -> ~/.gemini/config/plugins/ldvh
node cli/ldvh.mjs host setup --host codex --apply         # -> ~/.codex/config.toml + skills
dsh plugin --profile <profile> add ./adapters/dsh         # DSH
```

Without `--apply`, `host setup` is a dry run.

## Web dashboard

The dashboard listens on `0.0.0.0:3299` by default (random free port on conflict): `http://127.0.0.1:3299/ldvh/`, reachable from the LAN as well.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (Chinese) and [CHANGELOG.md](CHANGELOG.md). Legacy code lives on the `backup/main-legacy` branch.

## Development

```bash
npm run lint
npm test
```

MIT licensed.
