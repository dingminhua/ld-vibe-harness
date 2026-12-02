import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { stringify } from "yaml";
import { readNormObject } from "./norm-writer.js";
import { parseObjectIdentifier } from "./object-identifier.js";
import { readPitfallObject } from "./pitfall-writer.js";
import { applyProgressiveRead, parseProgressiveReadOptions } from "./progressive-read.js";
import { buildRecallInjection, classifyEntry, FACT_QUOTA_TOTAL, RECALL_BYTE_BUDGET } from "./recall-injection.js";
import { readResearchObject } from "./report-writer.js";
import { recallByFilePaths } from "./source-recall.js";

const FACT_READERS = { norm: readNormObject, pitfall: readPitfallObject, report: readResearchObject };
const FIXTURE_PATH = "src/payments/callback-signer.ts";
const NORM_UID = "11500000-0000-4000-8000-000000000001";
const PITFALL_UID = "22500000-0000-4000-8000-000000000002";
const REPORT_UID = "33500000-0000-4000-8000-000000000003";

const NORM_TARGET = { objectUid: NORM_UID, factType: "norm", sections: ["核心规则体系", "验证与遵从性检查"] };
const PITFALL_TARGET = { objectUid: PITFALL_UID, factType: "pitfall", sections: ["根因"] };
const REPORT_TARGET = { objectUid: REPORT_UID, factType: "report", sections: ["未验证与疑点"] };

const BUILT_IN_SAMPLES = [
  {
    id: "precise-action-and-path",
    userText: "修改 LanternSigner 支付回调签名",
    contextPaths: [FIXTURE_PATH],
    budgetBytes: 7000,
    pathLookup: { paths: [FIXTURE_PATH] },
    targets: [NORM_TARGET, PITFALL_TARGET, REPORT_TARGET],
  },
  {
    id: "rephrased-symptom",
    userText: "修复它为何一直转圈",
    targets: [PITFALL_TARGET],
  },
  {
    id: "read-only-with-path",
    userText: "读一下当前文件",
    contextPaths: [FIXTURE_PATH],
    pathLookup: { paths: [FIXTURE_PATH], excludeUids: [PITFALL_UID] },
    targets: [NORM_TARGET],
  },
  {
    id: "restricted-budgets",
    userText: "修改 LanternSigner 支付回调签名",
    contextPaths: [FIXTURE_PATH],
    budgetBytes: 1200,
    limit: 1,
    pathLookup: { paths: [FIXTURE_PATH], maxItems: 1, budgetChars: 90 },
    targets: [NORM_TARGET, PITFALL_TARGET],
  },
];

async function writeFixture(root, type, uid, frontmatter, sections) {
  const directory = join(root, "ldvh-base", `${type}s`);
  const metadata = {
    object_uid: uid,
    fact_type_key: type,
    status: "active",
    created_at: "2026-01-01T00:00:00.000Z",
    ...frontmatter,
  };
  const body = Object.entries(sections).map(([title, content]) => `## ${title}\n\n${content}`).join("\n\n");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, `${type}-${uid}.md`), `---\n${stringify(metadata)}---\n\n# ${metadata.title}\n\n${body}\n`);
}

async function populateFixture(root) {
  await Promise.all([
    writeFixture(root, "norm", NORM_UID, {
      title: "LanternSigner 支付回调签名",
      direction_key: "callback-signature",
    }, {
      方向定位与适用范围: `管什么：维持回调验签。何时查阅：修改 ${FIXTURE_PATH} 时。`,
      核心规则体系: "签名覆盖原始回调正文，保留密钥版本号。",
      约束与反模式: "不得在验签前重写正文。",
      验证与遵从性检查: "覆盖新旧密钥并重放同一条历史回调。",
    }),
    writeFixture(root, "pitfall", PITFALL_UID, {
      title: "LanternSigner 密钥轮换后队列积压",
      trigger_signal: "旧密钥下的支付回调进入重试队列",
      scope: FIXTURE_PATH,
    }, {
      症状: "轮换开始后回调队列长度不断上升。",
      触发条件: "迁移期间仍有旧版本回调。",
      根因: "密钥检索漏掉旧版本，轮换期间验签失败后反复重试。",
      解决: "以版本号选择密钥。",
      规避: "避免在回调过期前移除旧密钥。",
      验证: "用旧版本回调重放。",
      影响与适用范围: FIXTURE_PATH,
    }),
    writeFixture(root, "report", REPORT_UID, {
      title: "LanternSigner 支付回调兼容资料",
      report_form: "reference",
      research_question: "LanternSigner 支付回调版本是否兼容",
      stopping_reason: "no-gain",
      confirmed_statements: [],
      uncertain: [{ issue: "旧版本是否仍被调用", reason: "尚未取得历史回调样本" }],
    }, {
      参考内容: "旧版客户端曾使用不同的密钥版本。",
      出处与来源: "离线评测夹具记录。",
      记录理由: "核对回调的版本兼容性。",
      未验证与疑点: "尚未验证旧版本回调在迁移完成后是否仍会抵达。",
      后续核验方向: "取回回调样本后复测。",
    }),
  ]);
}

