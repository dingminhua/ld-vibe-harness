<p align="center">
  <img src="assets/ldvh-plugin-icon-128.png" width="88" alt="LDVH Icon" />
</p>

<h1 align="center">LDVH · LD Vibe Harness</h1>

<p align="center"><b>Persist goals, intents, norms, and pitfalls as Git-tracked structured facts, and constrain AI coding with path-bound reminders, Human Gates, and an auto-signed Chinese Git Gate.</b></p>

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
- **Coding out of control** — the AI writes and declares "done" itself; yesterday's pitfalls and tooling snags get stepped on again; key conventions get changed in passing.

LDVH puts a harness on the AI. Goals, ideas, norms, and lessons become **structured facts**, recalled automatically before each action. High-risk writes need a human's explicit approval, and a Git Gate checks commits mechanically.

## Supported hosts

| Host | Integration | Core tools | Hook injection | Human Gate | Experience agent | Embedded dashboard |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| Antigravity | `plugin.json` + `mcp_config.json` + `hooks.json` | ✅ | ✅ (direct & `call_mcp_tool`) | Hook-verified 2-option Human Gate (`ask_question` in main chat; text-confirmation fallback via `human_confirmed=true` in side/no-dialog chats) | ✅ | ✅ (local + remote self-contained MCP App) |
| Codex | Local plugin + `~/.codex/agents` | ✅ | ✅ (after hook trust review) | MCP approval + chat text confirmation `human_confirmed=true` / Web / CLI | ✅ (independent Codex agents) | browser |
| DSH | `adapters/dsh` + `lib/client.js` (Host and Client planes) | ✅ | — | Embedded interactive card (text-confirmation fallback via `human_confirmed=true` in side/no-dialog chats) | ✅ | ✅ (in-host settings page plus conversation and sidebar tabs) |

"—" means the host has no equivalent interface yet; that capability falls back to the model following the guidance in `skills/`. The fact store, tools and Git Gate are unaffected.

All hosts share one data directory, **`~/.ldvh`** by default, so a goal recorded in Antigravity is recalled in Codex or DSH too. Set `LDVH_DATA_DIR` to isolate.

## Core Pillars (LDVH 2.0)

Goal planning (`Goal`) · Intent Board (`active / parked / idea / done / dropped` + zero-gate inbox & cross-branch view) · Path-bound pitfall reminders & compact Norm directory (zero lexical bloat) · Background zero-context pitfall capture (`ldvh-experience-recorder`) & read-only adversarial review (`ldvh-reviewer`).

Two lines of defence: self-check → mechanical verification (CAS concurrency guard, post-write read-back, Git Gate; Human Gate grants survive failed validation retries until persisted).

## Quick start

Requires Node.js ≥ 22.15 (npm tarball already ships prebuilt `web/dist`, `web/api-js`, and `web/shared-js`; running from a git clone builds the dashboard first).

```bash
git clone https://github.com/dingminhua/ld-vibe-harness.git
cd ld-vibe-harness
npm install
(cd web && pnpm install && pnpm run build:dsh)             # build the dashboard (web/dist is not committed)

node cli/ldvh.mjs host list
node cli/ldvh.mjs host setup --host antigravity --apply   # -> ~/.gemini/config/plugins/ldvh & Git Gate runtime
node cli/ldvh.mjs host setup --host codex --plugin --apply # installs LDVH Local and the Codex agent profiles
dsh plugin --profile <profile> add .                       # DSH, from the repository root
```

Without `--apply`, `host setup` is a dry run.

In the Codex desktop app, open Settings → Hooks to review and trust the LDVH hooks. In the CLI, use `/hooks`.

Register a governed project (requires confirmation) or upgrade an existing 1.0 repository cleanly to 2.0:

```bash
node cli/ldvh.mjs governed-project install --project /abs/path/to/repo --id my-repo --human-confirmed
node cli/ldvh.mjs migrate --project /abs/path/to/repo --apply --archive-reports
```

### Cross-host review & diagnostics

