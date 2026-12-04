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
- **Coding out of control** — the AI writes and declares "done" itself; yesterday's pitfalls and tooling snags get stepped on again; key conventions get changed in passing.

LDVH puts a harness on the AI. Goals, ideas, norms, and lessons become **structured facts**, recalled automatically before each action. High-risk writes need a human's explicit approval, and a Git Gate checks commits mechanically.

## Supported hosts

| Host | Integration | MCP tools | Hook injection | Human Gate | Sub-agent review | Embedded dashboard |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| Antigravity | `plugin.json` + `mcp_config.json` + `hooks.json` | ✅ | ✅ (direct & `call_mcp_tool`) | Hook-verified 2-option Human Gate (`ask_question` in main chat; text-confirmation fallback via `human_confirmed=true` in side/no-dialog chats) | ✅ | ✅ (local + remote self-contained MCP App) |
| Codex | Local plugin + `~/.codex/agents` | ✅ | ✅ (after hook trust review) | MCP approval + chat text confirmation `human_confirmed=true` / Web / CLI | ✅ (independent Codex agents) | browser |
| DSH | `adapters/dsh` + `lib/client.js` (Host and Client planes) | ✅ | — | Embedded interactive card (text-confirmation fallback via `human_confirmed=true` in side/no-dialog chats) | ✅ | ✅ (in-host settings page plus conversation and sidebar tabs) |

"—" means the host has no equivalent interface yet; that capability falls back to the model following the guidance in `skills/`. The fact store, tools and Git Gate are unaffected.

All hosts share one data directory, **`~/.ldvh`** by default, so a goal recorded in Antigravity is recalled in Codex or DSH too. Set `LDVH_DATA_DIR` to isolate.

## Six business systems

Goal planning (Goal) · Intent capture (Intent) · Dual-source recall (lightweight candidate index within budget, always-on Goal anchor, in-turn path-context reminders, progressive section read) · Gate consultation (unified post-work prompt title: 3-option verification gate with silent-run support) · Research absorption (controller-led verification & immutable 3-form Report: `research` with `urls`, `summary` forbidding `urls` with internal anchors, `reference` for unverified notes skipping internal anchor checks) · Experience accumulation (verified pitfalls & recurring workarounds recorded asynchronously as `Pitfall`).

Three lines of defence: self-check → mechanical verification (controlled writes, read-back, Git Gate) → optional post-work agent verification (Human Gate grants survive failed validation retries until persisted).

## Quick start

Requires Node.js ≥ 22.15 (npm tarball already ships prebuilt `web/dist`, `web/api-js`, `web/shared-js`, and `lib/*.bundle.json`; running from a git clone builds the dashboard first).

```bash
git clone https://github.com/dingminhua/ld-vibe-harness.git
cd ld-vibe-harness
npm install
(cd web && pnpm install && pnpm run build:dsh)             # build the dashboard (web/dist is not committed)

node cli/ldvh.mjs host list
node cli/ldvh.mjs host setup --host antigravity --apply   # -> ~/.gemini/config/plugins/ldvh
node cli/ldvh.mjs host setup --host codex --plugin --apply # installs LDVH Local and the Codex agent profiles
dsh plugin --profile <profile> add ./adapters/dsh         # DSH
```

Without `--apply`, `host setup` is a dry run.

In the Codex desktop app, open Settings → Hooks to review and trust the LDVH hooks. In the CLI, use `/hooks`.

### Cross-host review & diagnostics

- `ldvh_review_receipt` captures, hands off, and verifies review receipts bound to staged Git content identity; passing `bind_staged_content=true` and `claims` to `ldvh_review_ask(point="post-work")` attaches the content identity to the dispatch prompt, and `ldvh_precheck_git_commit` can verify a receipt against the current Index.
- `ldvh_trace_intent` traces an implemented Intent UID back to the current Goal, explicit Norm / Report citations, broken references, and local Git evidence.
- `ldvh_report_session` supports `export` and `restore` of versioned research checkpoints across sessions or hosts; `ldvh_pitfall_arm_delegate` accepts optional structured `evidence` (failure output, reproduction locator/steps, verification method/result) and hands it verbatim to the armed recorder.
- `node cli/ldvh.mjs recall evaluate` runs the built-in recall baseline (`--cases FILE --project PATH` to test a custom repo, inspect `input` via `--json`).
- `node cli/ldvh.mjs host doctor --host codex --project .` inspects setup health read-only (also supports `antigravity` or `dsh`), and the Diagnostics page supports correlation lookups by session, turn, agent, fact, commit snapshot, or reviewed content.

