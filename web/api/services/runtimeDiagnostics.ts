import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  GATE_CORRELATION_FIELDS, matchesGateCorrelation, type GateCorrelation, type GateCorrelationFields,
} from '../../shared/gateCorrelation.js'

export function sessionDirNameFor(workspaceRoot: string): string {
  const absolute = path.resolve(workspaceRoot)
  return `--${absolute.replace(/[\\/]/g, '-').replace(/:/g, '')}--`.replace(/-{3,}/g, '--')
}

export function dshHomeFromEnvironment(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.LDVH_DATA_DIR
  if (configured) return path.resolve(configured)
  const home = env.HOME || env.USERPROFILE || ''
  return path.join(home, '.ldvh')
}

export type EventSeverity = 'ok' | 'pending' | 'error'

export type ToolCallOutcome = GateCorrelationFields & {
  tool: string
  status: string
  codes: string[]
  detail: string
  sessionId: string
  at: string | null
  source: string
  cwd: string
  projectName: string
  durationMs?: number
  category: string
  severity: EventSeverity
}

export type DiagnosticsScope = {
  workspaceRoot: string
  sessionDir: string
  sessionDirExists: boolean
  sessionsScanned: number
  zstdAvailable: boolean
  limits: string[]
  cachedAt?: string
  projectScope?: 'all' | 'current'
  sourceFilter?: string
  activeProjectId?: string | null
  totalUnfiltered?: number
}

export type GateSourceSummary = {
  source: string
  calls: number
  completed: number
  pending: number
  errors: number
  failed: number
}

export type GateReport = {
  generatedAt: string
  scope: DiagnosticsScope
  totals: {
    calls: number
    completed: number
    failed: number
    pending: number
    errors: number
  }
  bySource: GateSourceSummary[]
  byTool: {
    tool: string
    calls: number
    completed: number
    pending: number
    errors: number
    failed: number
    sources: string[]
  }[]
  byStatus: { status: string; count: number; severity: EventSeverity }[]
  byCategory: { category: string; count: number; severity: 'pending' | 'error' }[]
  byCode: { code: string; count: number }[]
  recentFailures: ToolCallOutcome[]
  recentEvents: ToolCallOutcome[]
}

