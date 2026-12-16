import { createHash, randomUUID } from "node:crypto";
import { access, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { join, resolve } from "node:path";
import { withFileLock, writeFileAtomic } from "./atomic-write.js";
import { createDataPathResolver } from "./data-root.js";
import { HOOK_BUNDLE_VERSION } from "./hook-manager.js";
import { compareSemver, parseSemver } from "./semver-util.js";

export const SHARED_RUNTIME_FILES = Object.freeze([
  "atomic-write.js",
  "codex-session.js",
  "commit-validation.js",
  "data-root.js",
  "gate-events.js",
  "git-gate-runner.js",
  "session-signature.js",
  "signature-channel.js",
  "zstd-compat.js",
]);

const RUNTIME_PACKAGE_NAME = "ldvh-git-gate-runtime";
const SAFE_RELEASE_ID_PATTERN = /^[A-Za-z0-9._-]+$/;
const DEFAULT_GC_GRACE_MS = 30_000;
const THIN_RUNNER_MARKER = "// ldvh-shared-git-gate-entry: v1";

function isSafeReleaseId(value) {
  return typeof value === "string"
    && value.length > 0
    && !value.includes("..")
    && SAFE_RELEASE_ID_PATTERN.test(value);
}

async function fileReadable(targetPath) {
  try {
    await access(targetPath, fsConstants.R_OK);
    return true;
  } catch {
    return false;
  }
}

async function dirExists(targetPath) {
  try {
    const info = await lstat(targetPath);
    return info.isDirectory() && !info.isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * 计算共享 Git Gate 运行时的固定目录与入口路径（纯计算，无磁盘副作用）。
 */
export function resolveSharedGitGateRuntimePaths({ dataPath = createDataPathResolver() } = {}) {
  if (typeof dataPath !== "function") {
    throw new Error("dataPath must be a path resolver function");
  }
  const runtimeRoot = resolve(dataPath("runtime", "git-gate"));
  return {
    runtimeRoot,
    runnerPath: join(runtimeRoot, "lib", "git-gate-runner.js"),
    workspaceRoot: runtimeRoot,
    manifestPath: join(runtimeRoot, "manifest.json"),
    packageJsonPath: join(runtimeRoot, "package.json"),
    releasesDir: join(runtimeRoot, "releases"),
  };
}

function renderRootPackageJson() {
  return `${JSON.stringify({ name: RUNTIME_PACKAGE_NAME, private: true, type: "module" }, null, 2)}\n`;
}

function renderReleasePackageJson(packageVersion) {
  return `${JSON.stringify({ name: RUNTIME_PACKAGE_NAME, private: true, type: "module", version: packageVersion }, null, 2)}\n`;
}

function renderThinRunnerEntry() {
  return [
    "#!/usr/bin/env node",
    THIN_RUNNER_MARKER,
    'import { readFile } from "node:fs/promises";',
    'import { dirname, join, resolve } from "node:path";',
    'import { fileURLToPath, pathToFileURL } from "node:url";',
    "",
    'const RUNTIME_ROOT = resolve(dirname(dirname(fileURLToPath(import.meta.url))));',
    'const MANIFEST_PATH = join(RUNTIME_ROOT, "manifest.json");',
    'const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;',
    "",
    "function hookLabelFromArgv(argv) {",
    '  if (argv[0] === "git-prepare-commit-msg") return "prepare-commit-msg";',
    '  if (argv[0] === "git-pre-commit") return "pre-commit";',
    '  return "commit-msg";',
    "}",
    "",
    "async function runSharedEntry() {",
    "  const argv = process.argv.slice(2);",
    "  try {",
    '    const manifestRaw = await readFile(MANIFEST_PATH, "utf8");',
    "    const manifest = JSON.parse(manifestRaw);",
    "    const releaseId = manifest?.active_release;",
    '    if (manifest?.schema_version !== 1 || typeof releaseId !== "string" || !SAFE_SEGMENT.test(releaseId) || releaseId.includes("..")) {',
    '      throw new Error("shared git-gate manifest is invalid or missing active_release");',
    "    }",
    '    const targetEntry = join(RUNTIME_ROOT, "releases", releaseId, "lib", "git-gate-runner.js");',
    "    const mod = await import(pathToFileURL(targetEntry).href);",
    '    if (typeof mod?.runGitGate !== "function") {',
    '      throw new Error("shared git-gate release does not export runGitGate");',
    "    }",
    "    process.exitCode = await mod.runGitGate(argv);",
    "  } catch (error) {",
    "    const label = hookLabelFromArgv(argv);",
    '    process.stderr.write(`LDVH Git Gate (${label}) unavailable: ${String(error?.message ?? error)}\\n`);',
    "    process.exitCode = 1;",
    "  }",
    "}",
    "",
    "await runSharedEntry();",
    "",
  ].join("\n");
}

async function readRuntimeState(paths) {
  let manifestRaw;
  try {
    manifestRaw = await readFile(paths.manifestPath, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") {
      return { exists: false, valid: false, manifest: null, detail: "shared git-gate runtime manifest is absent" };
    }
    return { exists: true, valid: false, manifest: null, detail: `shared git-gate manifest unreadable: ${String(error?.message ?? error)}` };
  }

  let manifest;
  try {
    manifest = JSON.parse(manifestRaw);
  } catch {
    return { exists: true, valid: false, manifest: null, detail: "shared git-gate manifest is not valid JSON" };
  }

  if (
    !manifest
    || typeof manifest !== "object"
    || manifest.schema_version !== 1
    || !isSafeReleaseId(manifest.active_release)
    || parseSemver(manifest.package_version) === null
    || parseSemver(manifest.hook_bundle_version) === null
  ) {
    return { exists: true, valid: false, manifest, detail: "shared git-gate manifest failed schema check" };
  }

  if (!(await fileReadable(paths.packageJsonPath))) {
    return { exists: true, valid: false, manifest, detail: "shared git-gate root package.json is missing" };
  }

  let runnerText;
  try {
    runnerText = await readFile(paths.runnerPath, "utf8");
  } catch {
    return { exists: true, valid: false, manifest, detail: "shared git-gate thin runner entry is missing" };
  }
  if (!runnerText.includes(THIN_RUNNER_MARKER)) {
    return { exists: true, valid: false, manifest, detail: "shared git-gate thin runner entry is outdated" };
  }

  const releaseDir = join(paths.releasesDir, manifest.active_release);
  if (!(await dirExists(releaseDir))) {
    return { exists: true, valid: false, manifest, detail: `shared git-gate active release missing: ${manifest.active_release}` };
  }
  if (!(await fileReadable(join(releaseDir, "package.json")))) {
    return { exists: true, valid: false, manifest, detail: `shared git-gate release package.json missing: ${manifest.active_release}` };
  }
  for (const filename of SHARED_RUNTIME_FILES) {
    if (!(await fileReadable(join(releaseDir, "lib", filename)))) {
      return { exists: true, valid: false, manifest, detail: `shared git-gate release file missing: ${filename}` };
    }
  }

  return { exists: true, valid: true, manifest, detail: "shared git-gate runtime is ready" };
}

/**
 * 严格只读检查共享 Git Gate 运行时状态，绝不写入任何文件。
 */
export async function inspectSharedGitGateRuntime({ dataPath = createDataPathResolver() } = {}) {
  const paths = resolveSharedGitGateRuntimePaths({ dataPath });
  const state = await readRuntimeState(paths);
  return {
    ...paths,
    ...state,
  };
}

async function readSourceSnapshot(sourceRoot, hookBundleVersion) {
  if (typeof sourceRoot !== "string" || sourceRoot.trim().length === 0) {
    throw new Error("sourceRoot must be a non-empty directory path");
  }
  const resolvedSource = resolve(sourceRoot);
  const pkgRaw = await readFile(join(resolvedSource, "package.json"), "utf8");
  const pkg = JSON.parse(pkgRaw);
  const packageVersion = typeof pkg?.version === "string" ? pkg.version.trim() : "";
  if (parseSemver(packageVersion) === null) {
    throw new Error(`source package.json version is not valid semver: ${JSON.stringify(pkg?.version)}`);
  }
  if (parseSemver(hookBundleVersion) === null) {
    throw new Error(`hookBundleVersion is not valid semver: ${JSON.stringify(hookBundleVersion)}`);
  }

  const files = new Map();
  const hash = createHash("sha256");
  const sortedNames = [...SHARED_RUNTIME_FILES].sort();
  for (const filename of sortedNames) {
    const content = await readFile(join(resolvedSource, "lib", filename));
    files.set(filename, content);
    hash.update(`${filename}:${content.length}:`);
    hash.update(content);
    hash.update("\n");
  }
  const codeFingerprint = hash.digest("hex").slice(0, 16);
  const sanitizedPkg = packageVersion.replace(/[^A-Za-z0-9._-]/g, "-");
  const releaseId = `${sanitizedPkg}-${codeFingerprint}`;
  return {
    sourceRoot: resolvedSource,
    packageVersion,
    hookBundleVersion,
    codeFingerprint,
    releaseId,
    files,
  };
}

function classifyIncomingSnapshot(currentManifest, snapshot, { force }) {
  const pkgCmp = compareSemver(snapshot.packageVersion, currentManifest.package_version);
  const bundleCmp = compareSemver(snapshot.hookBundleVersion, currentManifest.hook_bundle_version);
  if (pkgCmp === null || bundleCmp === null) {
    return { shouldSync: true, reason: "invalid_current_version" };
  }
  const isDowngrade = pkgCmp < 0 || (pkgCmp === 0 && bundleCmp < 0);
  if (isDowngrade) {
    return force
      ? { shouldSync: true, reason: "forced_refresh" }
      : { shouldSync: false, reason: "newer_installed" };
  }
  const isUpgrade = pkgCmp > 0 || (pkgCmp === 0 && bundleCmp > 0);
  if (isUpgrade) {
    return { shouldSync: true, reason: "upgrade" };
  }
  if (snapshot.codeFingerprint === currentManifest.code_fingerprint && currentManifest.active_release === snapshot.releaseId) {
    return { shouldSync: false, reason: "up_to_date" };
  }
  return force
    ? { shouldSync: true, reason: "forced_refresh" }
    : { shouldSync: false, reason: "same_version_preserved" };
}

async function stageImmutableRelease(paths, snapshot) {
  await mkdir(paths.releasesDir, { recursive: true, mode: 0o755 });
  const targetReleaseDir = join(paths.releasesDir, snapshot.releaseId);
  const alreadyPresent = await dirExists(targetReleaseDir);
  if (alreadyPresent) {
    let intact = await fileReadable(join(targetReleaseDir, "package.json"));
    if (intact) {
      for (const filename of SHARED_RUNTIME_FILES) {
        if (!(await fileReadable(join(targetReleaseDir, "lib", filename)))) {
          intact = false;
          break;
        }
      }
    }
    if (intact) return targetReleaseDir;
    await rm(targetReleaseDir, { recursive: true, force: true });
  }

  const tempDir = join(paths.releasesDir, `.tmp-${process.pid}-${randomUUID().slice(0, 8)}`);
  try {
    await mkdir(join(tempDir, "lib"), { recursive: true, mode: 0o755 });
    await writeFile(join(tempDir, "package.json"), renderReleasePackageJson(snapshot.packageVersion), { encoding: "utf8", mode: 0o644 });
    await Promise.all(
      [...snapshot.files.entries()].map(([filename, content]) =>
        writeFile(join(tempDir, "lib", filename), content, { mode: 0o644 })),
    );
    try {
      await rename(tempDir, targetReleaseDir);
    } catch (error) {
      if (!(await dirExists(targetReleaseDir))) throw error;
      await rm(tempDir, { recursive: true, force: true });
    }
    return targetReleaseDir;
  } catch (error) {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

async function pruneOldReleases(paths, keepSet, gcGraceMs) {
  let entries;
  try {
    entries = await readdir(paths.releasesDir, { withFileTypes: true });
  } catch {
    return;
  }
  const now = Date.now();
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith(".tmp-") || keepSet.has(entry.name)) continue;
    const fullPath = join(paths.releasesDir, entry.name);
    try {
      const info = await lstat(fullPath);
      if (now - info.mtimeMs < gcGraceMs) continue;
      await rm(fullPath, { recursive: true, force: true });
    } catch {
    }
  }
}

/**
 * 幂等、版本单调不降级、跨文件原子地同步共享 Git Gate 运行时。
 */
export async function ensureSharedGitGateRuntime({
  dataPath = createDataPathResolver(),
  sourceRoot,
  hookBundleVersion = HOOK_BUNDLE_VERSION,
  force = false,
  gcGraceMs = DEFAULT_GC_GRACE_MS,
} = {}) {
  const paths = resolveSharedGitGateRuntimePaths({ dataPath });
  const snapshot = await readSourceSnapshot(sourceRoot, hookBundleVersion);

  const fastState = await readRuntimeState(paths);
  if (fastState.valid) {
    const decision = classifyIncomingSnapshot(fastState.manifest, snapshot, { force });
    if (!decision.shouldSync) {
      return {
        ...paths,
        synced: false,
        skippedReason: decision.reason,
        manifest: fastState.manifest,
      };
    }
  }

  return withFileLock(paths.manifestPath, async () => {
    const lockedState = await readRuntimeState(paths);
    if (lockedState.valid) {
      const decision = classifyIncomingSnapshot(lockedState.manifest, snapshot, { force });
      if (!decision.shouldSync) {
        return {
          ...paths,
          synced: false,
          skippedReason: decision.reason,
          manifest: lockedState.manifest,
        };
      }
    }

    await stageImmutableRelease(paths, snapshot);

    const expectedRootPkg = renderRootPackageJson();
    const currentRootPkg = await readFile(paths.packageJsonPath, "utf8").catch(() => null);
    if (currentRootPkg !== expectedRootPkg) {
      await writeFileAtomic(paths.packageJsonPath, expectedRootPkg, { mode: 0o644, dirMode: 0o755 });
    }

    const expectedEntry = renderThinRunnerEntry();
    const currentEntry = await readFile(paths.runnerPath, "utf8").catch(() => null);
    if (currentEntry !== expectedEntry) {
      await writeFileAtomic(paths.runnerPath, expectedEntry, { mode: 0o755, dirMode: 0o755 });
    }

    const prevRelease = lockedState.manifest?.active_release;
    const previousRelease = isSafeReleaseId(prevRelease) && prevRelease !== snapshot.releaseId
      ? prevRelease
      : (isSafeReleaseId(lockedState.manifest?.previous_release) && lockedState.manifest.previous_release !== snapshot.releaseId
        ? lockedState.manifest.previous_release
        : null);

    const nextManifest = {
      schema_version: 1,
      active_release: snapshot.releaseId,
      previous_release: previousRelease,
      package_version: snapshot.packageVersion,
      hook_bundle_version: snapshot.hookBundleVersion,
      code_fingerprint: snapshot.codeFingerprint,
      synced_from: snapshot.sourceRoot,
      synced_at: new Date().toISOString(),
    };
    await writeFileAtomic(paths.manifestPath, `${JSON.stringify(nextManifest, null, 2)}\n`, { mode: 0o644, dirMode: 0o755 });

    const keepSet = new Set([nextManifest.active_release]);
    if (nextManifest.previous_release) keepSet.add(nextManifest.previous_release);
    await pruneOldReleases(paths, keepSet, gcGraceMs);

    return {
      ...paths,
      synced: true,
      skippedReason: null,
      manifest: nextManifest,
    };
  });
}
