const SEMVER_PATTERN = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/**
 * 解析 SemVer 2.0.0 版本号，非法格式返回 null。
 */
export function parseSemver(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const match = SEMVER_PATTERN.exec(trimmed);
  if (match === null) return null;
  const prerelease = match[4] ? match[4].split(".") : [];
  for (const identifier of prerelease) {
    if (/^\d+$/.test(identifier) && identifier.length > 1 && identifier.startsWith("0")) {
      return null;
    }
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
  };
}

function compareIdentifiers(a, b) {
  const aNum = /^\d+$/.test(a);
  const bNum = /^\d+$/.test(b);
  if (aNum && bNum) {
    const diff = Number(a) - Number(b);
    return diff === 0 ? 0 : (diff > 0 ? 1 : -1);
  }
  if (aNum !== bNum) {
    return aNum ? -1 : 1;
  }
  if (a === b) return 0;
  return a > b ? 1 : -1;
}

/**
 * 按 SemVer 2.0.0 规则比较两个版本：a > b 返回 1，a < b 返回 -1，相等返回 0，任一无效返回 null。
 */
export function compareSemver(rawA, rawB) {
  const a = parseSemver(rawA);
  const b = parseSemver(rawB);
  if (a === null || b === null) return null;
  if (a.major !== b.major) return a.major > b.major ? 1 : -1;
  if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1;
  if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1;
  const aHasPre = a.prerelease.length > 0;
  const bHasPre = b.prerelease.length > 0;
  if (!aHasPre && !bHasPre) return 0;
  if (!aHasPre && bHasPre) return 1;
  if (aHasPre && !bHasPre) return -1;
  const maxLen = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < maxLen; index += 1) {
    if (index >= a.prerelease.length) return -1;
    if (index >= b.prerelease.length) return 1;
    const cmp = compareIdentifiers(a.prerelease[index], b.prerelease[index]);
    if (cmp !== 0) return cmp;
  }
  return 0;
}
