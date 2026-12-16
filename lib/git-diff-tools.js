import { realpath } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { defineTool } from "./define-tool.js";
import { toParameterSpec } from "./parameter-spec-adapter.js";
import { resolveGovernanceScope } from "./governance-scope.js";
import { resolveGitCommonDir } from "./governed-projects.js";
import { cleanGitEnvironment } from "./commit-validation.js";

const execFileAsync = promisify(execFile);

const OPERATIONS = Object.freeze({
  "git-diff-read": {
    toolName: "ldvh_git_diff_read",
    summary: "只读查看受管辖仓库的 git diff / show / status / log（内置无 shell 白名单执行，供复核代理与主控按需查看变更）。",
    effect: "read",
  },
});

const DEFAULT_MAX_BYTES = 65_536;
const MAX_ALLOWED_BYTES = 262_144;
const DEFAULT_LOG_LIMIT = 10;
const MAX_LOG_LIMIT = 30;
const GIT_TIMEOUT_MS = 10_000;

function envelope(operationKey, outcome, fields) {
  return { operation_key: operationKey, outcome, ...fields };
}

function invalidRequest(message, requested = null) {
  return envelope("git-diff-read", "invalid_request", {
    result: null,
    scope: { requested, completed: [], not_completed: ["git-diff-read"] },
    sources: [],
    gaps: [message],
    verification: { checks: [], passed: false },
    follow_up: [],
  });
}

function isSafeRefToken(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 200) return false;
  if (trimmed.startsWith("-") || (/[\s\0~^:?*[\\]/.test(trimmed) && !/^[A-Za-z0-9._/~^@{}-]+$/.test(trimmed))) {
    return false;
  }
  return !trimmed.startsWith("-") && !trimmed.includes("..") && !/[\r\n\0]/.test(trimmed);
}

function isSafeDiffRangeToken(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 200) return false;
  if (trimmed.startsWith("-") || /[\r\n\0\s]/.test(trimmed)) return false;
  return /^[A-Za-z0-9._/~^@{}-]+$/.test(trimmed);
}

function sanitizePathList(rawPaths) {
  if (rawPaths === undefined) return { ok: true, paths: [] };
  if (!Array.isArray(rawPaths)) {
    return { ok: false, reason: "paths 必须为字符串数组" };
  }
  const clean = [];
  for (const item of rawPaths) {
    if (typeof item !== "string") return { ok: false, reason: "paths 成员必须为非空字符串" };
    const trimmed = item.trim();
    if (
      trimmed.length === 0
      || trimmed.startsWith("-")
      || trimmed.startsWith(":(")
      || trimmed.split(/[\\/]/).includes("..")
      || /[\r\n\0]/.test(trimmed)
    ) {
      return { ok: false, reason: `非法路径参数: ${JSON.stringify(item)}` };
    }
    clean.push(trimmed);
  }
  return { ok: true, paths: clean };
}

async function resolveWorktree(project, cwd) {
  const { stdout } = await execFileAsync("git", ["--no-optional-locks", "-C", cwd, "rev-parse", "--show-toplevel"], {
    encoding: "utf8",
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: 4 * 1024 * 1024,
    env: cleanGitEnvironment({ GIT_NO_REPLACE_OBJECTS: "1" }),
  });
  const worktree = await realpath(stdout.replace(/\r?\n$/, ""));
  if (worktree === await realpath(project.path)) return worktree;
  const [currentCommonDir, projectCommonDir] = await Promise.all([
    resolveGitCommonDir(worktree),
    resolveGitCommonDir(project.path),
  ]);
  if (currentCommonDir !== projectCommonDir) {
    throw new Error("当前 Git 工作树不属于登记的受管辖项目。");
  }
  return worktree;
}

function truncateUtf8(text, maxBytes) {
  const buf = Buffer.from(text, "utf8");
  if (buf.byteLength <= maxBytes) {
    return { text, truncated: false, totalBytes: buf.byteLength };
  }
  let end = maxBytes;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
  return {
    text: `${buf.subarray(0, end).toString("utf8")}\n...(输出已按 ${maxBytes} 字节截断，请传 paths 缩小范围)`,
    truncated: true,
    totalBytes: buf.byteLength,
  };
}

