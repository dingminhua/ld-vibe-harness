import { Router, type Request, type Response } from 'express'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import {
  buildGateReport,
  dshHomeFromEnvironment,
} from '../services/runtimeDiagnostics.js'
import { LDVH_WORKSPACE_ROOT } from '../services/pytools.js'
import { ProjectScopeError, requestProject } from '../services/requestScope.js'

const router = Router()

function ldvhHome(): string {
  return path.join(dshHomeFromEnvironment(), 'ldvh')
}

function fail(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ ok: false, error: { code, message } })
}

router.get('/gate', async (req: Request, res: Response) => {
  try {
    const project = await requestProject(req).catch(() => null)
    const workspaceRoot = project?.path ?? LDVH_WORKSPACE_ROOT
    const report = await buildGateReport({ workspaceRoot })
    res.json({ ok: true, ...report })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    fail(res, 500, 'GATE_REPORT_FAILED', message)
  }
})


type RunRecord = {
  at?: string
  task?: string
  tasks?: string[]
  stage?: string
  code?: string
  action?: string
  object_uid?: string
  watermark?: unknown
  gap?: unknown
  per_task?: unknown
  pending_entry_id?: string | null
  note?: string
}

async function readJsonFile<T>(filePath: string, fallback: T): Promise<T> {
  if (!existsSync(filePath)) return fallback
  try {
    return JSON.parse(await readFile(filePath, 'utf8')) as T
  } catch {
    return fallback
  }
}


router.get('/queue', async (_req: Request, res: Response) => {
  try {
    const home = ldvhHome()
    const runsFile = path.join(home, 'idle-checkpoint-runs.json')
    const runsFileContent = await readJsonFile<{ runs?: RunRecord[] }>(runsFile, {})
    const runs = Array.isArray(runsFileContent.runs) ? runsFileContent.runs : []

    const stageCounts = new Map<string, number>()
    for (const run of runs) {
      const stage = typeof run.stage === 'string' ? run.stage : 'unknown'
      stageCounts.set(stage, (stageCounts.get(stage) ?? 0) + 1)
    }

    res.json({
      ok: true,
      generatedAt: new Date().toISOString(),
      scope: {
        ldvhHome: home,
        runsFileExists: existsSync(runsFile),
        limits: [
          '运行记录在插件数据目录下的 ldvh/ 子目录，属本机当前用户的运行账，不随仓库分发。',
          '运行记录是环形缓冲（保留最近 50 条），更早的轮次已被覆盖。',
          'ActivityLog 只在内存，进程退出即消失——但失败轮次的 stop_reason 与 residual 首项自 2026-11-03 起写入运行记录的 note 字段，故「为什么 stopped」在保留窗口内可回看。',
        ],
      },
      runs: {
        total: runs.length,
        byStage: Array.from(stageCounts, ([stage, count]) => ({ stage, count }))
          .sort((a, b) => b.count - a.count),
        recent: runs.slice(-20).reverse().map((run) => ({
          at: run.at ?? null,
          stage: run.stage ?? 'unknown',
          code: run.code ?? null,
          action: run.action ?? null,
          task: run.task ?? null,
          note: (run.note ?? '').slice(0, 300) || null,
          pending_entry_id: run.pending_entry_id ?? null,
        })),
      },
    })
  } catch (error) {
    if (error instanceof ProjectScopeError) {
      fail(res, 400, 'PROJECT_SCOPE_INVALID', error.message)
      return
    }
    const message = error instanceof Error ? error.message : String(error)
    fail(res, 500, 'QUEUE_REPORT_FAILED', message)
  }
})


export default router