const FAILURE_CATEGORIES: { category: string; patterns: RegExp[] }[] = [
  {
    category: 'spec_lookup_miss',
    patterns: [
      /heading_not_found/i,
      /no H[23] heading matches/i,
      /no member candidate carries/i,
      /no public operation declares operation_key/i,
    ],
  },
  {
    category: 'host_param_validation',
    patterns: [
      /^Error: invalid arguments/i,
      /^Error: unknown tool/i,
      /Error: tool call aborted/i,
      /is not a declared property/i,
      /additionalProperties: false/i,
    ],
  },
  {
    category: 'partial_result',
    patterns: [
      /projection truncated at limit/i,
      /do not treat this page as the full set/i,
      /defect line\(s\) in the buffer carrier/i,
      /the read is partial and must not be treated as a complete inventory/i,
    ],
  },
  {
    category: 'business_precondition',
    patterns: [
      /goals_conflict/i,
      /checklist_form_invalid/i,
      /checklist form:/i,
      /failed form checks/i,
    ],
  },
  {
    category: 'missing_arguments',
    patterns: [
      /is required for action/i,
      /is required for CAS/i,
      /required for action=/i,
      /frontmatter_after \(object\)/,
      /frontmatter_draft \(object\)/,
      /result \(\{achieved_scope/,
      /change_summary/,
      /object_uid is required/,
      /summary: required non-empty/,
    ],
  },
  {
    category: 'audit_summary_shape',
    patterns: [
      /not a verbatim excerpt/i,
      /600-char/,
      /conclusion is longer/,
      /candidate_summary.*不超过/i,
      /conclusion_summary.*不超过/i,
      /不得超过\s*200\s*个字符/i,
    ],
  },
  {
    category: 'carrier_validation',
    patterns: [
      /coherence/i,
      /has no verbatim finding unit/i,
      /section ".+" is missing/i,
      /body_invalid/,
      /frontmatter_invalid/,
      /stopping consistency/i,
      /must NOT carry the generated H1/i,
      /must open with a fixed head/i,
      /block #\d+ starts with/i,
    ],
  },
  {
    category: 'object_not_found',
    patterns: [
      /no member candidate/i,
      /no child record/i,
      /object_not_found/,
      /cannot read object file/,
      /not a subagent registered/i,
      /no candidate carries/i,
      /no carrier in this project matches/i,
      /not a registered fact_type_key/i,
    ],
  },
  {
    category: 'shape_and_concurrency',
    patterns: [
      /missing a line holding exactly/i,
      /must be a valid UUID/i,
      /canonical UUIDv4/i,
      /cas_conflict/,
      /c2_fingerprint_invalidated/,
    ],
  },
]

const HUMAN_GATE_PATTERN = /human_gate_ask_required|force_ask|LDVH Human Gate|human_intent_required|--human-confirmed|requires an explicit Human confirmation|human did not confirm|human did not choose an option|未决策不是答复|requires an explicit Human routing decision/i
const REVIEW_ASK_PATTERN = /请原样使用 question|needs_ask_question|待调用宿主 ask_question/i
const SIGNATURE_SINGLE_CHANNEL_PATTERN = /shell_channel unavailable|shell environment carries no DSH_HOME/i
const GIT_GATE_BLOCKED_PATTERN = /LDVH Git Gate|git\/index_empty|validation\/(header_invalid|key_changes|signature_|lint_failed|docs_|norm_|fact_)/i
const CLI_USAGE_PATTERN = /cli_usage|unknown_host|invalid_cli_args|requires --id|unsupported runner command/i

function resolveSeverity(status: string): EventSeverity {
  if (status === 'completed') return 'ok'
  if (status === 'needs_human_gate' || status === 'partial') return 'pending'
  return 'error'
}

function classifyFailure(item: {
  tool: string
  status: string
  codes: string[]
  detail: string
  source: string
}): string {
  const text = `${item.detail} ${item.codes.join(' ')}`
  if (item.status === 'needs_human_gate' || HUMAN_GATE_PATTERN.test(text)) {
    return 'human_gate_pending'
  }
  if ((item.tool === 'ldvh_review_ask' && item.status === 'partial') || REVIEW_ASK_PATTERN.test(text)) {
    return 'review_ask_pending'
  }
  if (SIGNATURE_SINGLE_CHANNEL_PATTERN.test(text)) {
    return 'signature_single_channel'
  }
  if (item.source === 'git-gate' || GIT_GATE_BLOCKED_PATTERN.test(text)) {
    return 'git_gate_blocked'
  }
  if (CLI_USAGE_PATTERN.test(text)) {
    return 'cli_usage_error'
  }
  for (const { category, patterns } of FAILURE_CATEGORIES) {
    if (patterns.some((pattern) => pattern.test(text))) return category
  }
  if (item.status === 'execution_error') return 'execution_error'
  if (item.status === 'partial') return 'partial_result'
  return 'other'
}

function normalizeComparablePath(value: string): string {
  const resolved = path.resolve(value).replace(/\\/g, '/').replace(/\/+$/, '')
  if (process.platform === 'win32' || /^[a-zA-Z]:\//.test(resolved)) {
    return resolved.toLowerCase()
  }
  return resolved
}

export function matchesWorkspacePath(recordCwd: string, workspaceRoot: string): boolean {
  if (!recordCwd || !workspaceRoot) return false
  const cwd = normalizeComparablePath(recordCwd)
  const root = normalizeComparablePath(workspaceRoot)
  if (!cwd || !root) return false
  return cwd === root || cwd.startsWith(`${root}/`)
}

function projectNameFromCwd(cwd: string): string {
  if (!cwd) return ''
  const normalized = cwd.replace(/\\/g, '/').replace(/\/+$/, '')
  if (!normalized) return ''
  const parts = normalized.split('/')
  return parts[parts.length - 1] || normalized
}

export function invalidateGateReportCache(): void {
  // 事件账直读无缓存，保留该导出以兼容既有调用方
}

type GateEventRecord = GateCorrelationFields & {
  at?: string
  tool?: string
  status?: string
  codes?: string[]
  detail?: string
  sessionId?: string
  cwd?: string
  source?: string
  durationMs?: number
}

function gateEventsPath(dshHome: string): string {
  return path.join(dshHome, 'ldvh', 'gate-events.jsonl')
}

async function readGateEventsFile(filePath: string): Promise<GateEventRecord[]> {
  if (!existsSync(filePath)) return []
  let text: string
  try {
    text = await readFile(filePath, 'utf8')
  } catch {
    return []
  }
  const events: GateEventRecord[] = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as GateEventRecord
      if (parsed && typeof parsed === 'object') events.push(parsed)
    } catch {
      continue
    }
  }
  return events
}