- **11 model-visible core tools**: governance resolution/registration (`ldvh_resolve_governance_scope` / `ldvh_project_admin`), Goal / Intent / Norm / Pitfall reads and writes (`ldvh_goal_write`, `ldvh_intent_list/write`, `ldvh_norm_list/write`, `ldvh_pitfall_list/write`), experience arming (`ldvh_pitfall_arm_delegate`), and read-only Git diffs (`ldvh_git_diff_read`), plus `ldvh_open_dashboard` and app-only `ldvh_app_api_proxy` on Antigravity.
- `ldvh_pitfall_arm_delegate` accepts optional structured `evidence` (failure output, reproduction locator/steps, verification method/result) and hands it verbatim to the armed recorder, which also supports dead-path retirement.
- `node cli/ldvh.mjs host doctor --host antigravity --project .` inspects setup health read-only (also supports `codex` or `dsh`), and the Diagnostics page supports correlation lookups by session, turn, agent, fact, commit snapshot, or reviewed content.

## Web dashboard

- **Local, LAN & Remote**: The daemon listens on `0.0.0.0:3299` by default (random free port on conflict): `http://127.0.0.1:3299/ldvh/`. The Antigravity MCP App (`ui://ldvh/app.html`) is bundled as a self-contained single HTML file tunneling API calls via `ldvh_app_api_proxy`, so it works cleanly even on remote `antigravity.google.com`, with hot-reload and self-healing on sync/shutdown.
- **Pages**: Intent Board (active/parked/idea flows, local inbox promotion, cross-branch view), Goal & Norms, Pitfall Radar (`paths`/`symbols` bindings & hit stats), Directory, Changes & Commits (deleted-file diffs in working tree & history, Chinese commits & signature inspection), Diagnostics (unified ledger reading `~/.ldvh/ldvh/gate-events.jsonl` across MCP / Hook / CLI / Git Gate with correlation trace lookup), Settings (Experience Accumulation card, native OS folder picker, three-row vertical project cards), and a 5-chapter Help guide (`/help`).
- **Prebuilt API**: `pnpm run build:dsh` outputs precompiled `web/api-js` and `web/shared-js` for instant startup.

| Intent Board (Goal Anchor / Inbox / Active) | Pitfall Radar (Paths & Hit Stats) |
| :---: | :---: |
| ![Intent Board](docs/screenshots/01-focus.png) | ![Pitfall Radar](docs/screenshots/02-facts.png) |
| **Diagnostics & Multi-Channel Event Ledger** | **5-Chapter Interactive Help Guide** |
| ![Diagnostics](docs/screenshots/03-diagnostics.png) | ![Help Guide](docs/screenshots/04-help.png) |

## Controlled commits & automatic signing

- Exposes **11 model-visible core governance tools** covering governance, Goal / Intent / Norm / Pitfall, experience arming, and read-only Git diffs; Antigravity also provides `ldvh_open_dashboard` and app-only `ldvh_app_api_proxy`.
- Managed Git Hooks (`3.1.0`) handle **zero-friction signing and Chinese commit hygiene**:
  - `prepare-commit-msg` automatically injects authoritative `LDVH-Provider` / `LDVH-Model` trailers via `git interpret-trailers` when an active AI session shard exists, and cleans up the shard once `commit-msg` succeeds;
  - Every commit subject line (except Merge/Revert) must include Chinese text, with **no per-file boilerplate** on ordinary source commits; carrier integrity, `direction_key` uniqueness, and active AI signature checks run when `ldvh-base/` is staged.
- **Terminology**: the current model is one `Goal` singleton plus three directory-backed fact types under `ldvh-base/intents/`, `ldvh-base/norms/`, and `ldvh-base/pitfalls/`. Legacy `ldvh-base/reports/` is migration input only and is archived under `docs/archived-reports/` via `ldvh migrate`.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (Chinese) and [CHANGELOG.md](CHANGELOG.md).

## Development

```bash
npm run check   # runs lint + build:web + check:pii + test
npm run lint
npm test
```

## Privacy, Releasing & License

- **Privacy**: Local-first with zero telemetry — see [docs/PRIVACY.md](docs/PRIVACY.md).
- **Release Flow**: See [RELEASING.md](RELEASING.md) (Chinese).
- **License**: [MIT](LICENSE) (Copyright (c) 2026 LaoDing). Legacy code lives on `backup/main-legacy`.
