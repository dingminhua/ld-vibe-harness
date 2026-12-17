import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFile } from "node:child_process";
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { SUPPORTED_HOSTS, getHostAdapter, listHostAdapters, validateAdapterContract } from "../adapters/_contract.js";
import { createDataPathResolver } from "../lib/data-paths.js";
import { createHookEngine } from "../hooks/hook-engine.js";
import { startLocalDaemon } from "../server/local-daemon.js";

const execFileAsync = promisify(execFile);
const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

async function readJson(rel) {
  return JSON.parse(await readFile(join(REPO_ROOT, rel), "utf8"));
}

test("适配器契约：三宿主齐全且都满足契约，未知宿主返回 null", () => {
  assert.deepEqual([...SUPPORTED_HOSTS], ["antigravity", "codex", "dsh"]);
  for (const adapter of listHostAdapters()) {
    const verdict = validateAdapterContract(adapter);
    assert.equal(verdict.ok, true, `${adapter.host}: ${verdict.problems.join("; ")}`);
    assert.equal(getHostAdapter(adapter.host), adapter);
  }
  assert.equal(getHostAdapter("cursor"), null);
  assert.equal(getHostAdapter("__proto__"), null);
  assert.equal(validateAdapterContract({ host: "x" }).ok, false);
  assert.equal(validateAdapterContract(null).ok, false);
});

test("行业清单：五份根清单与 DSH 子包清单都是合法 JSON 且关键字段齐全", async () => {
  const root = await readJson("package.json");
  assert.match(root.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, "package.json version 须为合法 SemVer");
  assert.equal(root.copyright, "Copyright (c) 2026 LaoDing");
  assert.equal(root.dsh?.bundle?.patch, "./cordis.patch.yml");
  assert.ok(Array.isArray(root.files) && root.files.includes("docs/PRIVACY.md") && root.files.includes("web/dist"));
  assert.equal(JSON.stringify(root.dependencies ?? {}).includes("@deepseek-ai"), false, "根仓不得依赖 @deepseek-ai/*");

  const license = await readFile(join(REPO_ROOT, "LICENSE"), "utf8");
  assert.match(license, /Copyright \(c\) 2026 LaoDing/);

  const changelog = await readFile(join(REPO_ROOT, "CHANGELOG.md"), "utf8");
  assert.ok(changelog.includes(`## [${root.version}]`), `CHANGELOG.md 缺少 ## [${root.version}] 条目`);

  const antigravity = await readJson("plugin.json");
  assert.equal(antigravity.name, "ldvh");
  assert.equal(antigravity.version, root.version);

  const mcp = await readJson("mcp_config.json");
  assert.ok(mcp.mcpServers?.ldvh?.args?.[0]?.includes("server/mcp-server.js"));
  assert.equal(mcp.mcpServers.ldvh.env?.PLUGIN_DATA, undefined, "不得向 MCP 注入 PLUGIN_DATA，否则与 Hook 分库");

  const hooks = await readJson("hooks.json");
  assert.equal(hooks["ldvh-governance"]?.enabled, true);

  const codex = await readJson(".codex-plugin/plugin.json");
  assert.equal(codex.name, "ldvh");
  assert.equal(codex.version, root.version);
  assert.equal(codex.skills, "./skills/");
  assert.equal(codex.mcpServers, "./.mcp.json");
  assert.ok(codex.interface?.displayName);

  const dotMcp = await readJson(".mcp.json");
  const server = dotMcp.mcpServers?.ldvh;
  assert.ok(server, ".mcp.json 缺少 ldvh 服务");
  assert.equal(server.command, "node");
  assert.deepEqual(server.args, ["./server/mcp-server.js"]);

  const dsh = await readJson("adapters/dsh/package.json");
  assert.equal(dsh.version, root.version);
  assert.equal(dsh.main, "./index.js");
  assert.equal(dsh.dsh?.bundle?.patch, "./cordis.patch.yml");
});

test("3 个通用 skills 与 2 个子代理说明存在且带 frontmatter", async () => {
  for (const name of ["ldvh-onboarding", "ldvh-controlled-commit", "ldvh-governance-flow"]) {
    const text = await readFile(join(REPO_ROOT, "skills", name, "SKILL.md"), "utf8");
    assert.match(text, /^---\r?\nname: /, `${name} 缺少 frontmatter`);
  }
  const agents = (await readdir(join(REPO_ROOT, "agents"))).filter((file) => file.endsWith(".md")).sort();
  assert.deepEqual(agents, ["ldvh-experience-recorder.md", "ldvh-reviewer.md"]);
  for (const file of agents) {
    const text = await readFile(join(REPO_ROOT, "agents", file), "utf8");
    assert.match(text, /^---\r?\nname: /, `${file} 缺少 frontmatter`);
  }
});

