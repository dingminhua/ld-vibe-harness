import { inspectCandidate, installProject, readGovernedProjects, unregisterProject, uninstallHook } from "./governed-projects.js";
import { readGovernedProjectsWithColors, updateProjectColor } from "./web-preferences.js";
import { pickNativeDirectory } from "./directory-picker.js";
import { ensureSharedGitGateRuntime, resolveSharedGitGateRuntimePaths } from "./shared-git-gate-runtime.js";

function json(res, statusCode, body) {
  res.statusCode = statusCode;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024) throw new Error("request body is too large");
    chunks.push(chunk);
  }
  return chunks.length === 0 ? {} : JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function createGovernanceHandler(options) {
  const hasExplicitRunner = typeof options?.runnerPath === "string" && options.runnerPath.length > 0;
  const resolveInspectOptions = () => {
    if (hasExplicitRunner) {
      return {
        expectedRunnerPath: options.runnerPath,
        expectedWorkspaceRoot: options.workspaceRoot,
      };
    }
    if (typeof options?.sourceRoot === "string" && options.sourceRoot.length > 0) {
      const runtimePaths = resolveSharedGitGateRuntimePaths({ dataPath: options.dshHomePath });
      return {
        expectedRunnerPath: runtimePaths.runnerPath,
        expectedWorkspaceRoot: runtimePaths.workspaceRoot,
      };
    }
    return {};
  };
  return async function governanceHandler(req, res) {
    const parsedUrl = new URL(req.url ?? "/", "http://ldvh.local");
    const rawPath = parsedUrl.pathname;
    const prefix = "/ldvh/api";
    const path = rawPath === prefix ? "/" : (rawPath.startsWith(`${prefix}/`) ? rawPath.slice(prefix.length) : rawPath);
    try {
      if (path === "/fs/pick-directory" && req.method === "POST") {
        const input = await readJson(req);
        return json(
          res,
          200,
          await pickNativeDirectory({
            initialPath: typeof input?.initialPath === "string" ? input.initialPath : "",
            title: typeof input?.title === "string" ? input.title : undefined,
          }),
        );
      }
      if (path === "/governed-projects" && req.method === "GET") return json(res, 200, await readGovernedProjects(options.dshHomePath, resolveInspectOptions()));
      if (path === "/governed-projects/with-colors" && req.method === "GET") return json(res, 200, await readGovernedProjectsWithColors(options.dshHomePath, resolveInspectOptions()));
      if (path === "/governed-projects/color" && req.method === "POST") {
        const input = await readJson(req);
        return json(res, 200, await updateProjectColor(options.dshHomePath, input.projectId, input.color === undefined ? null : input.color, resolveInspectOptions()));
      }
      if (path === "/governed-projects/inspect" && req.method === "POST") {
        const input = await readJson(req);
        return json(res, 200, await inspectCandidate(input.path, resolveInspectOptions()));
      }
      if (path === "/governed-projects/install" && req.method === "POST") {
        const input = await readJson(req);
        if (input?.human_confirmed !== true) {
          return json(res, 200, { ok: false, error: { code: "human_intent_required", message: "07 §5.6 requires explicit Human intent: the request must carry human_confirmed: true", details: { field: "human_confirmed" } } });
        }
        const runtime = !hasExplicitRunner && typeof options?.sourceRoot === "string" && options.sourceRoot.length > 0
          ? await ensureSharedGitGateRuntime({ dataPath: options.dshHomePath, sourceRoot: options.sourceRoot })
          : { runnerPath: options.runnerPath, workspaceRoot: options.workspaceRoot };
        return json(res, 200, await installProject(options.dshHomePath, input, { runnerPath: runtime.runnerPath, workspaceRoot: runtime.workspaceRoot }));
      }
      if (path === "/governed-projects/uninstall-hook" && req.method === "POST") {
        const input = await readJson(req);
        if (input?.human_confirmed !== true) {
          return json(res, 200, { ok: false, error: { code: "human_intent_required", message: "07 §5.6 requires explicit Human intent: the request must carry human_confirmed: true", details: { field: "human_confirmed" } } });
        }
        return json(res, 200, await uninstallHook(input.path));
      }
      if (path === "/governed-projects/unregister" && req.method === "POST") {
        const input = await readJson(req);
        if (input?.human_confirmed !== true) {
          return json(res, 200, { ok: false, error: { code: "human_intent_required", message: "07 §5.6 requires explicit Human intent: the request must carry human_confirmed: true", details: { field: "human_confirmed" } } });
        }
        return json(res, 200, await unregisterProject(options.dshHomePath, input));
      }
      return false;
    } catch (error) {
      return json(res, 400, { ok: false, error: { code: "request_failed", message: String(error?.message || error), details: {} } });
    }
  };
}
