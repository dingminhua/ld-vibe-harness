<p align="center">
  <img src="assets/ldvh-plugin-icon-128.png" width="88" alt="LDVH Icon" />
</p>

<h1 align="center">LDVH · LD Vibe Harness</h1>

<p align="center"><b>Persist goals, norms, intents, and pitfalls as Git-tracked structured facts, and constrain AI coding with lightweight index recall, Human Gates, and a Git Gate.</b></p>

<p align="center">
  <a href="README.md">简体中文</a> ·
  <a href="#supported-hosts">Supported Hosts</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#web-dashboard">Web Dashboard</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="RELEASING.md">Releasing</a> ·
  <a href="https://github.com/dingminhua/ld-vibe-harness/issues">Issues</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/ld-vibe-harness"><img src="https://img.shields.io/npm/v/ld-vibe-harness?style=flat-square&label=npm&color=cb3837" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/ld-vibe-harness"><img src="https://img.shields.io/npm/d18m/ld-vibe-harness?style=flat-square&label=downloads&color=cb3837" alt="npm downloads"></a>
  <a href="https://github.com/dingminhua/ld-vibe-harness/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/dingminhua/ld-vibe-harness/ci.yml?branch=main&style=flat-square&label=tests" alt="test status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/dingminhua/ld-vibe-harness?style=flat-square" alt="MIT license"></a>
  <a href="https://github.com/dingminhua/ld-vibe-harness/stargazers"><img src="https://img.shields.io/github/stars/dingminhua/ld-vibe-harness?style=flat-square" alt="GitHub stars"></a>
</p>

**LD Vibe Harness** (**LDVH**) is an exploration by LaoDing grounded in long-term AI-assisted software development. It provides clear boundaries, reliable grounds, and reusable experience, rules, and capabilities for Humans and AI working together on long-running projects—keeping work continuous and helping projects grow steadily more stable, controllable, and efficient through real accumulation.

Two chronic problems with AI coding:

- **Vibe drift** — over a long session, or a new one, the AI forgets the project's goals, agreed rules and open ideas, and starts coding on a hunch.
- **Coding out of control** — the AI writes and declares "done" itself; yesterday's pitfalls get stepped on again; recurring blockers go unrecorded; key conventions get changed in passing.

LDVH puts a harness on the AI. Goals, ideas, norms, lessons and frictions become **structured facts**, recalled automatically before each action. High-risk writes need a human's explicit approval, and a Git Gate checks commits mechanically.

## Supported hosts

| Host | Integration | MCP tools | Hook injection | Human Gate | Sub-agent review | Embedded dashboard |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| Antigravity | `plugin.json` + `mcp_config.json` + `hooks.json` | ✅ | ✅ (direct & `call_mcp_tool`) | Hook `force_ask` | ✅ | ✅ (local + remote self-contained MCP App) |
| Codex | `.codex-plugin/plugin.json` + `.mcp.json` | ✅ | — | `human_confirmed` / Web / CLI | — | browser |
| DSH | `adapters/dsh` (Cordis plugin) | ✅ | — | Embedded UI | ✅ | ✅ |
| Claude Code | `.claude-plugin/plugin.json` (reserved) | ✅ | — | `human_confirmed` / Web / CLI | — | browser |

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

- **Local, LAN & Remote**: The daemon listens on `0.0.0.0:3299` by default (random free port on conflict): `http://127.0.0.1:3299/ldvh/`. The Antigravity MCP App (`ui://ldvh/app.html`) is bundled as a self-contained single HTML file tunneling API calls via `ldvh_app_api_proxy`, so it works cleanly even on remote `antigravity.google.com`.
- **Pages**: Focus (project/branch switcher), 7 fact-type views, Directory, Changes, Commits, Diagnostics (`~/.ldvh/ldvh/gate-events.jsonl` & friction counters), Settings (native OS folder picker & review/assist toggles), and a redesigned 5-chapter Help guide (`/help`).
- **Prebuilt API**: `pnpm run build:dsh` outputs precompiled `web/api-js` and `web/shared-js` for instant startup.

| Focus Overview (Goal / Milestones / Recent Activity) | Structured Facts Board (7 Fact Types) |
| :---: | :---: |
| ![Focus Overview](docs/screenshots/01-focus.png) | ![Structured Facts Board](docs/screenshots/02-facts.png) |
| **Diagnostics & Gate Events** | **5-Chapter Interactive Help Guide** |
| ![Diagnostics](docs/screenshots/03-diagnostics.png) | ![Help Guide](docs/screenshots/04-help.png) |

## Controlled commits & unified signing

- Exposes **34 model-visible MCP tools** (including read-only `ldvh_session_signature`) plus app-only `ldvh_app_api_proxy`. Runtime recall uses bundled `plugin-specs/*.yaml` (`specs/` stays in the git repo only and is excluded from the npm tarball).
- In governed repos, AI-initiated commits query `ldvh_session_signature` and attach `LDVH-Provider` / `LDVH-Model` trailers, while Git Gate only enforces strict checks when `ldvh-base/`, `specs/`, or `plugin-specs/` are staged (leaving manual human commits and `git merge` unhindered).
- **Terminology**: v2 standardized `Intent` (replacing `Spark`) and `Milestone` (replacing `SubGoal`); see the Help page's Verify & FAQ chapter for legacy repo migration steps.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (Chinese) and [CHANGELOG.md](CHANGELOG.md). Legacy code lives on the `backup/main-legacy` branch.

## Development

```bash
npm run lint
npm test
```

## Privacy, Releasing & License

- **Privacy**: Local-first with zero telemetry — see [docs/PRIVACY.md](docs/PRIVACY.md).
- **Release Flow**: See [RELEASING.md](RELEASING.md) (Chinese).
- **License**: [MIT](LICENSE) (Copyright (c) 2026 LaoDing). Legacy code lives on `backup/main-legacy`.