function positiveInteger(value, label) {
  if (!Number.isInteger(value) || value <= 0) throw new TypeError(`${label} 必须是正整数`);
  return value;
}

function stringArray(value, label) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item.trim() === "")) {
    throw new TypeError(`${label} 必须是非空字符串组成的数组`);
  }
  return [...value];
}

function normalizeSample(sample) {
  const id = sample?.id;
  if (typeof id !== "string" || id.trim() === "" || typeof sample.userText !== "string" || sample.userText.trim() === "") {
    throw new TypeError("每个召回评测样本须包含 id 和 userText");
  }
  if (!Array.isArray(sample.targets) || sample.targets.length === 0) throw new TypeError(`${id} 须声明 targets`);
  const targets = sample.targets.map((target) => {
    const { objectUid, factType, sections } = target ?? {};
    const uid = parseObjectIdentifier(objectUid);
    if (!uid.ok || uid.value.objectUid !== objectUid || !Object.hasOwn(FACT_READERS, factType)) {
      throw new TypeError(`${id} 的 target 须声明规范的 UUIDv4 和 norm、pitfall 或 report 类型`);
    }
    if (sections == null) return { objectUid, factType, sections: null };
    const options = parseProgressiveReadOptions({ sections });
    if (!options.ok) throw new TypeError(`${id} 的 ${objectUid} ${options.message}`);
    return { objectUid, factType, sections: options.sections };
  });
  if (new Set(targets.map(({ objectUid }) => objectUid)).size !== targets.length) {
    throw new TypeError(`${id} 的 target UID 须唯一，同一对象的节放入一组 sections`);
  }
  const path = sample.pathLookup;
  return {
    id,
    userText: sample.userText,
    contextPaths: stringArray(sample.contextPaths ?? [], `${id}.contextPaths`),
    budgetBytes: positiveInteger(sample.budgetBytes ?? RECALL_BYTE_BUDGET, `${id}.budgetBytes`),
    limit: positiveInteger(sample.limit ?? FACT_QUOTA_TOTAL, `${id}.limit`),
    pathLookup: path == null ? null : {
      paths: stringArray(path.paths, `${id}.pathLookup.paths`),
      excludeUids: stringArray(path.excludeUids ?? [], `${id}.pathLookup.excludeUids`),
      budgetChars: positiveInteger(path.budgetChars ?? 900, `${id}.pathLookup.budgetChars`),
      maxItems: positiveInteger(path.maxItems ?? 3, `${id}.pathLookup.maxItems`),
    },
    targets,
  };
}

async function readTarget(factSourceRoot, target) {
  let carrier;
  try {
    carrier = await FACT_READERS[target.factType]({ factSourceRoot, objectUid: target.objectUid });
  } catch (error) {
    return { status: "unavailable", attemptedCalls: 0, reason: String(error?.message ?? error) };
  }
  if (!carrier.ok) return { status: "unavailable", attemptedCalls: 0, reason: carrier.error?.code ?? "无法读取事实载体" };
  const metadata = carrier.value.frontmatter;
  const declaredType = metadata?.fact_type_key;
  const matchingType = declaredType === target.factType || (target.factType === "report" && declaredType === "research");
  if (metadata?.object_uid !== target.objectUid || !matchingType) return { status: "unavailable", attemptedCalls: 0, reason: "事实身份与载体身份不符" };
  if (target.sections === null) return { status: "not_requested", attemptedCalls: 0 };
  const value = carrier.value;
  const result = await applyProgressiveRead({ filePath: value.file, body: value.body, sections: target.sections });
  return {
    status: result.missing_sections.length === 0 ? "complete" : "missing_sections",
    attemptedCalls: 1,
    matchedSections: result.matched_sections,
    missingSections: result.missing_sections,
    returnedBodyUtf8Bytes: Buffer.byteLength(result.body, "utf8"),
    fullBodyUtf8Bytes: result.body_bytes,
    lineBasis: result.line_basis,
  };
}