async function executeGitDiffRead(args, exec, deps) {
  const mode = args?.mode ?? "diff";
  if (!["diff", "show", "status", "log"].includes(mode)) {
    return invalidRequest(`mode 必须为 diff | show | status | log 之一，收到 ${JSON.stringify(mode)}`, mode);
  }

  const pathsCheck = sanitizePathList(args?.paths);
  if (!pathsCheck.ok) {
    return invalidRequest(pathsCheck.reason, mode);
  }

  const rawMaxBytes = args?.max_bytes;
  let maxBytes = DEFAULT_MAX_BYTES;
  if (rawMaxBytes !== undefined) {
    if (!Number.isInteger(rawMaxBytes) || rawMaxBytes < 256 || rawMaxBytes > MAX_ALLOWED_BYTES) {
      return invalidRequest(`max_bytes 必须为 256 到 ${MAX_ALLOWED_BYTES} 之间的整数`, mode);
    }
    maxBytes = rawMaxBytes;
  }

  const cwd = exec?.agent?.session?.header?.cwd;
  const scope = await resolveGovernanceScope(deps.dshHomePath, cwd);
  if (scope.state !== "governed") {
    return envelope("git-diff-read", "unavailable", {
      result: null,
      scope: { requested: mode, completed: [], not_completed: [mode] },
      sources: [],
      gaps: [`governance state is ${scope.state}: ldvh_git_diff_read serves governed projects only`],
      verification: { checks: ["governance-scope"], passed: false },
      follow_up: [],
    });
  }

  let worktree;
  try {
    worktree = await resolveWorktree(scope.project, cwd);
  } catch (error) {
    return envelope("git-diff-read", "rejected", {
      result: null,
      scope: { requested: mode, completed: [], not_completed: [mode] },
      sources: [],
      gaps: [String(error?.message ?? error)],
      verification: { checks: ["worktree-scope"], passed: false },
      follow_up: [],
    });
  }

  const gitArgs = ["--no-optional-locks", "-C", worktree];
  if (mode === "diff") {
    gitArgs.push("diff", "--no-ext-diff", "--no-textconv");
    if (args?.staged === true && args?.head_ref !== undefined) {
      return invalidRequest("staged 与 head_ref 不能同时指定", mode);
    }
    if (args?.staged === true) {
      gitArgs.push("--cached");
    }
    if (args?.base_ref !== undefined) {
      if (!isSafeDiffRangeToken(args.base_ref)) return invalidRequest("base_ref 包含非法字符或以 - 开头", mode);
      if (args?.head_ref !== undefined) {
        if (!isSafeDiffRangeToken(args.head_ref)) return invalidRequest("head_ref 包含非法字符或以 - 开头", mode);
        gitArgs.push(`${args.base_ref.trim()}...${args.head_ref.trim()}`);
      } else {
        gitArgs.push(args.base_ref.trim());
      }
    } else if (args?.head_ref !== undefined) {
      return invalidRequest("传递 head_ref 时必须同时提供 base_ref", mode);
    }
    if (pathsCheck.paths.length > 0) gitArgs.push("--", ...pathsCheck.paths);
  } else if (mode === "show") {
    const commit = typeof args?.commit === "string" && args.commit.trim().length > 0 ? args.commit.trim() : "HEAD";
    if (!isSafeDiffRangeToken(commit) || !isSafeRefToken(commit)) {
      return invalidRequest("commit 引用不合法或以 - 开头", mode);
    }
    gitArgs.push("show", "--no-ext-diff", "--no-textconv", "--stat", "--patch", commit);
    if (pathsCheck.paths.length > 0) gitArgs.push("--", ...pathsCheck.paths);
  } else if (mode === "status") {
    gitArgs.push("status", "--short", "--branch");
    if (pathsCheck.paths.length > 0) gitArgs.push("--", ...pathsCheck.paths);
  } else if (mode === "log") {
    let limit = DEFAULT_LOG_LIMIT;
    if (args?.limit !== undefined) {
      if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > MAX_LOG_LIMIT) {
        return invalidRequest(`log limit 必须为 1 到 ${MAX_LOG_LIMIT} 之间的整数`, mode);
      }
      limit = args.limit;
    }
    gitArgs.push("log", `-n`, String(limit), "--oneline", "--decorate=short");
    if (pathsCheck.paths.length > 0) gitArgs.push("--", ...pathsCheck.paths);
  }

  try {
    const { stdout } = await execFileAsync("git", gitArgs, {
      encoding: "utf8",
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
      env: cleanGitEnvironment({ GIT_NO_REPLACE_OBJECTS: "1" }),
    });
    const clipped = truncateUtf8(stdout, maxBytes);
    return envelope("git-diff-read", "completed", {
      result: {
        mode,
        worktree,
        output: clipped.text,
        truncated: clipped.truncated,
        total_bytes: clipped.totalBytes,
      },
      scope: { requested: mode, completed: [mode], not_completed: [] },
      sources: [{ kind: "git-worktree", path: worktree }],
      gaps: [],
      verification: { checks: ["governance-scope", "git-readonly-whitelist"], passed: true },
      follow_up: [],
    });
  } catch (error) {
    return envelope("git-diff-read", "rejected", {
      result: null,
      scope: { requested: mode, completed: [], not_completed: [mode] },
      sources: [{ kind: "git-worktree", path: worktree }],
      gaps: [String(error?.stderr || error?.message || error).trim()],
      verification: { checks: ["git-exec"], passed: false },
      follow_up: [],
    });
  }
}

