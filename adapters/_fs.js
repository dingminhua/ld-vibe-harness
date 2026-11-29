import { cp, lstat, mkdir, readFile, realpath, rm, symlink, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * 适配器共用的文件工具：只做幂等的复制、镜像与依赖联接，不含任何宿主逻辑。
 */

export async function pathKind(path) {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink()) return "symlink";
    if (info.isDirectory()) return "dir";
    if (info.isFile()) return "file";
    return "other";
  } catch (error) {
    if (error?.code === "ENOENT") return "missing";
    throw error;
  }
}

export async function readJsonIfExists(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

/** 镜像目录：先清掉目标再整体复制，保证不残留源里已删除的文件。 */
export async function mirrorDir(from, to, { filter } = {}) {
  await rm(to, { recursive: true, force: true });
  await mkdir(dirname(to), { recursive: true });
  await cp(from, to, { recursive: true, force: true, filter });
}

export async function copyFileTo(from, to) {
  await mkdir(dirname(to), { recursive: true });
  await cp(from, to, { force: true });
}

/** 在目标处联接一个依赖目录（Windows 用 junction，其余平台用 dir 符号链接）；已指向同一源则不动，指向别处则改指。 */
export async function linkDependencyDir(source, target) {
  if (await pathKind(source) !== "dir") return { linked: false, reason: "source_missing" };
  const existing = await pathKind(target);
  if (existing === "symlink") {
    const [wanted, current] = await Promise.all([realpath(source), realpath(target).catch(() => null)]);
    if (current === wanted) return { linked: false, reason: "already_present", kind: existing };
    await unlink(target);
  } else if (existing !== "missing") {
    return { linked: false, reason: "already_present", kind: existing };
  }
  await mkdir(dirname(target), { recursive: true });
  await symlink(source, target, process.platform === "win32" ? "junction" : "dir");
  return { linked: true, repointed: existing === "symlink" };
}

export function joinAll(root, segments) {
  return segments.map((segment) => join(root, segment));
}
