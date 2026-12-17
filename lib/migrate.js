import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rename, unlink } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { writeFileAtomic } from "./atomic-write.js";
import { HOOK_BUNDLE_VERSION, inspectHook, installHook } from "./hook-manager.js";
import { ensureSharedGitGateRuntime, resolveSharedGitGateRuntimePaths } from "./shared-git-gate-runtime.js";

const LEGACY_INTENT_STATUS_MAP = Object.freeze({
  open: "active",
  implemented: "done",
  discarded: "dropped",
});

function splitMarkdownFrontmatter(rawText) {
  const normalized = String(rawText ?? "").replace(/\r\n?/g, "\n");
  const match = normalized.match(/^---\n([\s\S]*?)\n---(\n[\s\S]*)?$/);
  if (!match) return null;
  try {
    const frontmatter = parseYaml(match[1]);
    if (!frontmatter || typeof frontmatter !== "object" || Array.isArray(frontmatter)) return null;
    const body = match[2] ?? "\n";
    return { frontmatter, body };
  } catch {
    return null;
  }
}

function serializeMarkdownWithFrontmatter(frontmatter, body) {
  const yamlText = stringifyYaml(frontmatter, { lineWidth: 0 }).trimEnd();
  const cleanBody = String(body ?? "").startsWith("\n") ? body : `\n${body}`;
  return `---\n${yamlText}\n---${cleanBody.endsWith("\n") ? cleanBody : `${cleanBody}\n`}`;
}

function normalizeRelPath(p) {
  return String(p ?? "").replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\.\//, "");
}

function extractExistingProjectPaths(projectRoot, ...texts) {
  const found = [];
  const combined = texts.filter((t) => typeof t === "string" && t.length > 0).join("\n");
  const matches = combined.matchAll(/(?<![:/A-Za-z0-9_])((?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+(?:\.[A-Za-z0-9]{1,12})?)/g);
  for (const m of matches) {
    const cand = normalizeRelPath(m[1]).replace(/\.+$/, "");
    if (!cand || cand.startsWith("http") || cand.startsWith("ldvh-base/")) continue;
    const rootResolved = resolve(projectRoot);
    const abs = resolve(rootResolved, cand);
    const relToRoot = relative(rootResolved, abs);
    if (relToRoot === "" || relToRoot.startsWith("..") || isAbsolute(relToRoot)) continue;
    if (existsSync(abs) && !found.includes(cand)) {
      found.push(cand);
    }
  }
  return found;
}

async function listMdFiles(dirPath) {
  let entries;
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isFile() && e.name.endsWith(".md"))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b));
}

async function moveFileSafe(src, dest) {
  try {
    await rename(src, dest);
  } catch {
    await copyFile(src, dest);
    await unlink(src);
  }
}

function uniqueArchiveDest(archiveDir, fileName) {
  let target = join(archiveDir, fileName);
  if (!existsSync(target)) return target;
  const stem = fileName.replace(/\.md$/i, "");
  for (let i = 1; i < 1000; i += 1) {
    target = join(archiveDir, `${stem}-${i}.md`);
    if (!existsSync(target)) return target;
  }
  return join(archiveDir, `${stem}-${Date.now()}.md`);
}

/**
 * 面向存量 LDVH 仓库的幂等迁移工具（默认干跑；传 apply=true 时原子写盘并升级 Git Hook）。
 */
