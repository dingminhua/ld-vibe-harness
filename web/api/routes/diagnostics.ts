import { Router, type Request, type Response } from 'express'
import {
  buildGateReport,
  clearGateReportEvents,
} from '../services/runtimeDiagnostics.js'
import { LDVH_WORKSPACE_ROOT } from '../services/pytools.js'
import { requestProject } from '../services/requestScope.js'

const router = Router()

function fail(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ ok: false, error: { code, message } })
}

router.get('/gate', async (req: Request, res: Response) => {
  try {
    const project = await requestProject(req).catch(() => null)
    const workspaceRoot = project?.path ?? LDVH_WORKSPACE_ROOT
    const projectScope = req.query.projectScope === 'current' ? 'current' : 'all'
    const sourceFilter = typeof req.query.source === 'string' && req.query.source.trim()
      ? req.query.source.trim()
      : 'all'
    const report = await buildGateReport({
      workspaceRoot,
      projectScope,
      activeProjectId: project?.id ?? null,
      sourceFilter,
    })
    res.json({ ok: true, ...report })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    fail(res, 500, 'GATE_REPORT_FAILED', message)
  }
})

router.post('/gate/clear', async (_req: Request, res: Response) => {
  try {
    const result = await clearGateReportEvents()
    if (!result.ok) {
      fail(res, 500, 'GATE_CLEAR_FAILED', result.error ?? 'Failed to clear gate events')
      return
    }
    res.json({ ok: true })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    fail(res, 500, 'GATE_CLEAR_FAILED', message)
  }
})

export default router
