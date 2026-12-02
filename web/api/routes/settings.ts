import { Router, type Request, type Response } from 'express'
import { readGovernedProjectsSettings, updateProjectColor } from '../services/governedProjectsSettings.js'
import { scanWorkspaceWorktrees, workspaceRootForWorktreeScan } from '../services/workspaceWorktrees.js'

const router = Router()

// 与 Host 代理共用同一路径形状：前端 API_ROOT=/api 时请求 /api/governed-projects，
// 而本 router 同时挂在 /api/settings 与 /api 两处，使独立看板与 DSH 内嵌 iframe
// 都能读到同一份 ~/.ldvh/ldvh/governed-projects.yaml（颜色亦同源）。
async function listGoverned(_req: Request, res: Response): Promise<void> {
  try {
    const settings = await readGovernedProjectsSettings()
    res.json({ ok: true, value: settings, ...settings })
  } catch (error) { res.status(422).json({ ok: false, error: error instanceof Error ? error.message : String(error) }) }
}
router.get('/governed-projects', listGoverned)

// 兼容旧前端的 /with-colors 路径：独立看板此前请求它得到 404（显示 0 个项目），
// 现复用同一实现，列名与颜色与 Host 的 readGovernedProjectsWithColors 一致。
router.get('/governed-projects/with-colors', listGoverned)

router.get('/workspace-worktrees', async (_req: Request, res: Response): Promise<void> => {
  try {
    const settings = await readGovernedProjectsSettings()
    const items = await scanWorkspaceWorktrees(settings.projects)
    res.json({ ok: true, workspaceRoot: workspaceRootForWorktreeScan(), items })
  } catch (error) {
    res.status(422).json({ ok: false, error: error instanceof Error ? error.message : String(error) })
  }
})

router.post('/governed-projects/verify', (_req: Request, res: Response): void => {
  res.status(501).json({ ok: false, error: '管辖验证已归 LDVH 设置页（/ldvh/settings → 管辖项目配置 → 检查）。' })
})

router.put('/governed-projects', (_req: Request, res: Response): void => {
  res.status(501).json({ ok: false, error: '管辖项目配置为只读：请使用 LDVH 设置页（/ldvh/settings）修改登记；项目颜色也可在设置页调整。' })
})

export default router

router.put('/governed-projects/color', async (req: Request, res: Response): Promise<void> => {
  const body = req.body as { projectId?: unknown; color?: unknown }
  if (typeof body.projectId !== 'string' || !body.projectId) {
    res.status(400).json({ ok: false, error: 'projectId 是必填字段' })
    return
  }
  try {
    const settings = await readGovernedProjectsSettings()
    if (!settings.projects.some((project) => project.id === body.projectId)) {
      res.status(404).json({ ok: false, error: `未登记的项目：${body.projectId}` })
      return
    }
    const requestedColor = typeof body.color === 'string' ? body.color : undefined
    const updated = await updateProjectColor(body.projectId, body.color === null ? undefined : requestedColor)
    res.json({ ok: true, projects: updated.projects })
  } catch (error) { res.status(422).json({ ok: false, error: error instanceof Error ? error.message : String(error) }) }
})