export async function runProjectMigration({
  projectRoot,
  dataPath,
  sourceRoot,
  apply = false,
  archiveReports = false,
} = {}) {
  if (typeof projectRoot !== "string" || projectRoot.trim() === "") {
    return { ok: false, error: { code: "invalid_request", message: "projectRoot is required" } };
  }
  const absRoot = resolve(projectRoot);
  const ldvhBase = join(absRoot, "ldvh-base");

  const intentsNormalized = [];
  const pathsSuggested = [];
  const deadPathPitfalls = [];
  const reportsArchived = [];

  // 1) 规范化存量 Intent 状态（open -> active, implemented -> done, discarded -> dropped）
  const intentsDir = join(ldvhBase, "intents");
  for (const fileName of await listMdFiles(intentsDir)) {
    const fullPath = join(intentsDir, fileName);
    const raw = await readFile(fullPath, "utf8");
    const parsed = splitMarkdownFrontmatter(raw);
    if (!parsed) continue;
    const oldStatus = parsed.frontmatter.status;
    const mapped = typeof oldStatus === "string" ? LEGACY_INTENT_STATUS_MAP[oldStatus] : undefined;
    if (mapped) {
      intentsNormalized.push({
        file: `ldvh-base/intents/${fileName}`,
        uid: parsed.frontmatter.object_uid ?? fileName,
        title: parsed.frontmatter.title ?? "",
        from: oldStatus,
        to: mapped,
      });
      if (apply) {
        const nextFm = { ...parsed.frontmatter, status: mapped };
        await writeFileAtomic(fullPath, serializeMarkdownWithFrontmatter(nextFm, parsed.body), "utf8");
      }
    }
  }

  // 2) 扫描 Pitfall & Norm：为无 paths 条目从 scope/trigger_signal 抽取仓内真实路径补全 paths，并检查死路径 Pitfall
  for (const [subDir, type] of [["pitfalls", "pitfall"], ["norms", "norm"]]) {
    const dir = join(ldvhBase, subDir);
    for (const fileName of await listMdFiles(dir)) {
      const fullPath = join(dir, fileName);
      const raw = await readFile(fullPath, "utf8");
      const parsed = splitMarkdownFrontmatter(raw);
      if (!parsed) continue;
      const fm = parsed.frontmatter;
      const existingPaths = Array.isArray(fm.paths)
        ? fm.paths.filter((p) => typeof p === "string" && p.trim().length > 0).map((p) => p.trim())
        : [];

      if (existingPaths.length === 0) {
        const suggested = extractExistingProjectPaths(absRoot, fm.scope, fm.trigger_signal);
        if (suggested.length > 0) {
          pathsSuggested.push({
            file: `ldvh-base/${subDir}/${fileName}`,
            type,
            uid: fm.object_uid ?? fileName,
            title: fm.title ?? "",
            paths: suggested,
          });
          if (apply) {
            const nextFm = { ...fm, paths: suggested };
            await writeFileAtomic(fullPath, serializeMarkdownWithFrontmatter(nextFm, parsed.body), "utf8");
          }
        }
      } else if (type === "pitfall" && fm.status === "active") {
        const literal = existingPaths.filter((p) => !/[*?{}[\]]/.test(p));
        if (literal.length > 0 && literal.length === existingPaths.length && literal.every((rel) => !existsSync(resolve(absRoot, rel)))) {
          deadPathPitfalls.push({
            file: `ldvh-base/pitfalls/${fileName}`,
            uid: fm.object_uid ?? fileName,
            title: fm.title ?? "",
            paths: literal,
          });
        }
      }
    }
  }

  // 3) 检查历史 ldvh-base/reports/*.md，按 --archive-reports 归档至 docs/archived-reports/
  const reportsDir = join(ldvhBase, "reports");
  const reportFiles = await listMdFiles(reportsDir);
  if (archiveReports && reportFiles.length > 0) {
    const archiveDir = join(absRoot, "docs", "archived-reports");
    if (apply) await mkdir(archiveDir, { recursive: true });
    for (const fileName of reportFiles) {
      const src = join(reportsDir, fileName);
      const dest = uniqueArchiveDest(archiveDir, fileName);
      reportsArchived.push({
        from: `ldvh-base/reports/${fileName}`,
        to: `docs/archived-reports/${basename(dest)}`,
      });
      if (apply) {
        await moveFileSafe(src, dest);
      }
    }
  }

  // 4) 检查与升级托管 Git Hook（prepare-commit-msg + commit-msg + pre-commit 至 HOOK_BUNDLE_VERSION）
  const hookUpgrade = { needed: false, upgraded: false, targetVersion: HOOK_BUNDLE_VERSION, state: "none" };
  if (dataPath) {
    const shared = resolveSharedGitGateRuntimePaths({ dataPath });
    const inspected = await inspectHook(absRoot, {
      expectedRunnerPath: shared.runnerPath,
      expectedWorkspaceRoot: shared.workspaceRoot,
    });
    hookUpgrade.state = inspected.state;
    const hooks = Array.isArray(inspected.hooks) ? inspected.hooks : [];
    const hasManaged = hooks.some((h) => h.state === "managed" || h.state === "outdated");
    const needsAny = inspected.state === "outdated"
      || (hasManaged && hooks.some((h) => h.state === "outdated" || h.state === "absent"));
    hookUpgrade.needed = needsAny;
    if (needsAny && apply) {
      const runtime = await ensureSharedGitGateRuntime({
        dataPath,
        sourceRoot: sourceRoot || resolve(import.meta.dirname, ".."),
        force: true,
      });
      const installed = await installHook({
        projectRoot: absRoot,
        runnerPath: runtime.runnerPath,
        workspaceRoot: runtime.workspaceRoot,
      });
      hookUpgrade.upgraded = Boolean(installed?.ok);
      if (!installed?.ok) {
        hookUpgrade.error = installed?.error?.message ?? "hook upgrade failed";
      }
    }
  }

  const changedCount = intentsNormalized.length
    + pathsSuggested.length
    + reportsArchived.length
    + (hookUpgrade.needed ? 1 : 0);

  return {
    ok: true,
    projectRoot: absRoot,
    applied: Boolean(apply),
    intentsNormalized,
    pathsSuggested,
    deadPathPitfalls,
    reportsArchived,
    reportsPendingCount: archiveReports ? 0 : reportFiles.length,
    hookUpgrade,
    changedCount,
  };
}
