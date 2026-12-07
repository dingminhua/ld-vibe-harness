#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { readFile } from "node:fs/promises";
import {
  inspectCandidate,
  installProject,
  readGovernedProjects,
  registerProjectFromEntry,
  unregisterProject,
  uninstallHook,
} from "../lib/governed-projects.js";
import { repairGovernedProjectHooks } from "../lib/hook-repair.js";
import { ensureSharedGitGateRuntime, resolveSharedGitGateRuntimePaths } from "../lib/shared-git-gate-runtime.js";
import { createDataPathResolver } from "../lib/data-paths.js";
import { appendGateEvent } from "../lib/gate-events.js";
import { runHostDoctor } from "../lib/host-doctor.js";
import { renderRecallEvaluation, runRecallEvaluation } from "../lib/recall-evaluation.js";
import { waitPendingAsk } from "../lib/pending-asks.js";
import { SUPPORTED_HOSTS, getHostAdapter, listHostAdapters } from "../adapters/_contract.js";

const packageRoot = resolve(dirname(dirname(fileURLToPath(import.meta.url))));
const runnerPath = join(packageRoot, "lib", "git-gate-runner.js");
const dataPath = createDataPathResolver();

async function recordCliEvent({ command, status, codes = [], detail = "", cwd = process.cwd(), durationMs }) {
  try {
    await appendGateEvent(dataPath, {
      tool: `cli:${command}`,
      status,
      codes,
      detail,
      cwd,
      durationMs,
      source: "cli",
    });
  } catch {
    // 诊断落账失败不得影响 CLI 主流程与退出码
  }
}

function valueAfter(args, flag) {
  const index = args.indexOf(flag);
  if (index === -1 || index + 1 >= args.length) return void 0;
  return args[index + 1];
}

function humanIntentRequired(what, flag) {
  return {
    ok: false,
    error: {
      code: "human_intent_required",
      message: `07 §5.6 requires explicit Human intent: ${what}, so re-run with ${flag} to record that a Human decided it`,
      details: { required_flag: flag },
    },
  };
}

function usage() {
  process.stderr.write(
    [
      "用法:",
      "  ldvh governed-project <list|inspect|install|uninstall-hook|repair-hooks|register|unregister> [--project ABSOLUTE_GIT_ROOT] [--id PROJECT_ID] [--human-confirmed]",
      "  ldvh host list",
      "  ldvh host inspect --host <antigravity|codex|dsh> [--target PATH]",
      "  ldvh host doctor --host <antigravity|codex|dsh> [--project GIT_WORKTREE] [--target PATH]",
      "  ldvh host setup --host <antigravity|codex|dsh> [--apply] [--target PATH] [--plugin（Codex）]",
      "  ldvh recall evaluate [--cases FILE --project GIT_WORKTREE] [--json]",
      "",
    ].join("\n"),
  );
}

async function runHostCommand(argv) {
  const command = argv[1];
  if (command === "list") {
    return {
      ok: true,
      hosts: listHostAdapters().map((adapter) => ({
        host: adapter.host,
        displayName: adapter.displayName,
        manifestPaths: adapter.manifestPaths,
        capabilities: adapter.capabilities,
      })),
    };
  }
  if (command !== "inspect" && command !== "setup" && command !== "doctor") return null;
  const hostName = valueAfter(argv, "--host");
  const adapter = hostName === void 0 ? null : getHostAdapter(hostName);
  if (adapter === null) {
    return {
      ok: false,
      error: { code: "unknown_host", message: `--host 必须是 ${SUPPORTED_HOSTS.join(" | ")} 之一` },
    };
  }
  const target = valueAfter(argv, "--target");
  if (command === "doctor") {
    const cwd = valueAfter(argv, "--project");
    const invalidOption = ["--target", "--project"].find((flag) => argv.includes(flag)
      && (!valueAfter(argv, flag) || valueAfter(argv, flag).startsWith("--")));
    if (invalidOption) return { ok: false, error: { code: "invalid_request", message: `${invalidOption} 需要一个路径` } };
    return runHostDoctor({ host: adapter.host, repoRoot: packageRoot, runnerPath, dataPath, cwd, target });
  }
  const options = { repoRoot: packageRoot };
  if (target !== void 0) {
    if (adapter.host === "codex") options.codexHome = target;
    else options.targetDir = target;
  }
  if (command === "inspect") return { ok: true, ...(await adapter.inspect(options)) };
  const native = argv.includes("--plugin") && adapter.host === "codex";
  const apply = argv.includes("--apply");
  const result = await adapter.install({ ...options, apply, native });
  let gitGateRuntime = null;
  if (apply && result?.ok !== false && adapter.host !== "dsh") {
    gitGateRuntime = await ensureSharedGitGateRuntime({
      dataPath,
      sourceRoot: packageRoot,
      force: true,
    });
  }
  return {
    ...result,
    ...(gitGateRuntime ? { gitGateRuntime } : {}),
    guide: adapter.describeSetup({ repoRoot: packageRoot }),
  };
}

