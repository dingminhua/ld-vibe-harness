#!/usr/bin/env node
/* global process, console */
/**
 * 构建期生成随包数据文件：
 * - lib/recall-criteria.bundle.json（由 specs/20-26 判据表生成）
 * - lib/operation-declarations.bundle.json（由 specs/ 操作声明表生成，剔除已下线的 read-specification-*）
 */

import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isExcludedCarrierName } from "../lib/carrier-scan.js";
import {
  FACT_TYPE_BY_SPEC_ID,
  RECALL_CRITERIA_VERSION,
  parseRecallCriteriaTable,
} from "../lib/recall-criteria.js";
import {
  OPERATION_DECLARATIONS_VERSION,
  parseOperationDeclarations,
  parseSpecDocument,
  resolveHeadingPath,
} from "../lib/spec-registry.js";

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const RETIRED_OPERATION_KEYS = new Set([
  "read-specification-candidates",
  "read-specification-content",
  "research-consult",
  "review-ask",
]);

export async function buildRecallCriteriaBundle(sourceRoot) {
  let entries;
  try {
    entries = await readdir(sourceRoot, { withFileTypes: true });
  } catch (error) {
    throw new Error(`[specs-bundle] recall criteria source corpus not found: ${sourceRoot} (${String(error?.message ?? error)})`, { cause: error });
  }
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const match = /^(\d{2})-/.exec(entry.name);
    if (match === null) continue;
    const type = FACT_TYPE_BY_SPEC_ID[match[1]];
    if (type === undefined) continue;
    files.push({ specId: match[1], type, name: entry.name });
  }
  files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (files.length === 0) {
    throw new Error(`[specs-bundle] no recall criteria type specs found under ${sourceRoot}`);
  }

  const hash = createHash("sha256");
  const types = {};
  const failures = [];
  for (const file of files) {
    const text = await readFile(join(sourceRoot, file.name), "utf8");
    hash.update(`${file.name}\0`);
    hash.update(text);
    hash.update("\0");
    const result = parseRecallCriteriaTable(text, {
      file: `specs/${file.name}`,
      specId: file.specId,
      type: file.type,
    });
    if (result.ok !== true) {
      failures.push(`specs/${file.name}: ${(result.errors ?? []).map((item) => `${item.code} ${item.message}`).join(" / ")}`);
      continue;
    }
    types[file.type] = {
      specId: file.specId,
      notApplicable: { ...result.values.notApplicable },
      defaultStatuses: [...result.values.defaultStatuses],
      coreFields: [...result.values.coreFields],
      typeAliases: [...result.values.typeAliases],
      relations: result.values.relations.map((relation) => ({
        relationKey: relation.relationKey,
        targets: [...relation.targets],
      })),
    };
  }
  if (failures.length > 0) {
    throw new Error(`[specs-bundle] recall criteria tables failed to parse:\n  ${failures.join("\n  ")}`);
  }
  return {
    version: RECALL_CRITERIA_VERSION,
    fingerprint: hash.digest("hex"),
    types,
  };
}

async function declarationSourceFiles(sourceRoot) {
  let entries;
  try {
    entries = await readdir(sourceRoot, { withFileTypes: true });
  } catch (error) {
    throw new Error(`[specs-bundle] operation declaration source corpus not found: ${sourceRoot} (${String(error?.message ?? error)})`, { cause: error });
  }
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    if (!/^[0-9]{2,}-[^/]+\.md$/.test(entry.name)) continue;
    if (isExcludedCarrierName(entry.name)) continue;
    files.push({ absolutePath: join(sourceRoot, entry.name), repoPath: `specs/${entry.name}` });
  }
  const attachmentsRoot = join(sourceRoot, "attachments");
  let attachments;
  try {
    attachments = await readdir(attachmentsRoot, { withFileTypes: true });
  } catch {
    attachments = [];
  }
  for (const entry of attachments) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    if (!/^[0-9]{2,}\.Att\.[0-9]{2,}-[^/]+\.md$/.test(entry.name)) continue;
    if (isExcludedCarrierName(entry.name)) continue;
    files.push({ absolutePath: join(attachmentsRoot, entry.name), repoPath: `specs/attachments/${entry.name}` });
  }
  files.sort((a, b) => (a.repoPath < b.repoPath ? -1 : a.repoPath > b.repoPath ? 1 : 0));
  if (files.length === 0) {
    throw new Error(`[specs-bundle] no specification corpus found under ${sourceRoot}`);
  }
  return files;
}

