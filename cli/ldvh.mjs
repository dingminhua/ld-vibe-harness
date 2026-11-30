#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import {
  inspectCandidate,
  installProject,
  readGovernedProjects,
  registerProjectFromEntry,
  unregisterProject,
  uninstallHook,
} from "../lib/governed-projects.js";
import { repairGovernedProjectHooks } from "../lib/hook-repair.js";
import { createDataPathResolver } from "../lib/data-paths.js";
import { SUPPORTED_HOSTS, getHostAdapter, listHostAdapters } from "../adapters/_contract.js";

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const runnerPath = fileURLToPath(new URL("../lib/git-gate-runner.js", import.meta.url));
const dataPath = createDataPathResolver();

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
      "  ldvh host setup --host <antigravity|codex|dsh> [--apply] [--target PATH]",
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
  if (command !== "inspect" && command !== "setup") return null;
  const hostName = valueAfter(argv, "--host");
  const adapter = hostName === void 0 ? null : getHostAdapter(hostName);
  if (adapter === null) {
    return {
      ok: false,
      error: { code: "unknown_host", message: `--host 必须是 ${SUPPORTED_HOSTS.join(" | ")} 之一` },
    };
  }
  const target = valueAfter(argv, "--target");
  const options = { repoRoot: packageRoot };
  if (target !== void 0) {
    if (adapter.host === "codex") options.codexHome = target;
    else options.targetDir = target;
  }
  if (command === "inspect") return { ok: true, ...(await adapter.inspect(options)) };
  const result = await adapter.install({ ...options, apply: argv.includes("--apply") });
  return { ...result, guide: adapter.describeSetup({ repoRoot: packageRoot }) };
}

async function main(argv) {
  if (argv[0] === "host") {
    const result = await runHostCommand(argv);
    if (result === null) {
      usage();
      return 2;
    }
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return result.ok ? 0 : 1;
  }
  if (argv[0] !== "governed-project") {
    usage();
    return 2;
  }
  const command = argv[1];
  const inspectOptions = { expectedRunnerPath: runnerPath, expectedWorkspaceRoot: packageRoot };
  let result;
  if (command === "list") {
    result = await readGovernedProjects(dataPath, inspectOptions);
  } else if (command === "repair-hooks") {
    const project = valueAfter(argv, "--project");
    if (argv.includes("--project") && project === void 0) {
      usage();
      return 2;
    }
    result = await repairGovernedProjectHooks({
      dshHomePath: dataPath,
      runnerPath,
      workspaceRoot: packageRoot,
      projectRoot: project,
    });
  } else {
    const project = valueAfter(argv, "--project");
    if (project === void 0) {
      usage();
      return 2;
    }
    if (command === "inspect") {
      result = await inspectCandidate(project, inspectOptions);
    } else if (command === "install") {
      const id = valueAfter(argv, "--id");
      if (id === void 0) {
        process.stderr.write("install requires --id PROJECT_ID\n");
        return 2;
      }
      if (!argv.includes("--human-confirmed")) {
        result = humanIntentRequired("installation registers the project", "--human-confirmed");
      } else {
        result = await installProject(
          dataPath,
          {
            id,
            path: project,
            name: valueAfter(argv, "--name"),
            description: valueAfter(argv, "--description"),
          },
          { runnerPath, workspaceRoot: packageRoot },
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
      return 2;
    }
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return result.ok ? 0 : 1;
}

process.exitCode = await main(process.argv.slice(2));