async function main(argv) {
  const startedAt = Date.now();
  if (argv[0] === "review-ask-wait") {
    const requestId = valueAfter(argv, "--request-id");
    if (!requestId) {
      process.stderr.write("review-ask-wait requires --request-id\n");
      return 2;
    }
    const result = await waitPendingAsk(dataPath, requestId);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  }
  if (argv[0] === "recall" && argv[1] === "evaluate") {
    const casesFile = valueAfter(argv, "--cases");
    const cwd = valueAfter(argv, "--project");
    try {
      if (argv.includes("--cases") && (!casesFile || casesFile.startsWith("--"))) throw new Error("--cases 需要一个 JSON 文件");
      if (argv.includes("--project") && (!cwd || cwd.startsWith("--"))) throw new Error("--project 需要一个路径");
      if (cwd && !casesFile) throw new Error("--project 需与 --cases 一起提供");
      const result = await runRecallEvaluation(casesFile
        ? { projectRoot: resolve(cwd ?? "."), samples: JSON.parse((await readFile(casesFile, "utf8")).replace(/^\uFEFF/, "")) }
        : undefined);
      process.stdout.write(`${argv.includes("--json") ? JSON.stringify(result, null, 2) : renderRecallEvaluation(result)}\n`);
      return 0;
    } catch (error) {
      process.stderr.write(`LDVH 召回评测失败 ${String(error?.message ?? error)}\n`);
      return 1;
    }
  }
  if (argv[0] === "host") {
    const subcmd = argv[1];
    const result = await runHostCommand(argv);
    if (result === null) {
      usage();
      await recordCliEvent({
        command: "host/usage",
        status: "invalid_request",
        codes: ["cli_usage"],
        detail: argv.join(" "),
        durationMs: Date.now() - startedAt,
      });
      return 2;
    }
    const target = valueAfter(argv, "--target");
    if (subcmd !== "doctor") {
      await recordCliEvent({
        command: `host/${subcmd}`,
        status: result.ok
          ? "completed"
          : (result.error?.code === "unknown_host" ? "invalid_request" : "rejected"),
        codes: result.ok ? [] : [result.error?.code || "cli_error"],
        detail: result.ok ? "" : (result.error?.message || ""),
        cwd: target ?? process.cwd(),
        durationMs: Date.now() - startedAt,
      });
    }
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return result.ok ? 0 : 1;
  }
  if (argv[0] !== "governed-project") {
    usage();
    await recordCliEvent({
      command: "usage",
      status: "invalid_request",
      codes: ["cli_usage"],
      detail: argv.join(" "),
      durationMs: Date.now() - startedAt,
    });
    return 2;
  }
  const command = argv[1];
  const projectArg = valueAfter(argv, "--project");
  const eventCwd = projectArg ?? process.cwd();
  const sharedPaths = resolveSharedGitGateRuntimePaths({ dataPath });
  const inspectOptions = { expectedRunnerPath: sharedPaths.runnerPath, expectedWorkspaceRoot: sharedPaths.workspaceRoot };
  let result;
  if (command === "list") {
    result = await readGovernedProjects(dataPath, inspectOptions);
  } else if (command === "repair-hooks") {
    const project = projectArg;
    if (argv.includes("--project") && project === void 0) {
      usage();
      await recordCliEvent({
        command: "governed-project/repair-hooks",
        status: "invalid_request",
        codes: ["cli_usage"],
        detail: "missing --project value",
        cwd: eventCwd,
        durationMs: Date.now() - startedAt,
      });
      return 2;
    }
    result = await repairGovernedProjectHooks({
      dshHomePath: dataPath,
      sourceRoot: packageRoot,
      projectRoot: project,
      forceRuntimeSync: argv.includes("--force"),
    });
  } else {
    const project = projectArg;
    if (project === void 0) {
      usage();
      await recordCliEvent({
        command: `governed-project/${command || "usage"}`,
        status: "invalid_request",
        codes: ["cli_usage"],
        detail: argv.join(" "),
        cwd: eventCwd,
        durationMs: Date.now() - startedAt,
      });
      return 2;
    }
    if (command === "inspect") {
      result = await inspectCandidate(project, inspectOptions);
    } else if (command === "install") {
      const id = valueAfter(argv, "--id");
      if (id === void 0) {
        process.stderr.write("install requires --id PROJECT_ID\n");
        await recordCliEvent({
          command: "governed-project/install",
          status: "invalid_request",
          codes: ["cli_usage"],
          detail: "install requires --id PROJECT_ID",
          cwd: eventCwd,
          durationMs: Date.now() - startedAt,
        });
        return 2;
      }
      if (!argv.includes("--human-confirmed")) {
        result = humanIntentRequired("installation registers the project", "--human-confirmed");
      } else {
        const runtime = await ensureSharedGitGateRuntime({ dataPath, sourceRoot: packageRoot });
        result = await installProject(
          dataPath,
          {
            id,
            path: project,
            name: valueAfter(argv, "--name"),
            description: valueAfter(argv, "--description"),
          },
          { runnerPath: runtime.runnerPath, workspaceRoot: runtime.workspaceRoot },
        );
      }
    } else if (command === "uninstall-hook") {
      if (!argv.includes("--human-confirmed")) {
        result = humanIntentRequired("removing the managed Git hook weakens enforcement", "--human-confirmed");
      } else {
        result = await uninstallHook(project);
      }
    } else if (command === "register") {
      const id = valueAfter(argv, "--id");
      if (id === void 0) {
        process.stderr.write("register requires --id PROJECT_ID\n");
        await recordCliEvent({
          command: "governed-project/register",
          status: "invalid_request",
          codes: ["cli_usage"],
          detail: "register requires --id PROJECT_ID",
          cwd: eventCwd,
          durationMs: Date.now() - startedAt,
        });
        return 2;
      }
      if (!argv.includes("--human-confirmed")) {
        result = humanIntentRequired("registration changes who is governed", "--human-confirmed");
      } else {
        result = await registerProjectFromEntry(dataPath, {
          id,
          path: project,
          name: valueAfter(argv, "--name"),
          description: valueAfter(argv, "--description"),
        });
      }
    } else if (command === "unregister") {
      const id = valueAfter(argv, "--id");
      if (id === void 0) {
        process.stderr.write("unregister requires --id PROJECT_ID\n");
        await recordCliEvent({
          command: "governed-project/unregister",
          status: "invalid_request",
          codes: ["cli_usage"],
          detail: "unregister requires --id PROJECT_ID",
          cwd: eventCwd,
          durationMs: Date.now() - startedAt,
        });
        return 2;
      }
      if (!argv.includes("--human-confirmed")) {
        result = humanIntentRequired("cancellation changes who is governed", "--human-confirmed");
      } else {
        result = await unregisterProject(dataPath, {
          id,
          path: project,
          nextDefaultProjectId: valueAfter(argv, "--next-default"),
        });
      }
    } else {
      usage();
      await recordCliEvent({
        command: `governed-project/${command || "usage"}`,
        status: "invalid_request",
        codes: ["cli_usage"],
        detail: argv.join(" "),
        cwd: eventCwd,
        durationMs: Date.now() - startedAt,
      });
      return 2;
    }
  }
  const errorCode = result?.error?.code;
  await recordCliEvent({
    command: `governed-project/${command}`,
    status: result.ok
      ? "completed"
      : (errorCode === "human_intent_required" ? "needs_human_gate" : "rejected"),
    codes: result.ok ? [] : [errorCode || "cli_error"],
    detail: result.ok ? "" : (result.error?.message || ""),
    cwd: eventCwd,
    durationMs: Date.now() - startedAt,
  });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return result.ok ? 0 : 1;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  const argv = process.argv.slice(2);
  await recordCliEvent({
    command: argv.slice(0, 2).join("/") || "cli",
    status: "execution_error",
    codes: ["execution_error"],
    detail: String(error?.message ?? error),
    cwd: valueAfter(argv, "--project") ?? process.cwd(),
  });
  process.stderr.write(`${String(error?.stack || error)}\n`);
  process.exitCode = 1;
}
