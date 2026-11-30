import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { readGovernedProjects } from "./governed-projects.js";
import { installHook, resolveIdentity } from "./hook-manager.js";

const REPAIRABLE = Object.freeze(["absent", "outdated"]);

async function canonicalizePath(target) {
  try {
    return await realpath(target);
  } catch {
    return resolve(target);
  }
}

async function sameProjectPath(actual, expected) {
  if (typeof actual !== "string" || actual.length === 0) return false;
  if (typeof expected !== "string" || expected.length === 0) return false;
  const [a, b] = await Promise.all([canonicalizePath(actual), canonicalizePath(expected)]);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

async function repairProjectsList(projects, { runnerPath, workspaceRoot, logger } = {}) {
  const summary = { checked: 0, repaired: [], skipped: [], failed: [] };
  for (const project of projects) {
    const status = project.status;
    if (status?.error !== undefined) {
      summary.failed.push({ projectRoot: project.path ?? null, detail: status.error?.message ?? "inspection failed" });
      continue;
    }
    const hook = status?.hook;
    if (hook === undefined) continue;
    summary.checked += 1;
    if (hook.state === "managed") continue;
    if (!REPAIRABLE.includes(hook.state)) {
      summary.skipped.push({ projectRoot: status.projectRoot, state: hook.state, detail: hook.detail });
      continue;
    }
    try {
      const repaired = await installHook({ projectRoot: status.projectRoot, runnerPath, workspaceRoot });
      if (repaired.ok) {
        summary.repaired.push(status.projectRoot);
        logger?.info?.("[dsh-ldvh] repaired Git Hooks in %s (was %s)", status.projectRoot, hook.state);
      } else {
        summary.failed.push({ projectRoot: status.projectRoot, detail: repaired.error?.message ?? "install failed" });
        logger?.warn?.("[dsh-ldvh] Git Hook repair failed in %s: %s", status.projectRoot, repaired.error?.message ?? "install failed");
      }
    } catch (error) {
      summary.failed.push({ projectRoot: status.projectRoot, detail: String(error?.message ?? error) });
      logger?.warn?.("[dsh-ldvh] Git Hook repair threw in %s: %s", status.projectRoot, String(error?.message ?? error));
    }
  }

  for (const skip of summary.skipped) {
    logger?.warn?.("[dsh-ldvh] Git Hook not repaired in %s (%s): %s", skip.projectRoot, skip.state, skip.detail);
  }
  return summary;
}

export async function repairHooksOnStartup({ dshHomePath, runnerPath, workspaceRoot, logger } = {}) {
  let projects;
  try {
    const registration = await readGovernedProjects(dshHomePath, { expectedRunnerPath: runnerPath, expectedWorkspaceRoot: workspaceRoot });
    if (!registration.ok) {
      return { checked: 0, repaired: [], skipped: [], failed: [{ projectRoot: null, detail: registration.error?.message ?? "registration unavailable" }] };
    }
    projects = registration.value.projects;
  } catch (error) {
    return { checked: 0, repaired: [], skipped: [], failed: [{ projectRoot: null, detail: String(error?.message ?? error) }] };
  }

  return repairProjectsList(projects, { runnerPath, workspaceRoot, logger });
}

export async function repairGovernedProjectHooks({ dshHomePath, runnerPath, workspaceRoot, projectRoot, logger } = {}) {
  const registration = await readGovernedProjects(dshHomePath, { expectedRunnerPath: runnerPath, expectedWorkspaceRoot: workspaceRoot });
  if (!registration.ok) return registration;

  let targetProjects = registration.value.projects;
  if (typeof projectRoot === "string" && projectRoot.trim().length > 0) {
    let targetIdentity;
    try {
      targetIdentity = await resolveIdentity(projectRoot);
    } catch (error) {
      return { ok: false, error: { code: "candidate_invalid", message: String(error?.message ?? error) } };
    }
    const matched = [];
    for (const entry of targetProjects) {
      if (await sameProjectPath(entry.status?.projectRoot ?? entry.path, targetIdentity.projectRoot)) {
        matched.push(entry);
      }
    }
    if (matched.length === 0) {
      return {
        ok: false,
        error: {
          code: "not_registered",
          message: "project is not registered; use install --human-confirmed to govern a new project",
          details: { projectRoot: targetIdentity.projectRoot },
        },
      };
    }
    targetProjects = matched;
  }

  const summary = await repairProjectsList(targetProjects, { runnerPath, workspaceRoot, logger });
  if (summary.failed.length > 0) {
    return {
      ok: false,
      error: {
        code: "hook_repair_failed",
        message: summary.failed.map((failure) => failure.detail).join("; "),
        details: summary,
      },
    };
  }
  return { ok: true, value: summary };
}