const KNOWN_SOURCES = ['mcp', 'hook', 'cli', 'git-gate'] as const

export async function clearGateReportEvents(
  dshHome: string = dshHomeFromEnvironment(),
): Promise<{ ok: boolean; error?: string }> {
  const filePath = gateEventsPath(dshHome)
  const dir = path.dirname(filePath)
  const tempPath = path.join(dir, `.gate-events-clear-${process.pid}-${Date.now()}.tmp`)
  try {
    await mkdir(dir, { recursive: true })
    await writeFile(tempPath, '', { encoding: 'utf8', mode: 0o600 })
    await rename(tempPath, filePath)
    return { ok: true }
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined)
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export async function buildGateReport(options: {
  workspaceRoot: string
  dshHome?: string
  noCache?: boolean
  projectScope?: 'all' | 'current'
  activeProjectId?: string | null
  sourceFilter?: string
  correlation?: GateCorrelation
}): Promise<GateReport> {
  const dshHome = options.dshHome ?? dshHomeFromEnvironment()
  const filePath = gateEventsPath(dshHome)
  const records = await readGateEventsFile(filePath)
  const projectScope: 'all' | 'current' = options.projectScope === 'current' ? 'current' : 'all'
  const sourceFilter = typeof options.sourceFilter === 'string' && options.sourceFilter.trim()
    ? options.sourceFilter.trim()
    : 'all'

  const allOutcomes: ToolCallOutcome[] = records.map((record) => {
    const tool = typeof record.tool === 'string' ? record.tool : 'unknown'
    const status = typeof record.status === 'string' && record.status ? record.status : 'unknown'
    const codes = Array.isArray(record.codes)
      ? record.codes.filter((c): c is string => typeof c === 'string')
      : []
    const detail = typeof record.detail === 'string' ? record.detail : ''
    const source = typeof record.source === 'string' && record.source ? record.source : 'unknown'
    const cwd = typeof record.cwd === 'string' ? record.cwd : ''
    const severity = resolveSeverity(status)
    const category = severity === 'ok'
      ? 'completed'
      : classifyFailure({ tool, status, codes, detail, source })
    const outcome: ToolCallOutcome = {
      tool,
      status,
      codes,
      detail,
      sessionId: typeof record.sessionId === 'string' ? record.sessionId : '',
      at: typeof record.at === 'string' ? record.at : null,
      source,
      cwd,
      projectName: projectNameFromCwd(cwd),
      category,
      severity,
    }
    if (typeof record.durationMs === 'number' && Number.isFinite(record.durationMs) && record.durationMs >= 0) {
      outcome.durationMs = Math.round(record.durationMs)
    }
    for (const field of [...GATE_CORRELATION_FIELDS, 'parentSessionId'] as const) {
      if (typeof record[field] === 'string' && record[field]) outcome[field] = record[field]
    }
    return outcome
  })

  const projectOutcomes = projectScope === 'current'
    ? allOutcomes.filter((item) => matchesWorkspacePath(item.cwd, options.workspaceRoot))
    : allOutcomes

  const sourceMap = new Map<string, GateSourceSummary>()
  for (const key of KNOWN_SOURCES) {
    sourceMap.set(key, { source: key, calls: 0, completed: 0, pending: 0, errors: 0, failed: 0 })
  }
  for (const item of projectOutcomes) {
    const bucket = sourceMap.get(item.source) ?? {
      source: item.source,
      calls: 0,
      completed: 0,
      pending: 0,
      errors: 0,
      failed: 0,
    }
    bucket.calls += 1
    if (item.severity === 'ok') bucket.completed += 1
    else {
      bucket.failed += 1
      if (item.severity === 'pending') bucket.pending += 1
      else bucket.errors += 1
    }
    sourceMap.set(item.source, bucket)
  }
  const bySource = Array.from(sourceMap.values())

  const outcomes = sourceFilter === 'all'
    ? projectOutcomes
    : projectOutcomes.filter((item) => item.source === sourceFilter)

  const completed = outcomes.filter((item) => item.severity === 'ok')
  const failed = outcomes.filter((item) => item.severity !== 'ok')
  const pending = outcomes.filter((item) => item.severity === 'pending')
  const errors = outcomes.filter((item) => item.severity === 'error')

  const statusCounts = new Map<string, { count: number; severity: EventSeverity }>()
  const toolCounts = new Map<string, {
    calls: number
    completed: number
    pending: number
    errors: number
    failed: number
    sources: Set<string>
  }>()

  for (const item of outcomes) {
    const statusBucket = statusCounts.get(item.status) ?? { count: 0, severity: item.severity }
    statusBucket.count += 1
    statusCounts.set(item.status, statusBucket)

    const toolBucket = toolCounts.get(item.tool) ?? {
      calls: 0,
      completed: 0,
      pending: 0,
      errors: 0,
      failed: 0,
      sources: new Set<string>(),
    }
    toolBucket.calls += 1
    if (item.severity === 'ok') toolBucket.completed += 1
    else {
      toolBucket.failed += 1
      if (item.severity === 'pending') toolBucket.pending += 1
      else toolBucket.errors += 1
    }
    if (item.source) toolBucket.sources.add(item.source)
    toolCounts.set(item.tool, toolBucket)
  }

  const categoryCounts = new Map<string, { count: number; hasError: boolean }>()
  const codeCounts = new Map<string, number>()
  for (const item of failed) {
    const catBucket = categoryCounts.get(item.category) ?? { count: 0, hasError: false }
    catBucket.count += 1
    if (item.severity === 'error') catBucket.hasError = true
    categoryCounts.set(item.category, catBucket)
    for (const code of item.codes) codeCounts.set(code, (codeCounts.get(code) ?? 0) + 1)
  }

  const recentFailures = failed
    .slice()
    .sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))
    .slice(0, 80)

  return {
    generatedAt: new Date().toISOString(),
    scope: {
      workspaceRoot: path.resolve(options.workspaceRoot),
      sessionDir: filePath,
      sessionDirExists: existsSync(filePath),
      sessionsScanned: new Set(outcomes.map((item) => item.sessionId).filter(Boolean)).size,
      zstdAvailable: true,
      projectScope,
      sourceFilter,
      activeProjectId: options.activeProjectId ?? null,
      totalUnfiltered: allOutcomes.length,
      limits: [
        '数据直接来自 LDVH 落盘的实时事件账 gate-events.jsonl，环形保留最近 500 条，更早的记录已被覆盖。',
        '事件账已覆盖 MCP、DSH 原生工具、宿主 Hook、CLI 命令与 Git Gate 钩子。',
        '「待确认/半程（needs_human_gate、partial）」属正常交互流转，「实际异常/拦截」才代表失败或阻断；事件账不构成事实源。',
      ],
    },
    totals: {
      calls: outcomes.length,
      completed: completed.length,
      failed: failed.length,
      pending: pending.length,
      errors: errors.length,
    },
    bySource,
    byStatus: Array.from(statusCounts, ([status, entry]) => ({
      status,
      count: entry.count,
      severity: entry.severity,
    })).sort((a, b) => b.count - a.count || a.status.localeCompare(b.status)),
    byTool: Array.from(toolCounts, ([tool, counts]) => ({
      tool,
      calls: counts.calls,
      completed: counts.completed,
      pending: counts.pending,
      errors: counts.errors,
      failed: counts.failed,
      sources: Array.from(counts.sources),
    })).sort((a, b) => b.errors - a.errors || b.failed - a.failed || b.calls - a.calls),
    byCategory: Array.from(categoryCounts, ([category, entry]) => ({
      category,
      count: entry.count,
      severity: (entry.hasError ? 'error' : 'pending') as 'pending' | 'error',
    })).sort((a, b) => b.count - a.count),
    byCode: Array.from(codeCounts, ([code, count]) => ({ code, count }))
      .sort((a, b) => b.count - a.count),
    recentFailures,
    recentEvents: outcomes
      .filter((item) => options.correlation
        ? matchesGateCorrelation(item, options.correlation)
        : GATE_CORRELATION_FIELDS.some((field) => item[field]))
      .reverse().slice(0, 40),
  }
}
