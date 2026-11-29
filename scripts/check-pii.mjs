#!/usr/bin/env node
/* global process, console */
/**
 * 隐私与凭据泄露扫描门禁（只读，无网络、无写盘）。
 *
 * 用法：
 *   node scripts/check-pii.mjs              # 扫描待发布白名单 + 全仓文本 + PNG 元数据 + 文件名
 *   node scripts/check-pii.mjs --quiet      # 仅输出失败项
 *   node scripts/check-pii.mjs --stdin      # 扫描标准输入（提交信息或 PR 正文）
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";

const args = process.argv.slice(2);
const QUIET = args.includes("--quiet");
const STDIN = args.includes("--stdin");
const TARGET = args.find((arg) => !arg.startsWith("--"));
const ROOT = resolve(TARGET ?? process.cwd());

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".build-api",
  "dist",
  "api-js",
  "shared-js",
  ".pnpm-store",
]);

const TEXT_EXTS = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".jsx",
  ".json",
  ".yml",
  ".yaml",
  ".md",
  ".txt",
  ".css",
  ".html",
  ".sh",
  ".ps1",
  ".gitignore",
  ".gitattributes",
]);

const ALLOW_PLACEHOLDERS = [
  "/path/to/",
  "/abs/path/to/",
  "<you>",
  "<profile>",
  "~/.ldvh",
  "example.com",
  "test@example.com",
];

// 用分段拼接构造正则，避免扫描器在读取本文件时命中字面常量
const RULES = [
  {
    name: "本机 Windows 用户绝对路径",
    regex: new RegExp("C:(?:\\\\|/)Users(?:\\\\|/)(?!<you>|your-|example)([A-Za-z0-9._-]+)", "gi"),
  },
  {
    name: "本机个人开发盘目录路径",
    regex: new RegExp("(?:D|E):(?:\\\\|/)(?:LDProject|DshProject|PokerTools)(?:\\\\|/)[A-Za-z0-9._-]+", "gi"),
  },
  {
    name: "macOS 本机用户目录路径",
    regex: new RegExp("/Users/(?!<you>|your-|example|you/|alice/|me/)[A-Za-z0-9._-]+/", "g"),
  },
  {
    name: "GitHub / npm / OpenAI 等明文令牌",
    regex: new RegExp("(?:gh" + "p_[A-Za-z0-9]{20,}|github_" + "pat_[A-Za-z0-9_]{20,}|np" + "m_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{24,})", "g"),
  },
  {
    name: "私钥块",
    regex: new RegExp("-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE " + "KEY-----", "g"),
  },
  {
    name: "疑似中国大陆手机号",
    regex: /(?<![0-9a-zA-Z_-])1[3-9]\d{9}(?![0-9a-zA-Z_-])/g,
  },
];

function normalizeText(raw) {
  return raw
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
}

function isPlaceholderLine(line) {
  return ALLOW_PLACEHOLDERS.some((token) => line.includes(token));
}

function scanTextContent(label, text, findings) {
  const lines = normalizeText(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (isPlaceholderLine(line)) continue;
    for (const rule of RULES) {
      rule.regex.lastIndex = 0;
      const match = rule.regex.exec(line);
      if (match) {
        findings.push(`${label}:${i + 1} [${rule.name}] -> ${match[0]}`);
      }
    }
  }
}

function scanPngMetadata(filePath, relPath, findings) {
  const buf = readFileSync(filePath);
  if (buf.length < 8) return;
  let offset = 8;
  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd > buf.length) break;
    if (type === "tEXt" || type === "iTXt" || type === "zTXt") {
      const metaText = buf.subarray(dataStart, dataEnd).toString("utf8");
      scanTextContent(`${relPath}[${type}]`, metaText, findings);
    }
    offset = dataEnd + 4;
    if (type === "IEND") break;
  }
}

function walkRepo(dirPath, findings, counters) {
  const entries = readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dirPath, entry.name);
    const rel = relative(ROOT, full).replace(/\\/g, "/");
    if (entry.isDirectory()) {
      walkRepo(full, findings, counters);
      continue;
    }
    for (const rule of RULES) {
      rule.regex.lastIndex = 0;
      if (rule.regex.test(rel)) {
        findings.push(`${rel} [文件名命中 ${rule.name}]`);
      }
    }
    const ext = extname(entry.name).toLowerCase();
    if (ext === ".png") {
      counters.images += 1;
      scanPngMetadata(full, rel, findings);
      continue;
    }
    if (TEXT_EXTS.has(ext) || entry.name === "LICENSE" || entry.name.startsWith(".")) {
      const st = statSync(full);
      if (st.size > 2 * 1024 * 1024) continue;
      counters.files += 1;
      const content = readFileSync(full, "utf8");
      scanTextContent(rel, content, findings);
    }
  }
}

function verifyWhitelistExists(findings) {
  const pkgPath = join(ROOT, "package.json");
  if (!existsSync(pkgPath)) return;
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  if (!Array.isArray(pkg.files)) return;
  for (const item of pkg.files) {
    const target = join(ROOT, item);
    if (!existsSync(target)) {
      findings.push(`package.json files 白名单缺失目标: ${item}`);
    }
  }
}

if (STDIN) {
  const input = readFileSync(0, "utf8");
  const findings = [];
  scanTextContent("stdin", input, findings);
  if (findings.length > 0) {
    for (const f of findings) console.error(`FAIL: ${f}`);
    process.exit(1);
  }
  if (!QUIET) console.log("check-pii: stdin clean");
  process.exit(0);
}

const findings = [];
const counters = { files: 0, images: 0 };
verifyWhitelistExists(findings);
walkRepo(ROOT, findings, counters);

if (findings.length > 0) {
  for (const f of findings) {
    console.error(`FAIL: ${f}`);
  }
  console.error(`check-pii: 发现 ${findings.length} 处问题`);
  process.exit(1);
}

if (!QUIET) {
  console.log(`check-pii: 扫描通过（文本 ${counters.files} 个，PNG ${counters.images} 张，0 项泄露）`);
}