function renderEnvelope(value) {
  const env = value?.envelope ?? {};
  const lines = [`LDVH git-diff-read: ${env.outcome ?? "unknown"}`];
  if (env.result?.mode !== undefined) {
    lines.push(`mode: ${env.result.mode} | bytes: ${env.result.total_bytes}${env.result.truncated ? " (truncated)" : ""}`);
  }
  if (typeof env.result?.output === "string") {
    lines.push("", env.result.output || "(无输出)");
  }
  for (const gap of env.gaps ?? []) {
    lines.push(`gap: ${typeof gap === "string" ? gap : JSON.stringify(gap)}`);
  }
  return [{ type: "text", text: lines.join("\n") }];
}

const OUTPUT_SCHEMA = { type: "object", additionalProperties: true };

function parameterSchema() {
  return {
    type: "object",
    properties: {
      mode: {
        type: "string",
        enum: ["diff", "show", "status", "log"],
        description: "只读查看模式，默认 diff。",
      },
      staged: {
        type: "boolean",
        description: "mode=diff 时为 true 则查看暂存区（--cached）；否则查看工作区未暂存变更。",
      },
      base_ref: {
        type: "string",
        description: "mode=diff 时的对比基准引用（如 HEAD、main 或 commit SHA）；不得以 - 开头。",
      },
      head_ref: {
        type: "string",
        description: "mode=diff 时的对比目标引用（须配合 base_ref 使用，按 base_ref...head_ref 比较）。",
      },
      commit: {
        type: "string",
        description: "mode=show 时查看的提交引用，默认 HEAD。",
      },
      paths: {
        type: "array",
        items: { type: "string" },
        description: "可选路径过滤数组（经 -- 分隔传给 git，缩小输出范围）。",
      },
      limit: {
        type: "number",
        description: `mode=log 时返回的提交条数（1–${MAX_LOG_LIMIT}，默认 ${DEFAULT_LOG_LIMIT}）。`,
      },
      max_bytes: {
        type: "number",
        description: `返回文本最大字节数（256–${MAX_ALLOWED_BYTES}，默认 ${DEFAULT_MAX_BYTES}）。`,
      },
    },
    additionalProperties: false,
  };
}

export function registerGitDiffTools(ctx, deps) {
  const op = OPERATIONS["git-diff-read"];
  const descriptor = defineTool({
    name: op.toolName,
    description: op.summary,
    parameters: toParameterSpec(parameterSchema()),
    timeoutMs: 30000,
    async execute(args, exec) {
      try {
        const result = await executeGitDiffRead(args, exec, deps);
        return { envelope: JSON.parse(JSON.stringify(result)) };
      } catch (error) {
        return {
          envelope: envelope("git-diff-read", "execution_error", {
            result: null,
            scope: { requested: null, completed: [], not_completed: ["git-diff-read"] },
            sources: [],
            gaps: [String(error?.message ?? error)],
            verification: { checks: [], passed: false },
            follow_up: [],
          }),
        };
      }
    },
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_args, value) => renderEnvelope(value),
    },
  });
  return ctx.tools.register(descriptor);
}

export { OPERATIONS };