async function evaluateCase(projectRoot, sample) {
  const { id, targets, userText, budgetBytes, limit, contextPaths, pathLookup } = sample;
  const factSourceRoot = join(projectRoot, "ldvh-base");
  const [injection, path, reads] = await Promise.all([
    buildRecallInjection({ userText, projectRoot, budgetBytes, limit, contextPaths }),
    pathLookup === null ? null : recallByFilePaths({ root: projectRoot, ...pathLookup }),
    Promise.all(targets.map((target) => readTarget(factSourceRoot, target))),
  ]);
  const result = injection.result;
  const candidateUids = (result?.facts ?? []).map((fact) => fact.objectUid).filter(Boolean);
  const injectedUids = result?.render?.renderedFactUids ?? [];
  const omittedPaths = new Set(result?.unchecked?.facts?.map(({ path: file }) => file));
  const actionFactDataAvailable = result?.l0Enumeration?.sourceUnreadable !== true && typeof result?.counts?.factHits === "number";
  const injectionUtf8Bytes = Buffer.byteLength(injection.inject ? injection.text : "", "utf8");
  const targetResults = targets.map(({ objectUid, factType }, index) => {
    const carrierPath = `ldvh-base/${factType}s/${factType}-${objectUid}.md`;
    const pathShown = path === null ? null : path.matchedUids.includes(objectUid);
    const excludedByPath = pathLookup !== null && (factType === "report" || pathLookup.excludeUids.includes(objectUid));
    const pathUnknown = path === null || (!pathShown && (path.totalHits > path.shown || reads[index].status === "unavailable"));
    return {
      objectUid,
      actionCandidate: candidateUids.includes(objectUid) ? "returned"
        : omittedPaths.has(carrierPath) ? "omitted"
        : actionFactDataAvailable && reads[index].status !== "unavailable" ? "miss" : "unknown",
      actionShown: injectedUids.includes(objectUid),
      pathShown,
      pathCandidate: excludedByPath ? false : pathUnknown ? null : pathShown,
      pathExcluded: excludedByPath,
      sectionRead: reads[index],
    };
  });
  const visibleTargets = targetResults.filter((target) => target.actionShown || target.pathShown);
  return {
    id,
    input: sample,
    action: {
      entryVerdict: classifyEntry(userText),
      status: result?.baselineOnly ? "baseline_only" : injection.inject ? "injected" : "no_injection",
      reason: result?.baselineOnlyCause ?? injection.reason ?? null,
      factHitCount: actionFactDataAvailable ? result.counts.factHits : null,
      candidateUids,
      injectedUids,
      runtimeCarrierHitCount: result?.runtimeCarriers?.available ? result.runtimeCarriers.counts.hits : null,
      injectionUtf8Bytes,
      overBudget: injectionUtf8Bytes > budgetBytes,
      gaps: result?.gaps ?? [],
    },
    path: path === null ? null : {
      candidateHitCount: path.totalHits,
      shownUids: path.matchedUids,
      shownCount: path.shown,
      injectionUtf8Bytes: Buffer.byteLength(path.text, "utf8"),
      renderedChars: path.text.length,
      overBudget: path.text.length > pathLookup.budgetChars,
    },
    targets: targetResults,
    sectionReads: {
      declaredFactReads: targets.filter(({ sections }) => sections !== null).length,
      attemptedSectionReads: targetResults.reduce((count, target) => count + target.sectionRead.attemptedCalls, 0),
      visibleTargetsWithCompleteSectionRead: visibleTargets.filter((target) => target.sectionRead.status === "complete").length,
      observedAgentReadCount: null,
    },
  };
}