## Web dashboard

- **Local, LAN & Remote**: The daemon listens on `0.0.0.0:3299` by default (random free port on conflict): `http://127.0.0.1:3299/ldvh/`. The Antigravity MCP App (`ui://ldvh/app.html`) is bundled as a self-contained single HTML file tunneling API calls via `ldvh_app_api_proxy`, so it works cleanly even on remote `antigravity.google.com`, with hot-reload and self-healing on sync/shutdown.
- **Pages**: Focus (project/branch switcher, Goal, Intent health, recent activity), 5 fact-type views, Directory, Changes, Commits, Diagnostics (single unified ledger view reading `~/.ldvh/ldvh/gate-events.jsonl` across MCP / DSH / Hook / CLI / Git Gate, separating errors from pending gates with correlation trace lookup), Settings (separate Recall Budget `10–50 KB` and Experience Accumulation cards, post-work verification and silent-run switches, native OS folder picker, three-row vertical project cards for narrow sidebars), and a 5-chapter Help guide (`/help`).
- **Prebuilt API**: `pnpm run build:dsh` outputs precompiled `web/api-js` and `web/shared-js` for instant startup.

| Focus Overview (Goal / Intent Health / Recent Activity) | Structured Facts Board (5 Fact Types) |
| :---: | :---: |
| ![Focus Overview](docs/screenshots/01-focus.png) | ![Structured Facts Board](docs/screenshots/02-facts.png) |
| **Diagnostics & Multi-Channel Event Ledger** | **5-Chapter Interactive Help Guide** |
| ![Diagnostics](docs/screenshots/03-diagnostics.png) | ![Help Guide](docs/screenshots/04-help.png) |

## Controlled commits & unified signing

- Exposes **27 model-visible MCP tools** (including read-only `ldvh_session_signature`, staged-content receipt `ldvh_review_receipt`, and implemented Intent tracer `ldvh_trace_intent`) plus app-only `ldvh_app_api_proxy`. Runtime recall uses **16 bundled `plugin-specs/*.yaml`** (`specs/` stays in the git repo only and is excluded from the npm tarball).
- In governed repos, AI-initiated commits query `ldvh_session_signature` and attach `LDVH-Provider` / `LDVH-Model` trailers, while Git Gate only enforces strict checks when `ldvh-base/`, `specs/`, or `plugin-specs/` are staged (leaving manual human commits and `git merge` unhindered).
- **Terminology**: v2 standardized `Intent` (replacing `Spark`), removed both `Milestone` and `Friction` (legacy folders are ignored harmlessly; ongoing work converges into `Intent` and recurring workarounds are persisted as `Pitfall`), narrowed Report forms to `research` / `summary` / `reference` (removing `audit` and `action`; archive legacy files under `docs/`), and removed the pre-action review gate and research-consult prompt (`ldvh_research_consult`, `ldvh-pre-action-reviewer`, `ldvh-researcher`) while keeping only the post-work verification gate; see the Help page's Verify & FAQ chapter for legacy repo migration steps.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (Chinese) and [CHANGELOG.md](CHANGELOG.md).

## Development

```bash
npm run check   # runs build:bundles + lint + build:web + check:pii + test
npm run lint
npm test
```

## Privacy, Releasing & License

- **Privacy**: Local-first with zero telemetry — see [docs/PRIVACY.md](docs/PRIVACY.md).
- **Release Flow**: See [RELEASING.md](RELEASING.md) (Chinese).
- **License**: [MIT](LICENSE) (Copyright (c) 2026 LaoDing). Legacy code lives on `backup/main-legacy`.