export async function buildOperationDeclarationsBundle(sourceRoot) {
  const files = await declarationSourceFiles(sourceRoot);
  const hash = createHash("sha256");
  const declarations = {};
  const failures = [];
  for (const file of files) {
    const text = await readFile(file.absolutePath, "utf8");
    hash.update(`${file.repoPath}\0`);
    hash.update(text);
    hash.update("\0");
    const rows = parseOperationDeclarations(text, (headingPath) => resolveHeadingPath(text, headingPath).ok);
    if (rows.size === 0) continue;
    const identity = parseSpecDocument(text, file.repoPath);
    if (identity.ok !== true) {
      failures.push(`${file.repoPath}: 身份块解析失败（${identity.error.code}: ${identity.error.message}）`);
      continue;
    }
    const source = identity.value.identity.responsibilityKey;
    for (const [key, row] of rows) {
      if (RETIRED_OPERATION_KEYS.has(key)) continue;
      if (row.anchor_errors.length > 0) {
        failures.push(`${file.repoPath}: "${key}" 的声明锚点不可解析（${row.anchor_errors.join("; ")}）`);
        continue;
      }
      if (Object.hasOwn(declarations, key)) {
        failures.push(`${file.repoPath}: operation_key "${key}" 与 ${declarations[key].source_path} 重复`);
        continue;
      }
      declarations[key] = {
        operation_key: key,
        summary: row.summary,
        effect: row.effect,
        arguments_contract: row.arguments_contract,
        result_contract: row.result_contract,
        source,
        source_path: file.repoPath,
      };
    }
  }
  if (failures.length > 0) {
    throw new Error(`[specs-bundle] operation declarations failed to parse:\n  ${failures.join("\n  ")}`);
  }
  if (Object.keys(declarations).length === 0) {
    throw new Error(`[specs-bundle] no operation declaration table found under ${sourceRoot}`);
  }
  const sorted = {};
  for (const key of Object.keys(declarations).sort()) sorted[key] = declarations[key];
  return {
    version: OPERATION_DECLARATIONS_VERSION,
    fingerprint: hash.digest("hex"),
    generated_from: "specs/",
    declarations: sorted,
  };
}

export async function generateBundles({ repoRoot = REPO_ROOT } = {}) {
  const specsDir = join(repoRoot, "specs");
  const info = await stat(specsDir).catch(() => null);
  if (info === null || !info.isDirectory()) {
    // 非开发态检出（无 specs/）时保留随包已有 bundle 文件
    console.log(`[specs-bundle] specs/ not present at ${specsDir}; keeping prebuilt bundles`);
    return;
  }
  const criteriaPath = join(repoRoot, "lib", "recall-criteria.bundle.json");
  const declPath = join(repoRoot, "lib", "operation-declarations.bundle.json");
  const criteria = await buildRecallCriteriaBundle(specsDir);
  const decl = await buildOperationDeclarationsBundle(specsDir);
  await mkdir(dirname(criteriaPath), { recursive: true });
  await writeFile(criteriaPath, `${JSON.stringify(criteria, null, 2)}\n`, "utf8");
  await writeFile(declPath, `${JSON.stringify(decl, null, 2)}\n`, "utf8");
  console.log(`[specs-bundle] generated recall-criteria.bundle.json (${Object.keys(criteria.types).length} types) and operation-declarations.bundle.json (${Object.keys(decl.declarations).length} ops)`);
}

const invoked = process.argv[1] ? resolve(process.argv[1]) : "";
if (invoked === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2] ?? "generate";
  if (mode !== "generate") {
    console.error("usage: node scripts/specs-bundle.mjs [generate]");
    process.exitCode = 1;
  } else {
    try {
      await generateBundles({ repoRoot: REPO_ROOT });
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  }
}
