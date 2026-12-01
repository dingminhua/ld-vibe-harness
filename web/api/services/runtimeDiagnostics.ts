import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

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

export type ToolCallOutcome = {
  tool: string
  status: string
  codes: string[]
  detail: string
  sessionId: string
  at: string | null
}

export type DiagnosticsScope = {
  workspaceRoot: string
  sessionDir: string
  sessionDirExists: boolean
  sessionsScanned: number
  zstdAvailable: boolean
  limits: string[]
  cachedAt?: string
}

export type GateReport = {
  generatedAt: string
  scope: DiagnosticsScope
  totals: {
    calls: number
    completed: number
    failed: number
  }
  byTool: { tool: string; calls: number; completed: number; failed: number }[]
  byStatus: { status: string; count: number }[]
  byCategory: { category: string; count: number }[]
  byCode: { code: string; count: number }[]
  recentFailures: ToolCallOutcome[]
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
    category: 'human_gate_pending',
    patterns: [
      /requires an explicit Human confirmation/i,
      /human did not confirm/i,
      /human did not choose an option/i,
      /未决策不是答复/i,
      /requires an explicit Human routing decision/i,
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
    patterns: [/not a verbatim excerpt/i, /600-char/, /conclusion is longer/],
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

function classifyFailure(text: string): string {
  for (const { category, patterns } of FAILURE_CATEGORIES) {
    if (patterns.some((pattern) => pattern.test(text))) return category
  }
  return 'other'
}

export function invalidateGateReportCache(): void {
  // 事件账直读无缓存，保留该导出以兼容既有调用方
}

type GateEventRecord = {
  at?: string
  tool?: string
  status?: string
  codes?: string[]
  detail?: string
  sessionId?: string
  cwd?: string
  source?: string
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

export async function buildGateReport(options: {
  workspaceRoot: string
  dshHome?: string
  noCache?: boolean
}): Promise<GateReport> {
  const dshHome = options.dshHome ?? dshHomeFromEnvironment()
  const filePath = gateEventsPath(dshHome)
  const records = await readGateEventsFile(filePath)

  const outcomes: ToolCallOutcome[] = records.map((record) => ({
    tool: typeof record.tool === 'string' ? record.tool : 'unknown',
    status: typeof record.status === 'string' && record.status ? record.status : 'unknown',
    codes: Array.isArray(record.codes) ? record.codes.filter((c): c is string => typeof c === 'string') : [],
    detail: typeof record.detail === 'string' ? record.detail : '',
    sessionId: typeof record.sessionId === 'string' ? record.sessionId : '',
    at: typeof record.at === 'string' ? record.at : null,
  }))

  const completed = outcomes.filter((item) => item.status === 'completed')
  const failed = outcomes.filter((item) => item.status !== 'completed')

  const statusCounts = new Map<string, number>()
  const toolCounts = new Map<string, { calls: number; completed: number; failed: number }>()
  for (const item of outcomes) {
    statusCounts.set(item.status, (statusCounts.get(item.status) ?? 0) + 1)
    const bucket = toolCounts.get(item.tool) ?? { calls: 0, completed: 0, failed: 0 }
    bucket.calls += 1
    if (item.status === 'completed') bucket.completed += 1
    else bucket.failed += 1
    toolCounts.set(item.tool, bucket)
  }

  const categoryCounts = new Map<string, number>()
  const codeCounts = new Map<string, number>()
  for (const item of failed) {
    const category = classifyFailure(`${item.detail} ${item.codes.join(' ')}`)
    categoryCounts.set(category, (categoryCounts.get(category) ?? 0) + 1)
    for (const code of item.codes) codeCounts.set(code, (codeCounts.get(code) ?? 0) + 1)
  }

  const recentFailures = failed
    .slice()
    .sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))
    .slice(0, 60)

  return {
    generatedAt: new Date().toISOString(),
    scope: {
      workspaceRoot: path.resolve(options.workspaceRoot),
      sessionDir: filePath,
      sessionDirExists: existsSync(filePath),
      sessionsScanned: new Set(outcomes.map((item) => item.sessionId).filter(Boolean)).size,
      zstdAvailable: true,
      limits: [
        '数据直接来自 LDVH 自己落盘的实时事件账 gate-events.jsonl，环形保留最近 500 条，更早的记录已被覆盖。',
        '事件账覆盖 LDVH 工具调用结果与 Hook 门禁拦截（拒绝、需 Human 确认），不含其他工具的调用。',
        '事件账反映调用实况，不是事实源，不构成事实对象。',
      ],
    },
    totals: { calls: outcomes.length, completed: completed.length, failed: failed.length },
    byStatus: Array.from(statusCounts, ([status, count]) => ({ status, count }))
      .sort((a, b) => b.count - a.count || a.status.localeCompare(b.status)),
    byTool: Array.from(toolCounts, ([tool, counts]) => ({ tool, ...counts }))
      .sort((a, b) => b.failed - a.failed || b.calls - a.calls),
    byCategory: Array.from(categoryCounts, ([category, count]) => ({ category, count }))
      .sort((a, b) => b.count - a.count),
    byCode: Array.from(codeCounts, ([code, count]) => ({ code, count }))
      .sort((a, b) => b.count - a.count),
    recentFailures,
  }
}
