import test from "node:test";
import assert from "node:assert/strict";
import {
  buildNativePickerCommand,
  isNativePickerCancelError,
  normalizePickedPath,
  parsePickerStdout,
} from "../lib/directory-picker.js";

test("buildNativePickerCommand：三平台系统目录选择命令与防注入传参格式正确", () => {
  const mac = buildNativePickerCommand({
    platform: "darwin",
    initialPath: "/Users/alice/My \"Repo\"",
    title: "Select Repo",
  });
  assert.equal(mac.command, "osascript");
  assert.equal(mac.args[0], "-e");
  assert.match(mac.args[1], /^on run argv/m);
  assert.match(mac.args[1], /choose folder/);
  assert.match(mac.args[1], /POSIX path/);
  assert.equal(mac.args[2], "Select Repo");
  assert.equal(mac.args[3], "/Users/alice/My \"Repo\"");

  const win = buildNativePickerCommand({
    platform: "win32",
    initialPath: "D:\\Projects\\中文目录",
    title: "选择目录",
  });
  assert.equal(win.command, "powershell.exe");
  assert.ok(win.args.includes("-STA"));
  const encIndex = win.args.indexOf("-EncodedCommand");
  assert.ok(encIndex !== -1 && win.args[encIndex + 1]);
  const decoded = Buffer.from(win.args[encIndex + 1], "base64").toString("utf16le");
  assert.match(decoded, /IFileOpenDialog/);
  assert.match(decoded, /CenterScreen/);
  assert.match(decoded, /LDVH_PICKED=/);
  assert.match(decoded, /UTF8Encoding/);
  assert.doesNotMatch(decoded, /-32000/);
  assert.doesNotMatch(decoded, /UseDescriptionForTitle/);
  assert.equal(win.env.LDVH_PICKER_TITLE, "选择目录");
  assert.equal(win.env.LDVH_PICKER_INITIAL, "D:\\Projects\\中文目录");

  const linux = buildNativePickerCommand({
    platform: "linux",
    initialPath: "/home/alice/code",
    title: "Choose Folder",
  });
  assert.equal(linux.command, "zenity");
  assert.ok(linux.args.includes("--directory"));
  assert.equal(linux.fallback?.command, "kdialog");
  assert.ok(linux.fallback.args.includes("--getexistingdirectory"));
});

test("parsePickerStdout / normalizePickedPath / isNativePickerCancelError：兼容三平台", () => {
  const noisyWinOut = [
    "#< CLIXML",
    "<Objs Version=\"1.1.0.1\"></Objs>",
    "LDVH_PICKED=D:\\Projects\\中文仓库\\",
  ].join("\r\n");
  assert.equal(parsePickerStdout(noisyWinOut, "win32"), "D:\\Projects\\中文仓库");
  assert.equal(parsePickerStdout("#< CLIXML\r\nLDVH_PICKED=\r\n", "win32"), "");
  assert.equal(parsePickerStdout("/Users/alice/repo/\n", "darwin"), "/Users/alice/repo");

  assert.equal(normalizePickedPath("/Users/alice/repo/\n", "darwin"), "/Users/alice/repo");
  assert.equal(normalizePickedPath("/", "darwin"), "/");
  assert.equal(normalizePickedPath("D:\\Projects\\demo\\\r\n", "win32"), "D:\\Projects\\demo");
  assert.equal(normalizePickedPath("c:\\", "win32"), "C:\\");

  assert.equal(
    isNativePickerCancelError({ code: 1, stderr: "execution error: User canceled. (-128)" }, "darwin"),
    true,
  );
  assert.equal(isNativePickerCancelError({ code: "ENOENT" }, "darwin"), false);
  assert.equal(isNativePickerCancelError({ code: 1 }, "linux"), true);
});
