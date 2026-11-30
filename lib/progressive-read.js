import { readFile } from "node:fs/promises";
import { normalizeNewlines } from "./markdown-structure.js";

export const PROGRESSIVE_READ_SCHEMA_PROPERTIES = Object.freeze({
  include_body: {
    type: "boolean",
    description:
      "是否返回正文（默认 true）；传 false 时仅返回 frontmatter、fingerprint 与 headings 段落目录（行号相对磁盘原文件），用于渐进式先看大纲再按节精读。与 sections 互斥。",
  },
  sections: {
    type: "array",
    items: { type: "string" },
    description:
      "按 H2 标题名仅读取指定段落（自动剥离前后空白及可选前导 '## '）；返回完整 headings 目录、matched_sections 与 missing_sections。不得为空数组，且与 include_body=false 互斥。",
  },
});

export function parseProgressiveReadOptions(args) {
  let includeBody = true;
  if (args?.include_body !== undefined) {
    if (typeof args.include_body !== "boolean") {
      return { ok: false, message: "include_body must be a boolean" };
    }
    includeBody = args.include_body;
  }

  let sections = null;
  if (args?.sections !== undefined) {
    if (!Array.isArray(args.sections) || args.sections.length === 0) {
      return { ok: false, message: "sections must be a non-empty array of H2 section titles" };
    }
    const normalized = [];
    const seen = new Set();
    for (const raw of args.sections) {
      if (typeof raw !== "string") {
        return { ok: false, message: "sections[] entries must be non-empty strings" };
      }
      const cleaned = raw.trim().replace(/^##[ \t]+/, "").trim();
      if (cleaned.length === 0) {
        return { ok: false, message: "sections[] entries must be non-empty strings" };
      }
      if (!seen.has(cleaned)) {
        seen.add(cleaned);
        normalized.push(cleaned);
      }
    }
    sections = normalized;
  }

  if (includeBody === false && sections !== null) {
    return { ok: false, message: "include_body=false cannot be combined with sections" };
  }

  return { ok: true, includeBody, sections };
}

function scanH2Sections(sourceText, baseLine) {
  const lines = normalizeNewlines(sourceText).split("\n");
  let fence = null;
  const rawSections = [];
  let current = null;

  const closeCurrent = (lastIdx) => {
    if (current === null) return;
    let endIdx = lastIdx;
    while (endIdx > current.startIdx && lines[endIdx].trim() === "") {
      endIdx -= 1;
    }
    const rawSectionText = lines.slice(current.startIdx, endIdx + 1).join("\n");
    rawSections.push({
      title: current.title,
      level: 2,
      start_line: baseLine + current.startIdx,
      end_line: baseLine + endIdx,
      chars: rawSectionText.length,
      bytes: Buffer.byteLength(rawSectionText, "utf8"),
      rawSectionText,
    });
    current = null;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fenceMatch = /^ {0,3}(```|~~~)/.exec(line);
    if (fenceMatch !== null) {
      const marker = fenceMatch[1];
      if (fence === null) fence = marker;
      else if (fence === marker) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const h2 = /^ {0,3}##(?!#)[ \t]+(.+?)[ \t]*$/.exec(line);
    if (h2 !== null) {
      closeCurrent(i - 1);
      current = { title: h2[1].trim(), startIdx: i };
    }
  }
  closeCurrent(lines.length - 1);
  return rawSections;
}

export async function extractHeadingsFromFileOrBody({ filePath = null, body = "" } = {}) {
  if (typeof filePath === "string" && filePath.length > 0) {
    try {
      const raw = await readFile(filePath, "utf8");
      const normalized = normalizeNewlines(raw);
      const fmMatch = normalized.match(/^---\n[\s\S]*?\n---(?:\n|$)/);
      if (fmMatch !== null) {
        const prefix = fmMatch[0];
        const bodySlice = normalized.slice(prefix.length);
        const baseLine = prefix.endsWith("\n")
          ? prefix.split("\n").length
          : prefix.split("\n").length + 1;
        return {
          line_basis: "file",
          sections: scanH2Sections(bodySlice, baseLine),
        };
      }
      return {
        line_basis: "file",
        sections: scanH2Sections(normalized, 1),
      };
    } catch {
      // 文件不可读时回退到内存正文行号
    }
  }
  return {
    line_basis: "body",
    sections: scanH2Sections(typeof body === "string" ? body : "", 1),
  };
}

function firstH1Line(body) {
  const lines = normalizeNewlines(typeof body === "string" ? body : "").split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    return /^# [^\n]+$/.test(trimmed) ? trimmed : null;
  }
  return null;
}

export async function applyProgressiveRead({
  filePath = null,
  body = "",
  includeBody = true,
  sections = null,
} = {}) {
  const fullBody = typeof body === "string" ? body : "";
  const body_bytes = Buffer.byteLength(fullBody, "utf8");
  const extracted = await extractHeadingsFromFileOrBody({ filePath, body: fullBody });
  const headings = extracted.sections.map(({ rawSectionText: _raw, ...meta }) => meta);

  if (includeBody === true && sections === null) {
    return {
      isPartial: false,
      outcome: "completed",
      body: fullBody,
      body_bytes,
      body_omitted: false,
      body_partial: false,
      headings,
      line_basis: extracted.line_basis,
      matched_sections: undefined,
      missing_sections: undefined,
      not_completed: [],
      gaps: [],
      follow_up: [],
    };
  }

  if (includeBody === false) {
    return {
      isPartial: true,
      outcome: "partial",
      body: undefined,
      body_bytes,
      body_omitted: true,
      body_partial: false,
      headings,
      line_basis: extracted.line_basis,
      matched_sections: undefined,
      missing_sections: undefined,
      not_completed: [
        "body (omitted via include_body=false — call again with sections=[...] or default include_body=true)",
      ],
      gaps: [],
      follow_up: [
        "progressive-read: 本次未返回正文，禁止直接提交带正文的 CAS update；写前须先用默认全量读取核对完整正文",
      ],
    };
  }

  const byTitle = new Map();
  for (const sec of extracted.sections) {
    if (!byTitle.has(sec.title)) byTitle.set(sec.title, []);
    byTitle.get(sec.title).push(sec);
  }
  const matchedSections = [];
  const missingSections = [];
  const selectedChunks = [];
  for (const wanted of sections) {
    const hits = byTitle.get(wanted);
    if (!hits || hits.length === 0) {
      missingSections.push(wanted);
      continue;
    }
    matchedSections.push(wanted);
    for (const hit of hits) {
      selectedChunks.push(hit.rawSectionText);
    }
  }

  const h1 = firstH1Line(fullBody);
  let partialBody = "";
  if (selectedChunks.length > 0) {
    partialBody = h1 !== null
      ? `${h1}\n\n${selectedChunks.join("\n\n")}`
      : selectedChunks.join("\n\n");
  }

  const gaps = missingSections.length > 0
    ? [`sections not found: ${missingSections.join(", ")}`]
    : [];
  const notCompleted = [];
  if (matchedSections.length < headings.length || missingSections.length > 0) {
    notCompleted.push(
      `body-partial: read ${matchedSections.length} of ${headings.length} H2 section(s)`
      + (missingSections.length > 0 ? ` (missing: ${missingSections.join(", ")})` : ""),
    );
  }

  return {
    isPartial: true,
    outcome: "partial",
    body: partialBody,
    body_bytes,
    body_omitted: false,
    body_partial: true,
    headings,
    line_basis: extracted.line_basis,
    matched_sections: matchedSections,
    missing_sections: missingSections,
    not_completed: notCompleted,
    gaps,
    follow_up: [
      "progressive-read: 本次为局部段落读取（body_partial=true），禁止直接以节选 body 作为 body_markdown_after 提交 CAS update；写前须先全量读取完整正文",
    ],
  };
}
