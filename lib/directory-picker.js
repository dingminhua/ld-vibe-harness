import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const NATIVE_PICKER_TIMEOUT_MS = 120_000;
const WIN_PICKED_PREFIX = "LDVH_PICKED=";

let nativePickerBusy = false;

function failure(code, message, details = {}) {
  return { ok: false, error: { code, message, details } };
}

function success(value) {
  return { ok: true, value };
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
 * 从原生选择框标准输出中提取路径；Windows 端过滤 CLIXML 等无关输出，仅取 LDVH_PICKED= 标记行。
 */
export function parsePickerStdout(stdout, platform = process.platform) {
  if (typeof stdout !== "string" || !stdout) return "";
  if (platform === "win32") {
    const lines = stdout.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i].trim();
      if (line.startsWith(WIN_PICKED_PREFIX)) {
        return normalizePickedPath(line.slice(WIN_PICKED_PREFIX.length), platform);
      }
    }
    return "";
  }
  return normalizePickedPath(stdout, platform);
}

function buildWindowsPickerScript() {
  return [
    "$ProgressPreference = 'SilentlyContinue'",
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
    "Add-Type -AssemblyName System.Windows.Forms | Out-Null",
    "$cs = @'",
    "using System;",
    "using System.Runtime.InteropServices;",
    "public static class LdvhFolderPicker {",
    "  [DllImport(\"shell32.dll\", CharSet = CharSet.Unicode, PreserveSig = true)]",
    "  private static extern int SHCreateItemFromParsingName(string pszPath, IntPtr pbc, ref Guid riid, out IShellItem ppv);",
    "  [ComImport, Guid(\"DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7\")]",
    "  private class FileOpenDialogClass {}",
    "  [ComImport, Guid(\"42f85136-db7e-439c-85f1-e4075d135fc8\"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]",
    "  private interface IFileOpenDialog {",
    "    [PreserveSig] int Show(IntPtr hwndOwner);",
    "    void SetFileTypes(); void SetFileTypeIndex(); void GetFileTypeIndex(); void Advise(); void Unadvise();",
    "    void SetOptions(uint fos);",
    "    void GetOptions(out uint pfos);",
    "    void SetDefaultFolder(IShellItem psi);",
    "    void SetFolder(IShellItem psi);",
    "    void GetFolder(out IShellItem ppsi);",
    "    void GetCurrentSelection(out IShellItem ppsi);",
    "    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string pszName);",
    "    void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string pszName);",
    "    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string pszTitle);",
    "    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string pszText);",
    "    void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string pszLabel);",
    "    void GetResult(out IShellItem ppsi);",
    "  }",
    "  [ComImport, Guid(\"43826d1e-e718-42ee-bc55-a1e261c37bfe\"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]",
    "  private interface IShellItem {",
    "    void BindToHandler(); void GetParent();",
    "    void GetDisplayName(uint sigdnName, [MarshalAs(UnmanagedType.LPWStr)] out string ppszName);",
    "    void GetAttributes(); void Compare();",
    "  }",
    "  public static string Pick(IntPtr owner, string title, string initialDir) {",
    "    var dialog = (IFileOpenDialog)new FileOpenDialogClass();",
    "    try {",
    "      uint options;",
    "      dialog.GetOptions(out options);",
    "      dialog.SetOptions(options | 0x00000020u | 0x00000040u | 0x00000800u);",
    "      if (!string.IsNullOrWhiteSpace(title)) dialog.SetTitle(title);",
    "      if (!string.IsNullOrWhiteSpace(initialDir)) {",
    "        var iid = typeof(IShellItem).GUID;",
    "        IShellItem folder;",
    "        if (SHCreateItemFromParsingName(initialDir, IntPtr.Zero, ref iid, out folder) == 0 && folder != null) {",
    "          dialog.SetFolder(folder);",
    "          Marshal.ReleaseComObject(folder);",
    "        }",
    "      }",
    "      int hr = dialog.Show(owner);",
    "      if (hr == unchecked((int)0x800704C7)) return \"\";",
    "      if (hr != 0) Marshal.ThrowExceptionForHR(hr);",
    "      IShellItem item;",
    "      dialog.GetResult(out item);",
    "      try {",
    "        string path;",
    "        item.GetDisplayName(0x80058000u, out path);",
    "        return path ?? \"\";",
    "      } finally {",
    "        Marshal.ReleaseComObject(item);",
    "      }",
    "    } finally {",
    "      Marshal.ReleaseComObject(dialog);",
    "    }",
    "  }",
    "}",
    "'@",
    "Add-Type -TypeDefinition $cs -Language CSharp",
    "$owner = New-Object System.Windows.Forms.Form",
    "$owner.TopMost = $true",
    "$owner.Opacity = 0",
    "$owner.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None",
    "$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen",
    "$owner.Size = New-Object System.Drawing.Size(1, 1)",
    "$owner.ShowInTaskbar = $true",
    "$initial = ''",
    "if ($env:LDVH_PICKER_INITIAL -and (Test-Path -LiteralPath $env:LDVH_PICKER_INITIAL -PathType Container)) { $initial = $env:LDVH_PICKER_INITIAL }",
    "$owner.Show()",
    "$owner.Activate()",
    "try {",
    "  $selected = [LdvhFolderPicker]::Pick($owner.Handle, $env:LDVH_PICKER_TITLE, $initial)",
    "} finally {",
    "  $owner.Close()",
    "  $owner.Dispose()",
    "}",
    `[Console]::WriteLine('${WIN_PICKED_PREFIX}' + $selected)`,
  ].join("\n");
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
    const encoded = Buffer.from(buildWindowsPickerScript(), "utf16le").toString("base64");
    return {
      command: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand", encoded],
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
    windowsHide: true,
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
            return failure("native_picker_unavailable", "当前系统未安装图形目录选择器（zenity / kdialog），请手动输入绝对路径");
          }
          return failure("native_picker_failed", String(fallbackError?.message ?? fallbackError));
        }
      } else if (isNativePickerCancelError(error, platform)) {
        return success({ cancelled: true, path: null });
      } else if (error?.code === "ENOENT") {
        return failure("native_picker_unavailable", "当前系统无法调起原生目录选择器，请手动输入绝对路径");
      } else {
        return failure("native_picker_failed", String(error?.message ?? error));
      }
    }

    const picked = parsePickerStdout(stdout, platform);
    if (!picked) {
      return success({ cancelled: true, path: null });
    }
    return success({ cancelled: false, path: picked });
  } finally {
    nativePickerBusy = false;
  }
}