/** Run the live recall and section-reading code against fixed, independently labelled cases. */
export async function runRecallEvaluation({ projectRoot, samples } = {}) {
  const builtIn = projectRoot === undefined && samples === undefined;
  if (!builtIn && (typeof projectRoot !== "string" || projectRoot.trim() === "" || !Array.isArray(samples) || samples.length === 0)) {
    throw new TypeError("自定义召回评测同时需要 projectRoot 和至少一个 samples 项");
  }
  const cases = (builtIn ? BUILT_IN_SAMPLES : samples).map(normalizeSample);
  if (new Set(cases.map(({ id }) => id)).size !== cases.length) throw new TypeError("召回评测样本 id 须唯一");
  const root = builtIn ? await mkdtemp(join(tmpdir(), "ldvh-recall-evaluation-")) : resolve(projectRoot);
  try {
    if (builtIn) await populateFixture(root);
    const results = [];
    for (const sample of cases) results.push(await evaluateCase(root, sample));
    return {
      ok: true,
      baseline: builtIn ? "built-in-v1" : "custom",
      cases: results,
      limitations: [
        "目标由样本预先指定。评测记录词法候选和注入的表现，无法测定语义相关性、判定正确率或全库覆盖率。",
        "行动召回没有返回候选统计时记为 unknown 或 null。路径召回只给已展开 UID 和候选总数，有折叠项时其余目标命中未知。",
        "路径入口原样报告其计数，事实源不可读时也可能返回零。核对目标载体的独立读取结果同时列出。",
        "声明精读数按有章节标签的对象计数。指定 UID 的精读可以单独测量，即使该对象没有出现在注入文本。未运行真实代理，因此没有实际代理精读次数。",
      ],
    };
  } finally {
    if (builtIn) await rm(root, { force: true, recursive: true });
  }
}

export function renderRecallEvaluation(result) {
  const lines = [`召回评测 ${result.baseline}（${result.cases.length} 个样本）`];
  const candidateLabel = { returned: "已返回", omitted: "已匹配，返回前裁去", miss: "未匹配", unknown: "未测得" };
  for (const sample of result.cases) {
    const { id, input, action, path, targets, sectionReads } = sample;
    const matches = action.factHitCount === null ? "事实命中未测得" : `命中 ${action.factHitCount} 条事实候选`;
    lines.push(`- ${id}「${input.userText}」`);
    lines.push(`  行动召回 ${matches}，返回 ${action.candidateUids.length} 条，注入 ${action.injectedUids.length} 条 / ${action.injectionUtf8Bytes} 字节（预算 ${input.budgetBytes} 字节${action.overBudget ? "，已超出" : ""}）`);
    const returnedOutsideLabels = action.candidateUids.filter((uid) => !targets.some((target) => target.objectUid === uid));
    if (returnedOutsideLabels.length > 0) lines.push(`  返回的其他候选 ${returnedOutsideLabels.join("、")}`);
    if (path !== null) lines.push(`  路径 ${input.pathLookup.paths.join("、")} 命中 ${path.candidateHitCount} 条，展开 ${path.shownCount} 条 / ${path.injectionUtf8Bytes} 字节（${path.renderedChars}/${input.pathLookup.budgetChars} 字符${path.overBudget ? "，已超出" : ""}）`);
    lines.push(`  指定精读 ${sectionReads.declaredFactReads} 次，已执行章节读取 ${sectionReads.attemptedSectionReads} 次，实际代理精读次数未知`);
    for (const target of targets) {
      const read = target.sectionRead;
      const sectionDetails = read.status === "complete" || read.status === "missing_sections"
        ? `，章节 ${read.matchedSections.join("、") || "无"}，正文 ${read.returnedBodyUtf8Bytes}/${read.fullBodyUtf8Bytes} 字节${read.missingSections.length ? `，缺少 ${read.missingSections.join("、")}` : ""}`
        : read.reason ? `，${read.reason}` : "";
      const pathLabel = path === null ? "未运行" : target.pathExcluded ? "不在本次路径范围" : target.pathCandidate === null ? "未知" : target.pathCandidate ? "命中" : "未命中";
      lines.push(`  ${target.objectUid}，行动候选 ${candidateLabel[target.actionCandidate]}，行动展开 ${target.actionShown ? "是" : "否"}，路径候选 ${pathLabel}${sectionDetails}`);
    }
  }
  return [...lines, ...result.limitations].join("\n");
}
