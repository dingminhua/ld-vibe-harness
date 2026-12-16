import { Router, type Request, type Response } from 'express'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import yaml from 'js-yaml'
import { listObjects, showObject, OBJECT_TYPES, type ObjectType } from '../services/facts.js'
import type { LocalFactScope } from '../services/localFactReader.js'
import { ProjectScopeError, requestFactScope, requestProject } from '../services/requestScope.js'
import { compareTimestamps } from '../services/time.js'
import { loadPitfallStats, type PitfallStatsPayload } from '../services/rootLib.js'
import { getLatestChangeLogAt } from '../../shared/factChangeLog.js'

const router = Router()

export interface ListedObject {
  id: string
  type: string
  status: string
  title: string
  title_en?: string
  title_zh?: string
  path: string
  created?: string
  updated: string
  [key: string]: unknown
}

interface StatusOption {
  status: string
  count: number
}

const STATUS_PRIORITY: Record<string, number> = {
  draft: 8,
  active: 9,
  parked: 10,
  idea: 11,
  open: 12,
  done: 20,
  implemented: 21,
  dropped: 22,
  retired: 23,
  discarded: 24,
  archived: 25,
  deprecated: 26,
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function toStringValue(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function resolveListItemUpdated(value: Record<string, unknown>): string {
  return toStringValue(value.updated_at)
    || toStringValue(value.updated)
    || getLatestChangeLogAt(value.change_log)
    || ''
}

function normalizeItem(value: unknown): ListedObject | null {
  if (!isRecord(value)) return null
  const v5Object = typeof value.object_id === 'string' && typeof value.fact_type_key === 'string'
  const id = toStringValue(value.object_id) || toStringValue(value.id)
  if (!id) return null
  const type = toStringValue(value.fact_type_key) || toStringValue(value.type)
  const status = toStringValue(value.status)

  return {
    ...value,
    id,
    type,
    status,
    title: toStringValue(value.title),
    title_en: toStringValue(value.title_en) || undefined,
    title_zh: toStringValue(value.title_zh) || undefined,
    path: v5Object ? toStringValue(value.canonical_path) : toStringValue(value.path),
    created: v5Object ? toStringValue(value.created_at) || undefined : toStringValue(value.created) || undefined,
    updated: resolveListItemUpdated(value),
  }
}

function getResultItems(result: unknown): ListedObject[] {
  if (!isRecord(result) || !isRecord(result.data) || !Array.isArray(result.data.items)) return []
  return result.data.items
    .map(normalizeItem)
    .filter((item): item is ListedObject => Boolean(item))
}

function countByStatus(items: Array<{ status: string }>): Record<string, number> {
  return items.reduce<Record<string, number>>((counts, item) => {
    counts[item.status] = (counts[item.status] ?? 0) + 1
    return counts
  }, {})
}

function compareByUpdatedDesc<T extends { updated?: string; id: string }>(a: T, b: T): number {
  const timeDelta = compareTimestamps(b.updated, a.updated)
  if (timeDelta !== 0) return timeDelta
  return a.id.localeCompare(b.id)
}

function sortByUpdatedDesc<T extends { updated?: string; id: string }>(items: T[]): T[] {
  return [...items].sort(compareByUpdatedDesc)
}

function getStatusOptions(items: ListedObject[]): StatusOption[] {
  return Object.entries(countByStatus(items))
    .map(([status, count]) => ({ status, count }))
    .sort((a, b) => {
      const statusDelta = (STATUS_PRIORITY[a.status] ?? 50) - (STATUS_PRIORITY[b.status] ?? 50)
      if (statusDelta !== 0) return statusDelta
      if (a.count !== b.count) return b.count - a.count
      return a.status.localeCompare(b.status)
    })
}

const INTENT_PRIORITY_ORDER = ['P0', 'P1', 'P2', 'P3'] as const

function getIntentPriorityOptions(items: ListedObject[]): StatusOption[] {
  const counts = new Map<string, number>()
  for (const item of items) {
    if (typeof item.priority !== 'string') continue
    counts.set(item.priority, (counts.get(item.priority) ?? 0) + 1)
  }
  return INTENT_PRIORITY_ORDER.map((status) => ({ status, count: counts.get(status) ?? 0 }))
}

function hasDeadPaths(worktreeRoot: string, rawPaths: unknown): boolean {
  if (!Array.isArray(rawPaths)) return false
  const literalPaths = rawPaths
    .filter((p): p is string => typeof p === 'string' && p.trim().length > 0 && !/[*?]/.test(p))
    .map((p) => p.trim())
  if (literalPaths.length === 0) return false
  return literalPaths.every((rel) => !existsSync(path.resolve(worktreeRoot, rel)))
}

function enrichPitfallItem<T extends Record<string, unknown>>(
  item: T,
  worktreeRoot: string,
  stats: PitfallStatsPayload,
): T & { hit_count: number; last_hit_at: string | null; dead_paths: boolean } {
  const uid = typeof item.object_uid === 'string' ? item.object_uid : ''
  const stat = uid ? stats.pits[uid] : undefined
  return {
    ...item,
    hit_count: stat?.hit_count ?? 0,
    last_hit_at: stat?.last_hit_at ?? null,
    dead_paths: hasDeadPaths(worktreeRoot, item.paths),
  }
}

async function listObjectSummaries(type: ObjectType, scope: LocalFactScope): Promise<ListedObject[]> {
  const result = await listObjects(type, undefined, undefined, scope)
  if (!result.ok) return []
  return getResultItems(result)
}

async function readGoalRecord(projectPath: string): Promise<
  | { status: 'missing' }
  | { status: 'unreadable'; issues: Array<{ code: string; message: string; path: string }> }
  | { status: 'readable'; raw: Record<string, unknown>; frontmatterSource: string; statement: string }
> {
  const goalPath = path.join(projectPath, 'ldvh-base', 'goal.md')
  let raw: string
  try {
    raw = await readFile(goalPath, 'utf-8')
  } catch {
    return { status: 'missing' }
  }
  const lines = raw.split(/\r?\n/)
  if (lines[0]?.trim() !== '---') {
    return { status: 'unreadable', issues: [{ code: 'frontmatter_missing', message: 'goal.md 缺少 frontmatter', path: 'ldvh-base/goal.md' }] }
  }
  const endIdx = lines.findIndex((line, index) => index > 0 && line.trim() === '---')
  if (endIdx === -1) {
    return { status: 'unreadable', issues: [{ code: 'frontmatter_unclosed', message: 'goal.md frontmatter 未闭合', path: 'ldvh-base/goal.md' }] }
  }
  const frontmatterSource = lines.slice(1, endIdx).join('\n')
  const body = lines.slice(endIdx + 1).join('\n')
  let meta: Record<string, unknown>
  try {
    meta = yaml.load(frontmatterSource) as Record<string, unknown>
  } catch (err) {
    return {
      status: 'unreadable',
      issues: [{ code: 'frontmatter_parse_failed', message: `goal.md frontmatter 解析失败：${err instanceof Error ? err.message : String(err)}`, path: 'ldvh-base/goal.md' }],
    }
  }
  if (!isRecord(meta)) {
    return { status: 'unreadable', issues: [{ code: 'frontmatter_parse_failed', message: 'goal.md frontmatter 顶层不是键值映射', path: 'ldvh-base/goal.md' }] }
  }
  let statement = ''
  const stmtMatch = /^##\s*目标陈述\s*$/m.exec(body)
  if (stmtMatch) {
    const stmtSection = body.slice(stmtMatch.index + stmtMatch[0].length)
    const nextH2 = /^##\s/m.exec(stmtSection)
    statement = (nextH2 ? stmtSection.slice(0, nextH2.index) : stmtSection).trim()
  } else {
    statement = body.replace(/^# [^\n]*\n?/, '').trim()
  }
  return { status: 'readable', raw: meta, frontmatterSource, statement }
}

router.get('/goal', async (req: Request, res: Response): Promise<void> => {
  let project: { id: string; path: string }
  try {
    project = await requestProject(req)
  } catch (err) {
    if (err instanceof ProjectScopeError) {
      res.status(400).json({ ok: false, error: err.message })
      return
    }
    throw err
  }
  const record = await readGoalRecord(project.path)
  if (record.status === 'missing') {
    res.status(404).json({ ok: false, error: 'goal.md 不存在——Goal 事实对象尚未创建', exitCode: 'goal_missing' })
    return
  }
  if (record.status === 'unreadable') {
    const first = record.issues[0]
    res.status(500).json({ ok: false, error: first?.message ?? 'goal.md 读取失败', code: first?.code ?? 'goal_read_failed' })
    return
  }
  const meta = record.raw
  res.json({
    ok: true,
    goal: {
      goal_key: typeof meta.goal_key === 'string' ? meta.goal_key : 'project-goal',
      title: typeof meta.title === 'string' ? meta.title : '',
      status: typeof meta.status === 'string' ? meta.status : 'active',
      statement: record.statement,
      created_at: typeof meta.created_at === 'string' ? meta.created_at : undefined,
      change_log: Array.isArray(meta.change_log) ? meta.change_log : [],
      canonical_path: 'ldvh-base/goal.md',
      yaml_source: record.frontmatterSource,
      carrier: 'markdown',
      read_status: 'readable',
      field_issues: [],
      unparsed_structures: [],
      read_issues: [],
    },
  })
})

router.get('/:type', async (req: Request, res: Response): Promise<void> => {
  const type = req.params.type as ObjectType

  if (!OBJECT_TYPES.includes(type)) {
    res.status(400).json({
      ok: false,
      error: `Invalid object type: ${type}. Valid types: ${OBJECT_TYPES.join(', ')}`,
    })
    return
  }

  const status = typeof req.query.status === 'string' ? req.query.status : undefined
  let factScope: LocalFactScope
  try {
    factScope = await requestFactScope(req)
  } catch (scopeError) {
    if (scopeError instanceof ProjectScopeError) {
      res.status(400).json({ ok: false, error: scopeError.message })
      return
    }
    throw scopeError
  }
  const priority = type === 'intent' && typeof req.query.priority === 'string'
    ? req.query.priority
    : undefined
  if (priority && !INTENT_PRIORITY_ORDER.includes(priority as typeof INTENT_PRIORITY_ORDER[number])) {
    res.status(400).json({ ok: false, error: `Invalid intent priority: ${priority} (P0/P1/P2/P3)` })
    return
  }

  const result = await listObjects(type, undefined, status, factScope)
  if (!result.ok) {
    res.status(typeof result.exitCode === 'string' ? 503 : 500).json(result)
    return
  }

  const allItems = getResultItems(result)
  const pitStats = type === 'pitfall' ? await loadPitfallStats(factScope.governedProjectId) : null
  const enrichedAll = pitStats
    ? allItems.map((item) => enrichPitfallItem(item, factScope.worktreeLocator, pitStats))
    : allItems
  const items = type === 'intent'
    ? enrichedAll.filter((item) => !priority || item.priority === priority)
    : enrichedAll

  if (isRecord(result.data)) {
    const statusItems = status ? await listObjectSummaries(type, factScope) : enrichedAll
    result.data.statusTotal = statusItems.length
    result.data.formOptions = []
    result.data.formTotal = enrichedAll.length
    if (type === 'intent') {
      const unfilteredItems = status ? statusItems : enrichedAll
      const statusPool = unfilteredItems.filter((item) => !priority || item.priority === priority)
      result.data.statusOptions = getStatusOptions(statusPool)
      result.data.statusDisplayTotal = statusPool.length
      result.data.priorityOptions = getIntentPriorityOptions(enrichedAll)
      result.data.priorityTotal = enrichedAll.length
    } else {
      result.data.statusOptions = getStatusOptions(statusItems)
    }
    result.data.items = sortByUpdatedDesc(items)
    if (isRecord(result.summary) && typeof result.summary.count === 'number') {
      result.summary.count = items.length
    }
  }

  res.json(result)
})

router.get('/:type/:id', async (req: Request, res: Response): Promise<void> => {
  const type = req.params.type as ObjectType
  const id = req.params.id

  if (!OBJECT_TYPES.includes(type)) {
    res.status(400).json({
      ok: false,
      error: `Invalid object type: ${type}. Valid types: ${OBJECT_TYPES.join(', ')}`,
    })
    return
  }

  let factScope: LocalFactScope
  try {
    factScope = await requestFactScope(req)
  } catch (scopeError) {
    if (scopeError instanceof ProjectScopeError) {
      res.status(400).json({ ok: false, error: scopeError.message })
      return
    }
    throw scopeError
  }
  const result = await showObject(id, factScope)

  if (!result.ok) {
    res.status(typeof result.exitCode === 'string' ? 503 : 404).json(result)
    return
  }
  const resultType = isRecord(result.data) && typeof result.data.fact_type_key === 'string'
    ? result.data.fact_type_key
    : isRecord(result.data) && isRecord(result.data.object_ref)
      && typeof result.data.object_ref.fact_type_key === 'string'
      ? result.data.object_ref.fact_type_key
      : undefined
  if (resultType !== undefined && resultType !== type) {
    res.status(404).json({
      ok: false,
      error: `Object not found for type ${type}: ${id}`,
      stderr: '',
      exitCode: 1,
    })
    return
  }

  if (type === 'pitfall' && isRecord(result.data)) {
    const stats = await loadPitfallStats(factScope.governedProjectId)
    result.data = enrichPitfallItem(result.data, factScope.worktreeLocator, stats)
  }

  res.json(result)
})

export default router
