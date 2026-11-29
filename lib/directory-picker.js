import { execFile } from "node:child_process";
import { access, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const MAX_DIRECTORY_ENTRIES = 500;
const NATIVE_PICKER_TIMEOUT_MS = 120_000;
const WIN_HIDDEN_SYSTEM_NAMES = new Set(["$recycle.bin", "system volume information"]);

let nativePickerBusy = false;

function failure(code, message, details = {}) {
  return { ok: false, error: { code, message, details } };
}

function success(value) {
  return { ok: true, value };
}

async function exists(targetPath) {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function isDirectory(targetPath) {
  try {
    const info = await stat(targetPath);
    return info.isDirectory();
  } catch {
    return false;
  }
}

function expandTilde(rawPath) {
  if (typeof rawPath !== "string") return "";
  const trimmed = rawPath.trim();
  if (trimmed === "~") return homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return join(homedir(), trimmed.slice(2));
  }
  return trimmed;
}

async function detectRoots(platform = process.platform) {
  const home = homedir();
  const candidates = [{ id: "home", label: "主目录", labelEn: "Home", path: home, kind: "home" }];

  if (platform === "win32") {
    const letters = [];
    for (let code = 65; code <= 90; code += 1) {
      letters.push(`${String.fromCharCode(code)}:\\`);
    }
    const checks = await Promise.all(
      letters.map(async (drive) => ((await isDirectory(drive)) ? drive : null)),
    );
    for (const drive of checks) {
      if (drive !== null) {
        candidates.push({
          id: `drive-${drive[0].toLowerCase()}`,
          label: drive.slice(0, 2),
          labelEn: drive.slice(0, 2),
          path: drive,
          kind: "drive",
        });
      }
    }
    return candidates;
  }

  const posixRoots = platform === "darwin"
    ? [
        { id: "users", label: "/Users", labelEn: "/Users", path: "/Users", kind: "folder" },
        { id: "volumes", label: "Volumes", labelEn: "Volumes", path: "/Volumes", kind: "drive" },
        { id: "root", label: "/", labelEn: "/", path: "/", kind: "root" },
      ]
    : [
        { id: "root", label: "/", labelEn: "/", path: "/", kind: "root" },
        { id: "mnt", label: "/mnt", labelEn: "/mnt", path: "/mnt", kind: "drive" },
        { id: "media", label: "/media", labelEn: "/media", path: "/media", kind: "drive" },
      ];

  for (const item of posixRoots) {
    if (item.path !== home && (await isDirectory(item.path))) {
      candidates.push(item);
    }
  }
  return candidates;
}

function isHiddenDirectory(name, platform = process.platform) {
  if (name.startsWith(".")) return true;
  if (platform === "win32" && WIN_HIDDEN_SYSTEM_NAMES.has(name.toLowerCase())) {
    return true;
  }
  return false;
}

/**
 * 列出指定本地目录的子目录列表及系统快捷根目录，并标记是否存在 .git 目录。
 */
export async function listLocalDirectories({ path: targetPath, showHidden = false } = {}) {
  const platform = process.platform;
  const homeDir = homedir();
  const expanded = expandTilde(targetPath);
  const resolved = expanded.length > 0 ? resolve(expanded) : homeDir;

  let targetStat;
  try {
    targetStat = await stat(resolved);
  } catch (error) {
    if (error?.code === "ENOENT") {
      return failure("not_found", `目录不存在：${resolved}`, { path: resolved });
    }
    return failure("fs_error", String(error?.message ?? error), { path: resolved });
  }

  if (!targetStat.isDirectory()) {
    return failure("not_a_directory", `目标路径不是目录：${resolved}`, { path: resolved });
  }

  let dirEntries;
  try {
    dirEntries = await readdir(resolved, { withFileTypes: true });
  } catch (error) {
    return failure("fs_error", String(error?.message ?? error), { path: resolved });
  }

  const candidateDirs = [];
  for (const entry of dirEntries) {
    const name = entry.name;
    if (showHidden !== true && isHiddenDirectory(name, platform)) {
      continue;
    }
    if (entry.isDirectory()) {
      candidateDirs.push(name);
      continue;
    }
    if (entry.isSymbolicLink() && (await isDirectory(join(resolved, name)))) {
      candidateDirs.push(name);
    }
  }

  candidateDirs.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  const truncated = candidateDirs.length > MAX_DIRECTORY_ENTRIES;
  const sliced = truncated ? candidateDirs.slice(0, MAX_DIRECTORY_ENTRIES) : candidateDirs;

  const [roots, currentIsGit, entries] = await Promise.all([
    detectRoots(platform),
    exists(join(resolved, ".git")),
    Promise.all(
      sliced.map(async (name) => {
        const fullPath = join(resolved, name);
        return {
          name,
          path: fullPath,
          isGitRepo: await exists(join(fullPath, ".git")),
        };
      }),
    ),
  ]);

  const parent = dirname(resolved);
  const parentPath = parent !== resolved ? parent : null;

  return success({
    platform,
    currentPath: resolved,
    parentPath,
    homeDir,
    isGitRepo: currentIsGit,
    roots,
    entries,
    truncated,
  });
}

/**
 * 规范化系统原生文件夹选择器返回的路径，去除尾部多余分隔符（保留 / 与盘符根 C:\）。
 */
export function normalizePickedPath(raw, platform = process.platform) {
  if (typeof raw !== "string") return "";
  let trimmed = raw.trim();
  if (!trimmed) return "";

  if (platform === "win32") {
    if (/^[A-Za-z]:[\\/]?$/.test(trimmed)) {
      return `${trimmed[0].toUpperCase()}:\\`;
    }
    while (trimmed.length > 3 && (trimmed.endsWith("\\") || trimmed.endsWith("/"))) {
      trimmed = trimmed.slice(0, -1);
    }
    return trimmed;
  }

  if (trimmed === "/") return "/";
  while (trimmed.length > 1 && trimmed.endsWith("/")) {
    trimmed = trimmed.slice(0, -1);
  }
  return trimmed;
}

/**
 * 构造跨平台系统原生目录选择命令，所有动态参数均通过 argv 或环境变量传递以防命令注入。
 */
export function buildNativePickerCommand({
  platform = process.platform,
  initialPath = "",
  title = "选择本地 Git 仓库目录",
} = {}) {
  const safeInitial = typeof initialPath === "string" ? initialPath.trim() : "";
  const safeTitle = typeof title === "string" && title.trim().length > 0
    ? title.trim()
    : "选择本地 Git 仓库目录";

  if (platform === "darwin") {
    const script = [
      "on run argv",
      "  set promptText to item 1 of argv",
      "  set initialPosix to item 2 of argv",
      "  activate",
      "  if initialPosix is not \"\" then",
      "    try",
      "      set chosen to choose folder with prompt promptText default location (POSIX file initialPosix)",
      "    on error errMsg number errNum",
      "      if errNum is -128 then error errMsg number -128",
      "      set chosen to choose folder with prompt promptText",
      "    end try",
      "  else",
      "    set chosen to choose folder with prompt promptText",
      "  end if",
      "  return POSIX path of chosen",
      "end run",
    ].join("\n");
    return {
      command: "osascript",
      args: ["-e", script, safeTitle, safeInitial],
      env: {},
    };
  }

  if (platform === "win32") {
    const psScript = [
      "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
      "Add-Type -AssemblyName System.Windows.Forms | Out-Null",
      "$owner = New-Object System.Windows.Forms.Form",
      "$owner.TopMost = $true",
      "$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual",
      "$owner.Location = New-Object System.Drawing.Point(-32000, -32000)",
      "$owner.Size = New-Object System.Drawing.Size(1, 1)",
      "$owner.ShowInTaskbar = $false",
      "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog",
      "$dialog.Description = $env:LDVH_PICKER_TITLE",
      "$dialog.UseDescriptionForTitle = $true",
      "$dialog.ShowNewFolderButton = $false",
      "if ($env:LDVH_PICKER_INITIAL -and (Test-Path -LiteralPath $env:LDVH_PICKER_INITIAL -PathType Container)) {",
      "  $dialog.SelectedPath = $env:LDVH_PICKER_INITIAL",
      "}",
      "$owner.Show()",
      "$owner.Activate()",
      "$result = $dialog.ShowDialog($owner)",
      "$selected = if ($result -eq [System.Windows.Forms.DialogResult]::OK) { $dialog.SelectedPath } else { '' }",
      "$dialog.Dispose()",
      "$owner.Close()",
      "$owner.Dispose()",
      "if ($selected) { [Console]::WriteLine($selected) }",
    ].join("; ");
    return {
      command: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-STA", "-Command", psScript],
      env: {
        LDVH_PICKER_TITLE: safeTitle,
        LDVH_PICKER_INITIAL: safeInitial,
      },
    };
  }

  const zenityArgs = ["--file-selection", "--directory", `--title=${safeTitle}`];
  if (safeInitial) {
    zenityArgs.push(`--filename=${safeInitial.endsWith("/") ? safeInitial : `${safeInitial}/`}`);
  }
  const kdialogArgs = ["--getexistingdirectory", safeInitial || homedir(), "--title", safeTitle];
  return {
    command: "zenity",
    args: zenityArgs,
    env: {},
    fallback: {
      command: "kdialog",
      args: kdialogArgs,
      env: {},
    },
  };
}

/**
 * 判断系统原生文件夹对话框的错误是否属于用户主动取消。
 */
export function isNativePickerCancelError(error, platform = process.platform) {
  if (!error || error.code === "ENOENT") return false;
  const stderr = typeof error.stderr === "string" ? error.stderr : "";
  const message = typeof error.message === "string" ? error.message : "";
  const combined = `${stderr}\n${message}`;

  if (platform === "darwin") {
    return (error.code === 1 || Number(error.code) === 1)
      && (combined.includes("-128") || /user canceled/i.test(combined));
  }
  if (platform === "linux") {
    return error.code === 1 || Number(error.code) === 1;
  }
  return false;
}

async function runPickerSpec(spec) {
  const { stdout } = await execFileAsync(spec.command, spec.args, {
    env: { ...process.env, ...spec.env },
    timeout: NATIVE_PICKER_TIMEOUT_MS,
    windowsHide: false,
  });
  return stdout;
}

/**
 * 调起宿主系统原生目录选择器弹窗，返回选定路径或用户取消状态。
 */
export async function pickNativeDirectory({ initialPath = "", title = "选择本地 Git 仓库目录" } = {}) {
  if (nativePickerBusy) {
    return failure("picker_busy", "系统目录选择器已打开，请先完成或取消当前选择");
  }

  let validInitial = "";
  const expanded = expandTilde(initialPath);
  if (expanded.length > 0) {
    const candidate = resolve(expanded);
    if (await isDirectory(candidate)) {
      validInitial = candidate;
    }
  }

  const platform = process.platform;
  const spec = buildNativePickerCommand({ platform, initialPath: validInitial, title });

  nativePickerBusy = true;
  try {
    let stdout;
    try {
      stdout = await runPickerSpec(spec);
    } catch (error) {
      if (error?.code === "ENOENT" && spec.fallback) {
        try {
          stdout = await runPickerSpec(spec.fallback);
        } catch (fallbackError) {
          if (isNativePickerCancelError(fallbackError, platform)) {
            return success({ cancelled: true, path: null });
          }
          if (fallbackError?.code === "ENOENT") {
            return failure("native_picker_unavailable", "当前系统未安装图形目录选择器（zenity / kdialog），请使用内置目录浏览器");
          }
          return failure("native_picker_failed", String(fallbackError?.message ?? fallbackError));
        }
      } else if (isNativePickerCancelError(error, platform)) {
        return success({ cancelled: true, path: null });
      } else if (error?.code === "ENOENT") {
        return failure("native_picker_unavailable", "当前系统无法调起原生目录选择器，请使用内置目录浏览器");
      } else {
        return failure("native_picker_failed", String(error?.message ?? error));
      }
    }

    const picked = normalizePickedPath(stdout, platform);
    if (!picked) {
      return success({ cancelled: true, path: null });
    }
    return success({ cancelled: false, path: picked });
  } finally {
    nativePickerBusy = false;
  }
}