test("Antigravity 安装器：演练不写盘；apply 后为真实目录、清掉废弃文件、联接依赖", async () => {
  const adapter = getHostAdapter("antigravity");
  const sandbox = await mkdtemp(join(tmpdir(), "ldvh-ag-install-"));
  const target = join(sandbox, "plugins", "ldvh");
  try {
    const dry = await adapter.install({ repoRoot: REPO_ROOT, targetDir: target });
    assert.equal(dry.ok, true);
    assert.equal(dry.applied, false);
    assert.equal(await lstat(target).then(() => true, () => false), false, "演练不得创建目标目录");

    // 预置一个“旧版本”：含 5 个废弃文件、废弃 plugin-specs/ 目录与陈旧版本号
    await mkdir(join(target, "lib"), { recursive: true });
    await mkdir(join(target, "plugin-specs"), { recursive: true });
    await writeFile(join(target, "plugin-specs", "stale.yaml"), "stale: true\n", "utf8");
    for (const stale of ["host-automation-probe.js", "module-freshness.js", "subagent-result.js", "research-consult.js", "research-consult-tools.js"]) {
      await writeFile(join(target, "lib", stale), "// stale\n", "utf8");
    }
    await writeFile(join(target, "plugin.json"), JSON.stringify({ name: "ldvh", version: "0.0.1-stale" }), "utf8");
    const before = await adapter.inspect({ repoRoot: REPO_ROOT, targetDir: target });
    assert.equal(before.upToDate, false);
    assert.equal(before.obsoleteFiles.length, 5);
    assert.deepEqual(before.obsoleteDirs, ["plugin-specs"]);

    const applied = await adapter.install({ repoRoot: REPO_ROOT, targetDir: target, apply: true, restartDaemon: false });
    assert.equal(applied.ok, true, JSON.stringify(applied.error ?? applied.state));
    assert.equal(applied.state.realDirectory, true);
    assert.equal(applied.state.upToDate, true);
    assert.deepEqual(applied.state.obsoleteFiles, []);
    assert.deepEqual(applied.state.obsoleteDirs, []);
    assert.equal(applied.state.deployedFingerprint, applied.state.sourceFingerprint);
    assert.equal(applied.state.webDistSynced, true);
    assert.equal(await lstat(join(target, "plugin-specs")).then(() => true, () => false), false, "plugin-specs 应已被清除");
    for (const stale of ["host-automation-probe.js", "module-freshness.js", "subagent-result.js", "research-consult.js", "research-consult-tools.js"]) {
      assert.equal(await lstat(join(target, "lib", stale)).then(() => true, () => false), false, `${stale} 应已被清除`);
    }
    assert.equal(applied.links.nodeModules.linked, true);
    for (const rel of ["hooks.json", "mcp_config.json", "server/mcp-server.js", "skills/ldvh-onboarding/SKILL.md", "web/dist/index.html", "adapters/_contract.js"]) {
      assert.ok(await lstat(join(target, rel)).then(() => true, () => false), `缺少 ${rel}`);
    }

    const again = await adapter.install({ repoRoot: REPO_ROOT, targetDir: target, apply: true, restartDaemon: false });
    assert.equal(again.ok, true, "重复安装应幂等");
    assert.equal(again.links.nodeModules.linked, false);
  } finally {
    await rm(join(target, "node_modules"), { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    await rm(join(target, "web", "node_modules"), { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("mirrorDir 就地覆写更新并清理多余旧项，且遵守 filter 排除规则", async () => {
  const { mirrorDir } = await import("../adapters/_fs.js");
  const sandbox = await mkdtemp(join(tmpdir(), "ldvh-mirror-"));
  const src = join(sandbox, "src");
  const dst = join(sandbox, "dst");
  try {
    await mkdir(join(src, "sub"), { recursive: true });
    await writeFile(join(src, "keep.txt"), "new-content", "utf8");
    await writeFile(join(src, "sub", "item.txt"), "sub-content", "utf8");
    await writeFile(join(src, "skip.txt"), "should-skip", "utf8");

    await mkdir(join(dst, "stale-dir"), { recursive: true });
    await writeFile(join(dst, "keep.txt"), "old-content", "utf8");
    await writeFile(join(dst, "stale.txt"), "gone", "utf8");
    await writeFile(join(dst, "stale-dir", "old.txt"), "gone", "utf8");
    await writeFile(join(dst, "skip.txt"), "must-remove-filtered", "utf8");

    await mirrorDir(src, dst, { filter: (p) => !p.endsWith("skip.txt") });

    assert.equal(await readFile(join(dst, "keep.txt"), "utf8"), "new-content");
    assert.equal(await readFile(join(dst, "sub", "item.txt"), "utf8"), "sub-content");
    assert.equal(await lstat(join(dst, "stale.txt")).then(() => true, () => false), false);
    assert.equal(await lstat(join(dst, "stale-dir")).then(() => true, () => false), false);
    assert.equal(await lstat(join(dst, "skip.txt")).then(() => true, () => false), false);
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("Antigravity 安装器：目标是符号链接时拒绝", async () => {
  const adapter = getHostAdapter("antigravity");
  const sandbox = await mkdtemp(join(tmpdir(), "ldvh-ag-link-"));
  try {
    const real = join(sandbox, "real");
    await mkdir(real, { recursive: true });
    const link = join(sandbox, "link");
    const { symlink } = await import("node:fs/promises");
    await symlink(real, link, process.platform === "win32" ? "junction" : "dir");
    const result = await adapter.install({ repoRoot: REPO_ROOT, targetDir: link, apply: true });
    assert.equal(result.ok, false);
    assert.equal(result.error.code, "target_is_link");
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("Codex 安装器：沙盒内幂等写入 config.toml 并同步 skills（绝不碰真实 ~/.codex）", async () => {
  const adapter = getHostAdapter("codex");
  const sandbox = await mkdtemp(join(tmpdir(), "ldvh-codex-home-"));
  try {
    const before = await adapter.inspect({ repoRoot: REPO_ROOT, codexHome: sandbox });
    assert.equal(before.mcpConfigured, false);
    assert.equal(before.skillsSynced.length, 0);

    await writeFile(join(sandbox, "config.toml"), 'model = "x"\n', "utf8");
    const dry = await adapter.install({ repoRoot: REPO_ROOT, codexHome: sandbox });
    assert.equal(dry.applied, false);
    assert.match(dry.tomlSnippet, /\[mcp_servers\.ldvh\]/);
    assert.equal(await readFile(join(sandbox, "config.toml"), "utf8"), 'model = "x"\n', "演练不得改 config.toml");

    const first = await adapter.install({ repoRoot: REPO_ROOT, codexHome: sandbox, apply: true });
    assert.equal(first.ok, true);
    assert.equal(first.alreadyConfigured, false);
    const second = await adapter.install({ repoRoot: REPO_ROOT, codexHome: sandbox, apply: true });
    assert.equal(second.ok, true);
    assert.equal(second.alreadyConfigured, true);

    const toml = await readFile(join(sandbox, "config.toml"), "utf8");
    assert.equal(toml.match(/\[mcp_servers\.ldvh\]/g).length, 1, "不得重复追加");
    assert.ok(toml.startsWith('model = "x"'), "原有配置须保留");
    assert.match(toml, /args = \["[^"\\]+\/server\/mcp-server\.js"\]/, "应写入正斜杠绝对路径");
    assert.equal(first.state.skillsMissing.length, 0);
    assert.equal(first.state.skillsSynced.length, 3);
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("DSH 适配器：入口导出契约完整，inspect 报告就绪", async () => {
  const mod = await import("../adapters/dsh/index.js");
  assert.equal(mod.name, "dsh-ldvh");
  assert.deepEqual([...mod.inject], ["tools", "systemPrompt"]);
  assert.equal(typeof mod.apply, "function");
  assert.ok(mod.Config, "应导出 Config");

  const source = await readFile(join(REPO_ROOT, "adapters", "dsh", "index.js"), "utf8");
  assert.doesNotMatch(source, /greeting-enforcer/);
  assert.doesNotMatch(source, /reviewAskTimeoutEnabled/, "已撤除的收口前倒计时开关不得继续留在配置面");

  const state = await getHostAdapter("dsh").inspect({ repoRoot: REPO_ROOT });
  assert.equal(state.ready, true, `缺少：${state.missing.join(", ")}`);
});

test("CLI：host list 与 host inspect 退出码 0 并输出合法 JSON，且落入 cli 事件账", async () => {
  const { createDataPathResolver } = await import("../lib/data-paths.js");
  const { readGateEvents } = await import("../lib/gate-events.js");
  const sandbox = await mkdtemp(join(tmpdir(), "ldvh-cli-events-"));
  const env = { ...process.env, LDVH_DATA_DIR: sandbox };
  const cli = join(REPO_ROOT, "cli", "ldvh.mjs");
  try {
    const list = await execFileAsync(process.execPath, [cli, "host", "list"], { env });
    const listed = JSON.parse(list.stdout);
    assert.equal(listed.ok, true);
    assert.deepEqual(listed.hosts.map((h) => h.host), ["antigravity", "codex", "dsh"]);

    const inspected = JSON.parse((await execFileAsync(process.execPath, [cli, "host", "inspect", "--host", "dsh"], { env })).stdout);
    assert.equal(inspected.ok, true);
    assert.equal(inspected.host, "dsh");

    await assert.rejects(
      execFileAsync(process.execPath, [cli, "host", "inspect", "--host", "nope"], { env }),
      (error) => error.code === 1 && JSON.parse(error.stdout).error.code === "unknown_host",
    );
    await assert.rejects(
      execFileAsync(process.execPath, [cli, "host", "bogus"], { env }),
      (error) => error.code === 2,
    );

    const events = await readGateEvents(createDataPathResolver(sandbox));
    assert.equal(events.length, 4);
    assert.ok(events.every((e) => e.source === "cli"));
    assert.ok(events.every((e) => typeof e.durationMs === "number" && e.durationMs >= 0));
    assert.ok(events.some((e) => e.tool === "cli:host/list" && e.status === "completed"));
    assert.ok(events.some((e) => e.tool === "cli:host/inspect" && e.status === "invalid_request" && e.codes.includes("unknown_host")));
    assert.ok(events.some((e) => e.tool === "cli:host/usage" && e.status === "invalid_request" && e.codes.includes("cli_usage")));
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("CLI：host setup --apply 在同步宿主时顺带刷新共享 git-gate 运行时", async () => {
  const sandbox = await mkdtemp(join(tmpdir(), "ldvh-cli-setup-runtime-"));
  const dataDir = join(sandbox, "ldvh-data");
  const codexHome = join(sandbox, "codex-home");
  const env = { ...process.env, LDVH_DATA_DIR: dataDir };
  const cli = join(REPO_ROOT, "cli", "ldvh.mjs");
  try {
    const out = await execFileAsync(
      process.execPath,
      [cli, "host", "setup", "--host", "codex", "--apply", "--target", codexHome],
      { env },
    );
    const parsed = JSON.parse(out.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.applied, true);
    assert.equal(parsed.gitGateRuntime?.synced, true);
    const manifestRaw = await readFile(join(dataDir, "runtime", "git-gate", "manifest.json"), "utf8");
    const manifest = JSON.parse(manifestRaw);
    assert.equal(manifest.active_release, parsed.gitGateRuntime.manifest.active_release);

    // 模拟同版本旧指纹，钉住 host setup --apply 的 force: true 刷新语义
    const { cp } = await import("node:fs/promises");
    const staleRelease = `${manifest.package_version}-0000000000000000`;
    await cp(
      join(dataDir, "runtime", "git-gate", "releases", manifest.active_release),
      join(dataDir, "runtime", "git-gate", "releases", staleRelease),
      { recursive: true },
    );
    await writeFile(
      join(dataDir, "runtime", "git-gate", "manifest.json"),
      JSON.stringify({ ...manifest, active_release: staleRelease, code_fingerprint: "0000000000000000" }, null, 2),
      "utf8",
    );
    const refreshedOut = await execFileAsync(
      process.execPath,
      [cli, "host", "setup", "--host", "codex", "--apply", "--target", codexHome],
      { env },
    );
    const refreshed = JSON.parse(refreshedOut.stdout);
    assert.equal(refreshed.gitGateRuntime?.synced, true, "同版本但指纹变化时必须强制刷新");
    assert.equal(refreshed.gitGateRuntime.manifest.active_release, manifest.active_release);
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("host doctor distinguishes native hooks from managed Git hooks without changing project data", async () => {
  const { createDataPathResolver } = await import("../lib/data-paths.js");
  const { ensureRegistrationCarrier, initializeFactSource, registerProject } = await import("../lib/governed-projects.js");
  const { installHook } = await import("../lib/hook-manager.js");
  const { readGateEvents } = await import("../lib/gate-events.js");
  const sandbox = await mkdtemp(join(tmpdir(), "ldvh-doctor-isolated-"));
  const repo = join(sandbox, "project");
  const dir = join(sandbox, "data");
  const dataPath = createDataPathResolver(dir);
  try {
    await execFileAsync("git", ["init", "-q", repo]);
    const registration = await ensureRegistrationCarrier(dataPath);
    assert.ok(registration.created);
    assert.ok((await registerProject(dataPath, { id: "doctor-check", path: repo })).ok);
    await initializeFactSource(repo);
    const installed = await installHook({ projectRoot: repo, runnerPath: join(REPO_ROOT, "lib", "git-gate-runner.js"), workspaceRoot: REPO_ROOT });
    assert.ok(installed.ok, JSON.stringify(installed));
    const registrationPath = dataPath("ldvh", "governed-projects.yaml");
    const before = await readFile(registrationPath, "utf8");
    const { stdout } = await execFileAsync(process.execPath,
      [join(REPO_ROOT, "cli", "ldvh.mjs"), "host", "doctor", "--host", "dsh", "--project", repo],
      { env: { ...process.env, LDVH_DATA_DIR: dir } });
    const result = JSON.parse(stdout);
    const checks = Object.fromEntries(result.checks.map((entry) => [entry.id, entry.status]));
    assert.equal(result.ok, true);
    assert.equal(checks.project, "passed");
    assert.equal(checks.facts, "passed");
    assert.equal(checks.host_hooks, "not_applicable");
    assert.equal(checks.git_hooks, "passed");
    assert.equal(await readFile(registrationPath, "utf8"), before);
    assert.deepEqual(await readGateEvents(dataPath), []);
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("发布契约守卫：files 不含 plugin-specs/specs/ldvh-base，且根 dependencies 覆盖 web/api 运行依赖", async () => {
  const pkg = await readJson("package.json");
  assert.ok(Array.isArray(pkg.files), "package.json 缺少 files 白名单");
  assert.equal(pkg.files.includes("plugin-specs"), false, "plugin-specs 已裁剪，不得出现在 files 白名单");
  assert.equal(pkg.files.includes("specs"), false, "specs 仅为开发需求文档，不得进入发布包");
  assert.equal(pkg.files.includes("ldvh-base"), false, "ldvh-base 不得进入发布包");

  for (const dep of ["express", "cors", "compression", "dotenv", "js-yaml", "yaml", "@modelcontextprotocol/sdk"]) {
    assert.ok(pkg.dependencies?.[dep], `根 package.json dependencies 缺少 Web/MCP 运行时依赖：${dep}`);
  }
});

test("DSH 适配器：/ldvh/api/plugin-settings GET/POST 路由读写正常", async () => {
  const { apply } = await import("../adapters/dsh/index.js");
  const { Readable } = await import("node:stream");
  const sandbox = await mkdtemp(join(tmpdir(), "ldvh-dsh-settings-"));
  const prev = process.env.LDVH_DATA_DIR;
  process.env.LDVH_DATA_DIR = sandbox;
  const routes = [];
  const disposers = [];
  const ctx = {
    get: () => undefined,
    logger: { info() {}, warn() {} },
    tools: { register: () => () => {} },
    inject(names, cb) {
      if (Array.isArray(names) && names.includes("webServer")) {
        cb({
          get: () => undefined,
          logger: { info() {}, warn() {} },
          effect(fn) { disposers.push(fn()); },
          webServer: {
            register(entry) { routes.push(entry); return () => {}; },
          },
        });
      }
      return () => {};
    },
    effect(fn) { disposers.push(fn()); },
  };
  try {
    apply(ctx, {});
    const apiRoute = routes.find((r) => r.path === "/ldvh/api");
    assert.ok(apiRoute, "未注册 /ldvh/api 路由");
    const invoke = async (method, body) => {
      const req = Readable.from(body ? [Buffer.from(JSON.stringify(body), "utf8")] : []);
      req.method = method;
      req.url = "/ldvh/api/plugin-settings";
      req.headers = {};
      let status = 0;
      let raw = "";
      const res = {
        set statusCode(v) { status = v; },
        get statusCode() { return status; },
        setHeader() {},
        end(chunk) { raw = String(chunk ?? ""); },
      };
      await apiRoute.handler(req, res);
      return { status, body: JSON.parse(raw) };
    };
    const getRes = await invoke("GET");
    assert.equal(getRes.status, 200);
    assert.equal(getRes.body.ok, true);
    const postRes = await invoke("POST", { injectionBudgetTier: 30, experienceAccumulationEnabled: false });
    assert.equal(postRes.status, 200);
    assert.equal(postRes.body.settings.injectionBudgetTier, 30);
    assert.equal(postRes.body.settings.experienceAccumulationEnabled, false);
  } finally {
    for (const d of disposers) {
      try { if (typeof d === "function") d(); } catch { /* ignore */ }
    }
    if (prev === undefined) delete process.env.LDVH_DATA_DIR;
    else process.env.LDVH_DATA_DIR = prev;
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("Antigravity 安装器：restartDaemon=true 时热重载运行中看板 Web API 且不关停看板", async () => {
  const adapter = getHostAdapter("antigravity");
  const sandbox = await mkdtemp(join(tmpdir(), "ldvh-ag-reload-"));
  const target = join(sandbox, "plugins", "ldvh");
  const dataDir = join(sandbox, "data");
  await mkdir(dataDir, { recursive: true });
  const dataPath = createDataPathResolver(dataDir);
  const { ensureRegistrationCarrier } = await import("../lib/governed-projects.js");
  await ensureRegistrationCarrier(dataPath);
  const hookEngine = createHookEngine({ dataPath, workspaceRoot: REPO_ROOT });
  const daemon = await startLocalDaemon({ dataPath, hookEngine, port: 0 });
  const base = `http://127.0.0.1:${daemon.port}`;
  try {
    const beforeApi = await fetch(`${base}/ldvh/api/settings/governed-projects`);
    assert.equal(beforeApi.status, 200);

    const applied = await adapter.install({ repoRoot: REPO_ROOT, targetDir: target, apply: true, dataDir, restartDaemon: true });
    assert.equal(applied.ok, true);
    assert.equal(applied.daemon.attempted, true);
    assert.equal(applied.daemon.reloaded, true);
    assert.equal(applied.daemon.reason, "web_reloaded");
    assert.equal(daemon.isClosed(), false, "同步插件时绝不得关停运行中的看板服务");

    const afterApi = await fetch(`${base}/ldvh/api/settings/governed-projects`);
    assert.equal(afterApi.status, 200, "热重载后真实 Express 接口必须仍然可用");
  } finally {
    await daemon.close();
    await rm(join(target, "node_modules"), { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    await rm(join(target, "web", "node_modules"), { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    await rm(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("Antigravity 安装器：面对不支持 /admin/reload-web 的旧版 daemon（404）绝不回退调用 /admin/shutdown", async () => {
  const adapter = getHostAdapter("antigravity");
  const sandbox = await mkdtemp(join(tmpdir(), "ldvh-ag-legacy-"));
  const target = join(sandbox, "plugins", "ldvh");
  const dataDir = join(sandbox, "data");
  await mkdir(join(dataDir, "ldvh"), { recursive: true });

  const requests = [];
  const legacyServer = http.createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    res.statusCode = 404;
    res.end("not found");
  });
  await new Promise((resolveListen) => legacyServer.listen(0, "127.0.0.1", resolveListen));
  try {
    const port = legacyServer.address().port;
    await writeFile(
      join(dataDir, "ldvh", "runtime.json"),
      JSON.stringify({ pid: process.pid, host: "127.0.0.1", port, token: "legacy-token" }),
      "utf8",
    );
    const applied = await adapter.install({ repoRoot: REPO_ROOT, targetDir: target, apply: true, dataDir, restartDaemon: true });
    assert.equal(applied.ok, true);
    assert.equal(applied.daemon.attempted, true);
    assert.equal(applied.daemon.reloaded, false);
    assert.equal(applied.daemon.reason, "legacy_daemon_no_reload_endpoint");
    assert.deepEqual(requests, ["POST /admin/reload-web"], "404 时严禁回退调用 /admin/shutdown");
  } finally {
    await new Promise((resolveClose) => legacyServer.close(resolveClose));
    await rm(join(target, "node_modules"), { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    await rm(join(target, "web", "node_modules"), { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    await rm(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("共享运行时安装后，三宿主 host doctor 对同一仓库同时判定 git_hooks 通过且零写盘", async () => {
  const { ensureRegistrationCarrier, initializeFactSource, registerProject } = await import("../lib/governed-projects.js");
  const { repairGovernedProjectHooks } = await import("../lib/hook-repair.js");
  const { runHostDoctor } = await import("../lib/host-doctor.js");
  const sandbox = await mkdtemp(join(tmpdir(), "ldvh-doctor-shared-"));
  const repo = join(sandbox, "project");
  const dataDir = join(sandbox, "data");
  const dataPath = createDataPathResolver(dataDir);
  try {
    await execFileAsync("git", ["init", "-q", repo]);
    await ensureRegistrationCarrier(dataPath);
    assert.ok((await registerProject(dataPath, { id: "shared-doc", path: repo })).ok);
    await initializeFactSource(repo);
    const repaired = await repairGovernedProjectHooks({ dshHomePath: dataPath, sourceRoot: REPO_ROOT, projectRoot: repo });
    assert.equal(repaired.ok, true);

    const manifestBefore = await readFile(dataPath("runtime", "git-gate", "manifest.json"), "utf8");
    const hookBefore = await readFile(join(repo, ".git", "hooks", "commit-msg"), "utf8");

    for (const host of ["antigravity", "codex", "dsh"]) {
      const report = await runHostDoctor({
        host,
        repoRoot: REPO_ROOT,
        runnerPath: join(REPO_ROOT, "lib", "git-gate-runner.js"),
        cwd: repo,
        target: join(sandbox, `missing-${host}`),
        dataPath,
      });
      assert.equal(report.ok, true);
      const gitHooks = report.checks.find((item) => item.id === "git_hooks");
      assert.equal(gitHooks?.status, "passed", `${host} doctor 应判定 git_hooks passed: ${JSON.stringify(gitHooks)}`);
    }

    assert.equal(await readFile(dataPath("runtime", "git-gate", "manifest.json"), "utf8"), manifestBefore);
    assert.equal(await readFile(join(repo, ".git", "hooks", "commit-msg"), "utf8"), hookBefore);
  } finally {
    await rm(sandbox, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
  }
});

test("DSH 侧边聊天接缝：userQuestions 缺失/抛错/空应答时凭 human_confirmed=true 降级放行，取消与子代理严禁降级", async () => {
  const { createHostSeams } = await import("../lib/host-seams.js");

  const installWithAsk = (askImpl) => {
    const seams = createHostSeams();
    seams.install({
      get: (key) => ({
        tools: { guard: () => () => {} },
        invariants: { register: () => () => {} },
        userQuestions: askImpl ? { ask: askImpl } : undefined,
        fs: { resolve: async (p) => ({ targetKey: `tk:${p}`, displayPath: p }), stat: async () => ({ version: "v", type: "file" }) },
      }[key]),
      on: () => () => {},
      emit: () => {},
      logger: { info() {} },
    }, { dshHomePath: (rel) => `/tmp/ldvh-dsh-side/${rel}` });
    return seams;
  };

  // 用例 A1：userQuestions 缺失时，未带 human_confirmed 拒绝并提示可降级（保留 no human-answerer），带 human_confirmed=true 放行
  {
    const seams = installWithAsk(null);
    const agent = { session: { id: "dsh-side-missing", header: { id: "dsh-side-missing", cwd: "/repo" } } };
    const denied = await seams.requestIntentConsent({
      action: "create",
      objectTitle: "侧边缺失弹窗",
      summary: "呈报正文",
      agent,
    });
    assert.equal(denied.granted, false);
    assert.equal(denied.fallback_available, true);
    assert.match(denied.reason, /no human-answerer/);

    const granted = await seams.requestIntentConsent({
      action: "create",
      objectTitle: "侧边缺失弹窗",
      summary: "呈报正文",
      humanConfirmed: true,
      agent,
    });
    assert.equal(granted.granted, true);
    assert.equal(granted.answer, "chat_text_confirmed");
  }

  // 用例 A2：ask 抛错与返回空应答时标记 textFallbackSessions，二次带 human_confirmed=true 直接放行不再重试失败弹窗
  for (const mode of ["throw", "empty"]) {
    let askCount = 0;
    const seams = installWithAsk(async () => {
      askCount += 1;
      if (mode === "throw") throw new Error("side-chat dialog unsupported");
      return { answers: [] };
    });
    const agent = { session: { id: `dsh-side-${mode}`, header: { id: `dsh-side-${mode}`, cwd: "/repo" } } };
    const first = await seams.requestNormConsent({
      action: "create",
      objectTitle: "侧边异常规范",
      summary: "呈报正文",
      agent,
    });
    assert.equal(first.granted, false);
    assert.equal(first.fallback_available, true);
    assert.equal(askCount, 1);

    const second = await seams.requestNormConsent({
      action: "create",
      objectTitle: "侧边异常规范",
      summary: "呈报正文",
      humanConfirmed: true,
      agent,
    });
    assert.equal(second.granted, true);
    assert.equal(second.answer, "chat_text_confirmed");
    assert.equal(askCount, 1, "已记录降级会话后再次带 human_confirmed=true 不得重复触发失败弹窗");
  }

  // 用例 B：明确点击取消 / cancelled / custom_note 绝不降级；主对话弹窗正常时即使带 human_confirmed=true 也优先弹交互卡片
  {
    const seamsCancel = installWithAsk(async () => ({ answers: [{ id: "ldvh-intent-consent", selected: "取消" }] }));
    const cancelRes = await seamsCancel.requestIntentConsent({
      action: "create",
      objectTitle: "取消测试",
      summary: "呈报正文",
      humanConfirmed: true,
      agent: { session: { id: "dsh-cancel", header: { id: "dsh-cancel", cwd: "/repo" } } },
    });
    assert.equal(cancelRes.granted, false);
    assert.equal(cancelRes.fallback_available, undefined);

    const seamsCancelledFlag = installWithAsk(async () => ({ cancelled: true, answers: [] }));
    const cancelledRes = await seamsCancelledFlag.requestRegistrationConsent({
      action: "register",
      projectId: "p1",
      projectPath: "/repo",
      humanConfirmed: true,
      agent: { session: { id: "dsh-cancelled-flag", header: { id: "dsh-cancelled-flag", cwd: "/repo" } } },
    });
    assert.equal(cancelledRes.granted, false);

    const seamsCustom = installWithAsk(async () => ({ answers: [{ id: "ldvh-norm-consent", custom: "再改改措辞" }] }));
    const customRes = await seamsCustom.requestNormConsent({
      action: "create",
      objectTitle: "自由文本不放行",
      summary: "呈报正文",
      humanConfirmed: true,
      agent: { session: { id: "dsh-custom", header: { id: "dsh-custom", cwd: "/repo" } } },
    });
    assert.equal(customRes.granted, false);
    assert.equal(customRes.custom_note, "再改改措辞");

    let dialogShown = 0;
    const seamsMain = installWithAsk(async () => {
      dialogShown += 1;
      return { answers: [{ id: "ldvh-intent-consent", selected: "确认" }] };
    });
    const mainRes = await seamsMain.requestIntentConsent({
      action: "create",
      objectTitle: "主对话弹窗优先",
      summary: "呈报正文",
      humanConfirmed: true,
      agent: { session: { id: "dsh-main", header: { id: "dsh-main", cwd: "/repo" } } },
    });
    assert.equal(dialogShown, 1, "主对话弹窗正常时即使带 human_confirmed=true 也必须先弹交互卡片");
    assert.equal(mainRes.granted, true);
    assert.equal(mainRes.answer, "确认");

    let normUpdateRequest = null;
    const seamsNormUpdate = installWithAsk(async (request) => {
      normUpdateRequest = request;
      return { answers: [{ id: "ldvh-norm-consent", selected: "确认" }] };
    });
    const normUpdateRes = await seamsNormUpdate.requestNormConsent({
      action: "update",
      objectTitle: "修改既有规范",
      summary: "补充适用范围",
      agent: { session: { id: "dsh-norm-update", header: { id: "dsh-norm-update", cwd: "/repo" } } },
    });
    assert.equal(normUpdateRes.granted, true);
    assert.match(normUpdateRequest.questions[0].question, /是否修改 Norm/);
  }

  // 用例 C：子代理（origin=subagent 或非 seeded parentSession）禁止降级；DSH seeded 侧边会话允许降级
  {
    const seams = installWithAsk(null);
    const sub1 = await seams.requestIntentConsent({
      action: "create",
      objectTitle: "子代理越权",
      summary: "呈报正文",
      humanConfirmed: true,
      agent: { session: { id: "sub-1", header: { id: "sub-1", cwd: "/repo", origin: "subagent" } } },
    });
    assert.equal(sub1.granted, false);
    assert.match(sub1.reason, /subagent/);

    const sub2 = await seams.requestIntentConsent({
      action: "create",
      objectTitle: "派生子会话越权",
      summary: "呈报正文",
      humanConfirmed: true,
      agent: { session: { id: "sub-2", header: { id: "sub-2", cwd: "/repo", parentSession: "root-1", isSeeded: false, delegationDepth: 1 } } },
    });
    assert.equal(sub2.granted, false);
    assert.match(sub2.reason, /subagent/);

    const seededSide = await seams.requestIntentConsent({
      action: "create",
      objectTitle: "DSH seeded 侧边会话",
      summary: "呈报正文",
      humanConfirmed: true,
      agent: { session: { id: "side-seeded-1", header: { id: "side-seeded-1", cwd: "/repo", parentSession: "root-1", isSeeded: true, delegationDepth: 0 } } },
    });
    assert.equal(seededSide.granted, true);
    assert.equal(seededSide.answer, "chat_text_confirmed");
  }
});

test("DSH 适配器：事件账写入携带非空 codes 与 detail", async () => {
  const { apply } = await import("../adapters/dsh/index.js");
  const { readGateEvents } = await import("../lib/gate-events.js");
  const { getActiveHost, setActiveHost } = await import("../lib/session-signature.js");
  const sandbox = await mkdtemp(join(tmpdir(), "ldvh-dsh-events-"));
  const prevDataDir = process.env.LDVH_DATA_DIR;
  const prevHost = getActiveHost();
  process.env.LDVH_DATA_DIR = sandbox;
  try {
    const toolsByName = new Map();
    const cleanups = [];
    const toolsService = {
      register: (desc) => { toolsByName.set(desc.name, desc); return () => {}; },
      guard: () => () => {},
    };
    const mockCtx = {
      tools: toolsService,
      get: (key) => {
        if (key === "tools") return toolsService;
        if (key === "invariants") return { register: () => () => {} };
        return undefined;
      },
      on: () => () => {},
      emit: () => {},
      inject: () => {},
      effect: (factory) => {
        const stop = factory?.();
        if (typeof stop === "function") cleanups.push(stop);
      },
      logger: { info() {}, warn() {} },
    };
    apply(mockCtx, {});
    try {
      const regTool = toolsByName.get("ldvh_project_admin");
      assert.ok(regTool, "DSH 适配器应注册 ldvh_project_admin");
      const res = await regTool.execute(
        { action: "register", id: "dsh-demo", path: join(sandbox, "missing-repo") },
        { agent: { session: { id: "dsh-ev-1", header: { id: "dsh-ev-1", cwd: sandbox } } } },
      );
      assert.equal(res.envelope.outcome, "rejected");

      const events = await readGateEvents(createDataPathResolver(sandbox));
      const dshEvent = events.find((e) => e.source === "dsh" && e.tool === "ldvh_project_admin");
      assert.ok(dshEvent, "应记录 source=dsh 的工具事件");
      assert.equal(dshEvent.status, "rejected");
      assert.ok(Array.isArray(dshEvent.codes) && dshEvent.codes.length > 0, `codes 不得为空: ${JSON.stringify(dshEvent)}`);
      assert.ok(typeof dshEvent.detail === "string" && dshEvent.detail.length > 0, `detail 不得为空: ${JSON.stringify(dshEvent)}`);
    } finally {
      for (const stop of cleanups) {
        try { stop(); } catch { /* ignore */ }
      }
    }
  } finally {
    setActiveHost(prevHost);
    if (prevDataDir === undefined) delete process.env.LDVH_DATA_DIR;
    else process.env.LDVH_DATA_DIR = prevDataDir;
    await rm(sandbox, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
  }
});
