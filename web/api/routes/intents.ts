import { Router, type Request, type Response } from 'express'
import path from 'node:path'
import { ProjectScopeError, requestProject } from '../services/requestScope.js'
import { loadIntentModules } from '../services/rootLib.js'

const router = Router()

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function cleanStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out = value
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim())
  return out.length > 0 ? [...new Set(out)] : undefined
}

router.get('/board', async (req: Request, res: Response): Promise<void> => {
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

  const includeTerminal = req.query.status === 'all' || req.query.includeTerminal === 'true'
  const { dataPath, inbox, writer } = await loadIntentModules()
  const factSourceRoot = path.join(project.path, 'ldvh-base')

  const [listed, inboxDrafts] = await Promise.all([
    writer.listIntentObjects({
      factSourceRoot,
      status: 'all',
      limit: 500,
    }),
    inbox.listInboxDrafts({ dataPath, projectId: project.id }),
  ])

  if (!listed.ok) {
    res.status(500).json({ ok: false, error: listed.error.message, code: listed.error.code })
    return
  }

  const allItems = listed.value.items
  const otherBranches = await writer.listOtherBranchIntents({
    projectRoot: project.path,
    currentUids: listed.value.all_uids ?? allItems.map((item) => item.object_uid),
  })

  const normalizeStatus = (s: string) => (s === 'open' ? 'active' : s === 'implemented' ? 'done' : s === 'discarded' ? 'dropped' : s)
  const counts = {
    active: allItems.filter((i) => normalizeStatus(i.status) === 'active').length,
    parked: allItems.filter((i) => i.status === 'parked').length,
    idea: allItems.filter((i) => i.status === 'idea').length,
    done: allItems.filter((i) => normalizeStatus(i.status) === 'done').length,
    dropped: allItems.filter((i) => normalizeStatus(i.status) === 'dropped').length,
    inbox: inboxDrafts.length,
    otherBranches: otherBranches.length,
  }

  const items = includeTerminal
    ? allItems
    : allItems.filter((i) => !['done', 'dropped', 'implemented', 'discarded'].includes(i.status))

  res.json({
    ok: true,
    project,
    items,
    inbox: inboxDrafts,
    otherBranches,
    counts,
    invalid: listed.value.invalid,
  })
})

router.post('/inbox/:id/promote', async (req: Request, res: Response): Promise<void> => {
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

  const draftId = String(req.params.id ?? '').trim()
  if (!draftId) {
    res.status(400).json({ ok: false, error: 'Missing draft id' })
    return
  }

  const { dataPath, inbox, writer, authoritativeSignature } = await loadIntentModules()
  const draft = await inbox.getInboxDraft({ dataPath, projectId: project.id, draftId })
  if (!draft) {
    res.status(404).json({ ok: false, error: `Inbox draft "${draftId}" not found` })
    return
  }

  const body = isRecord(req.body) ? req.body : {}
  const targetStatus = typeof body.status === 'string' && ['active', 'parked', 'idea'].includes(body.status)
    ? body.status
    : 'active'
  const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : draft.title
  const priority = typeof body.priority === 'string' && ['P0', 'P1', 'P2', 'P3'].includes(body.priority)
    ? body.priority
    : draft.priority
  const paths = cleanStringArray(body.paths) ?? (draft.paths.length > 0 ? draft.paths : undefined)
  const bodyMarkdown = typeof body.body === 'string' && body.body.trim()
    ? body.body.trim()
    : (draft.body || draft.title)

  const created = await writer.createIntentObject({
    factSourceRoot: path.join(project.path, 'ldvh-base'),
    frontmatterDraft: {
      title,
      status: targetStatus,
      ...(priority ? { priority } : {}),
      ...(paths ? { paths } : {}),
      change_summary: '在 Web 看板认领本机草稿并转为正式 Intent',
    },
    bodyMarkdown,
    sessionSignature: authoritativeSignature({ provider: 'web-dashboard', model: 'human' }),
  })

  if (!created.ok) {
    res.status(422).json({ ok: false, error: created.error.message, code: created.error.code, details: created.error.details })
    return
  }

  await inbox.takeInboxDraft({ dataPath, projectId: project.id, draftId }).catch(() => {})
  res.json({
    ok: true,
    intent: created.value,
    promotedFromDraftId: draftId,
  })
})

router.post('/inbox/:id/dismiss', async (req: Request, res: Response): Promise<void> => {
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

  const draftId = String(req.params.id ?? '').trim()
  const { dataPath, inbox } = await loadIntentModules()
  const resDismiss = await inbox.dismissInboxDraft({ dataPath, projectId: project.id, draftId })
  if (!resDismiss.ok) {
    res.status(404).json({ ok: false, error: resDismiss.error.message, code: resDismiss.error.code })
    return
  }
  res.json({ ok: true, dismissed: resDismiss.value.draft })
})

router.patch('/:uid', async (req: Request, res: Response): Promise<void> => {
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

  const objectUid = String(req.params.uid ?? '').trim()
  const body = isRecord(req.body) ? req.body : {}
  const nextStatus = typeof body.status === 'string' ? body.status.trim() : ''
  if (!objectUid || !['active', 'parked', 'idea', 'done', 'dropped'].includes(nextStatus)) {
    res.status(400).json({ ok: false, error: 'Valid uid and status (active|parked|idea|done|dropped) are required' })
    return
  }

  const { writer, authoritativeSignature } = await loadIntentModules()
  const factSourceRoot = path.join(project.path, 'ldvh-base')
  const current = await writer.readIntentObject({ factSourceRoot, objectUid, currentProjectId: project.id })
  if (!current.ok) {
    res.status(404).json({ ok: false, error: current.error.message, code: current.error.code })
    return
  }

  const isTerminal = nextStatus === 'done' || nextStatus === 'dropped'
  const disposition = typeof body.disposition === 'string' && body.disposition.trim()
    ? body.disposition.trim()
    : (nextStatus === 'done' ? '已在看板标记为完成' : nextStatus === 'dropped' ? '已在看板标记为放弃' : undefined)

  const updated = await writer.updateIntentObject({
    factSourceRoot,
    objectUid: current.value.object_uid,
    expectedFingerprint: current.value.fingerprint,
    frontmatterAfter: {
      status: nextStatus,
      ...(isTerminal && disposition ? { disposition } : {}),
    },
    changeSummary: `Web 看板流转状态为 ${nextStatus}`,
    sessionSignature: authoritativeSignature({ provider: 'web-dashboard', model: 'human' }),
  })

  if (!updated.ok) {
    res.status(422).json({ ok: false, error: updated.error.message, code: updated.error.code, details: updated.error.details })
    return
  }

  res.json({ ok: true, intent: updated.value })
})

export default router
