import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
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

export type ObservationProjection = {
  at: string | null
  anchor: string | null
  phenomenon: string | null
  status: string | null
  group: string | null
}

export type ObservationGroupRow = {
  group: string
  pendingCount: number
  promotionReady: boolean
  firstAt: string | null
  lastAt: string | null
  latestPhenomenon: string | null
}

export type FrictionObservationReport = {
  ok: boolean
  generatedAt: string
  scope: {
    ldvhHome: string
    bufferDir: string
    bufferDirExists: boolean
    files: string[]
    threshold: number
    limits: string[]
  }
  totals: {
    entries: number
    byStatus: { status: string; count: number }[]
    projects: number
  }
  groups: ObservationGroupRow[]
  recent: ObservationProjection[]
}

const OBSERVATION_STATUSES = new Set(['pending', 'promoted', 'discarded', 'evicted'])

const OBSERVATION_THRESHOLD = 3


export type ExperienceBufferProjection = {
  at: string | null
  anchor: string | null
  phenomenon: string | null
  status: string | null
}


export async function buildFrictionObservationReport(options: {
  dshHome?: string
} = {}): Promise<FrictionObservationReport> {
  const dshHome = options.dshHome ?? dshHomeFromEnvironment()
  const ldvhHome = path.join(dshHome, 'ldvh')
  const bufferDir = path.join(ldvhHome, 'friction-observations')

  const limits: string[] = [
    '摩擦观察是**非事实对象**的本地运行状态（36 §8.8）：不进事实源、无对象身份，故本页不提供「点击进入详情」。',
    '按规范只呈现现象/时间/来源/状态四项；`evidence` 全文与 `promoted_to` 不在呈现面内（36 §8.8 第 2 条）。',
    `阈值 N=${OBSERVATION_THRESHOLD} 固定不可配置；「攒到几分」= 同组 pending 条目数。`,
    '观察材料按管辖项目分文件；本页汇总全部项目。条目保留期 pending 90 天、终态 90 天，容量 200/项目。',
    '本页只读：不写观察载体、不改账本。',
  ]

  let files: string[] = []
  let bufferDirExists = false
  try {
    const names = await readdir(bufferDir)
    files = names.filter((name) => name.endsWith('.jsonl')).sort()
    bufferDirExists = true
  } catch {
    bufferDirExists = false
  }

  type Row = {
    at?: string
    anchor?: string
    phenomenon?: string
    status?: string
    group?: string
  }

  const rows: Row[] = []
  let skippedLines = 0
  for (const name of files) {
    let text = ''
    try {
      text = await readFile(path.join(bufferDir, name), 'utf8')
    } catch {
      skippedLines += 1
      continue
    }
    for (const line of text.split('\n')) {
      const trimmed = line.trim()
      if (trimmed === '') continue
      try {
        const parsed = JSON.parse(trimmed) as Row
        if (typeof parsed.status === 'string' && !OBSERVATION_STATUSES.has(parsed.status)) {
          skippedLines += 1
          continue
        }
        rows.push(parsed)
      } catch {
        skippedLines += 1
      }
    }
  }

  const statusCounts = new Map<string, number>()
  for (const row of rows) {
    const status = typeof row.status === 'string' ? row.status : 'unknown'
    statusCounts.set(status, (statusCounts.get(status) ?? 0) + 1)
  }

  const groupMap = new Map<string, Row[]>()
  for (const row of rows) {
    if (row.status !== 'pending') continue
    const group = typeof row.group === 'string' && row.group !== '' ? row.group : '(无组)'
    if (!groupMap.has(group)) groupMap.set(group, [])
    groupMap.get(group)!.push(row)
  }

  const groups: ObservationGroupRow[] = Array.from(groupMap, ([group, entries]) => {
    const times = entries
      .map((entry) => (typeof entry.at === 'string' ? entry.at : null))
      .filter((value): value is string => value !== null)
      .sort()
    const latest = entries
      .slice()
      .sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')))[0]
    return {
      group,
      pendingCount: entries.length,
      promotionReady: entries.length >= OBSERVATION_THRESHOLD,
      firstAt: times[0] ?? null,
      lastAt: times[times.length - 1] ?? null,
      latestPhenomenon: typeof latest?.phenomenon === 'string' ? latest.phenomenon : null,
    }
  }).sort((a, b) => b.pendingCount - a.pendingCount || a.group.localeCompare(b.group))

  const recent: ObservationProjection[] = rows
    .slice()
    .sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')))
    .slice(0, 40)
    .map((row) => ({
      at: typeof row.at === 'string' ? row.at : null,
      anchor: typeof row.anchor === 'string' ? row.anchor : null,
      phenomenon: typeof row.phenomenon === 'string' ? row.phenomenon : null,
      status: typeof row.status === 'string' ? row.status : null,
      group: typeof row.group === 'string' ? row.group : null,
    }))

  if (skippedLines > 0) {
    limits.push(`另有 ${skippedLines} 行无法解析或状态在闭集外，已跳过并如实计数（不伪装成「本来就没有」）。`)
  }

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    scope: {
      ldvhHome,
      bufferDir,
      bufferDirExists,
      files,
      threshold: OBSERVATION_THRESHOLD,
      limits,
    },
    totals: {
      entries: rows.length,
      byStatus: Array.from(statusCounts, ([status, count]) => ({ status, count })).sort(
        (a, b) => b.count - a.count,
      ),
      projects: files.length,
    },
    groups,
    recent,
  }
}
