import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildNativePickerCommand,
  isNativePickerCancelError,
  listLocalDirectories,
  normalizePickedPath,
} from "../lib/directory-picker.js";

test("listLocalDirectories：列出子目录、识别 .git、过滤隐藏目录并支持 ~ 展开", async () => {
  const sandbox = await mkdtemp(join(tmpdir(), "ldvh-dir-picker-"));
  try {
    await mkdir(join(sandbox, "alpha-repo", ".git"), { recursive: true });
    await mkdir(join(sandbox, "beta-plain"), { recursive: true });
    await mkdir(join(sandbox, ".hidden-dir"), { recursive: true });
    await writeFile(join(sandbox, "plain.txt"), "hello\n", "utf8");

    const listed = await listLocalDirectories({ path: sandbox });
    assert.equal(listed.ok, true);
    assert.equal(listed.value.isGitRepo, false);
    assert.ok(Array.isArray(listed.value.roots) && listed.value.roots.length >= 1);
    assert.ok(listed.value.parentPath !== null);

    const names = listed.value.entries.map((entry) => entry.name);
    assert.deepEqual(names, ["alpha-repo", "beta-plain"]);
    assert.equal(listed.value.entries[0].isGitRepo, true);
    assert.equal(listed.value.entries[1].isGitRepo, false);

    const withHidden = await listLocalDirectories({ path: sandbox, showHidden: true });
    assert.equal(withHidden.ok, true);
    assert.deepEqual(withHidden.value.entries.map((e) => e.name), [".hidden-dir", "alpha-repo", "beta-plain"]);

    const repoSelf = await listLocalDirectories({ path: join(sandbox, "alpha-repo") });
    assert.equal(repoSelf.ok, true);
    assert.equal(repoSelf.value.isGitRepo, true);

    const notDir = await listLocalDirectories({ path: join(sandbox, "plain.txt") });
    assert.equal(notDir.ok, false);
    assert.equal(notDir.error.code, "not_a_directory");

    const homeListed = await listLocalDirectories({ path: "~" });
    assert.equal(homeListed.ok, true);
    assert.equal(homeListed.value.currentPath, homedir());
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("buildNativePickerCommand：三平台命令与防注入传参格式正确", () => {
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
  assert.match(win.args[win.args.length - 1], /FolderBrowserDialog/);
  assert.match(win.args[win.args.length - 1], /UTF8Encoding/);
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

test("normalizePickedPath 与 isNativePickerCancelError：兼容 macOS / Windows / Linux", () => {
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
