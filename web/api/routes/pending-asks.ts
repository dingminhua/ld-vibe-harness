import { Router, type Request, type Response } from 'express'

interface PendingAskModule {
  decidePendingAsk: (dataPath: unknown, requestId: string, decision: string) => Promise<Record<string, unknown> | null>
  enrichPendingAskSnapshot: (record: Record<string, unknown> | null) => Record<string, unknown> | null
  getPendingAsk: (dataPath: unknown, requestId: string) => Promise<Record<string, unknown> | null>
  pausePendingAsk: (dataPath: unknown, requestId: string) => Promise<Record<string, unknown> | null>
  sanitizeRequestId: (raw: unknown) => string | null
  startPendingAskCountdown: (dataPath: unknown, requestId: string) => Promise<Record<string, unknown> | null>
  timeoutPendingAsk: (dataPath: unknown, requestId: string) => Promise<Record<string, unknown> | null>
  VALID_REVIEW_DECISIONS: Set<string>
}

interface DataPathsModule {
  createDataPathResolver: () => unknown
}

let cachedMods: Promise<{ pendingAsks: PendingAskModule; dataPath: unknown }> | null = null

async function loadModules(): Promise<{ pendingAsks: PendingAskModule; dataPath: unknown }> {
  if (!cachedMods) {
    cachedMods = (async () => {
      const pendingUrl = new URL('../../../lib/pending-asks.js', import.meta.url).href
      const dataPathsUrl = new URL('../../../lib/data-paths.js', import.meta.url).href
      const [pendingAsks, dataPaths] = await Promise.all([
        import(pendingUrl) as Promise<PendingAskModule>,
        import(dataPathsUrl) as Promise<DataPathsModule>,
      ])
      return { pendingAsks, dataPath: dataPaths.createDataPathResolver() }
    })()
  }
  return cachedMods
}

const router = Router()

router.get('/:requestId', async (req: Request, res: Response): Promise<void> => {
  const { pendingAsks, dataPath } = await loadModules()
  const requestId = pendingAsks.sanitizeRequestId(req.params.requestId)
  if (requestId === null) {
    res.status(400).json({ ok: false, error: 'invalid requestId' })
    return
  }
  const record = await pendingAsks.getPendingAsk(dataPath, requestId)
  if (!record) {
    res.status(404).json({ ok: false, error: 'pending ask not found' })
    return
  }
  res.json({ ok: true, value: pendingAsks.enrichPendingAskSnapshot(record) })
})

router.post('/:requestId/start', async (req: Request, res: Response): Promise<void> => {
  const { pendingAsks, dataPath } = await loadModules()
  const requestId = pendingAsks.sanitizeRequestId(req.params.requestId)
  if (requestId === null) {
    res.status(400).json({ ok: false, error: 'invalid requestId' })
    return
  }
  const updated = await pendingAsks.startPendingAskCountdown(dataPath, requestId)
  if (!updated) {
    res.status(404).json({ ok: false, error: 'pending ask not found' })
    return
  }
  res.json({ ok: true, value: pendingAsks.enrichPendingAskSnapshot(updated) })
})

router.post('/:requestId/pause', async (req: Request, res: Response): Promise<void> => {
  const { pendingAsks, dataPath } = await loadModules()
  const requestId = pendingAsks.sanitizeRequestId(req.params.requestId)
  if (requestId === null) {
    res.status(400).json({ ok: false, error: 'invalid requestId' })
    return
  }
  const updated = await pendingAsks.pausePendingAsk(dataPath, requestId)
  if (!updated) {
    res.status(404).json({ ok: false, error: 'pending ask not found' })
    return
  }
  res.json({ ok: true, value: pendingAsks.enrichPendingAskSnapshot(updated) })
})

router.post('/:requestId/decide', async (req: Request, res: Response): Promise<void> => {
  const { pendingAsks, dataPath } = await loadModules()
  const requestId = pendingAsks.sanitizeRequestId(req.params.requestId)
  if (requestId === null) {
    res.status(400).json({ ok: false, error: 'invalid requestId' })
    return
  }
  const decision = typeof req.body?.decision === 'string' ? req.body.decision.trim() : ''
  if (!pendingAsks.VALID_REVIEW_DECISIONS.has(decision)) {
    res.status(400).json({ ok: false, error: 'decision must be review | self-review | skip' })
    return
  }
  const updated = await pendingAsks.decidePendingAsk(dataPath, requestId, decision)
  if (!updated) {
    res.status(404).json({ ok: false, error: 'pending ask not found' })
    return
  }
  res.json({ ok: true, value: pendingAsks.enrichPendingAskSnapshot(updated) })
})

router.post('/:requestId/timeout', async (req: Request, res: Response): Promise<void> => {
  const { pendingAsks, dataPath } = await loadModules()
  const requestId = pendingAsks.sanitizeRequestId(req.params.requestId)
  if (requestId === null) {
    res.status(400).json({ ok: false, error: 'invalid requestId' })
    return
  }
  const updated = await pendingAsks.timeoutPendingAsk(dataPath, requestId)
  if (!updated) {
    res.status(404).json({ ok: false, error: 'pending ask not found' })
    return
  }
  res.json({ ok: true, value: pendingAsks.enrichPendingAskSnapshot(updated) })
})

export default router
