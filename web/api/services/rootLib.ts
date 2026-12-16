import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { LDVH_ROOT } from './pytools.js'

export interface PitfallStatEntry {
  hit_count: number
  last_hit_at: string | null
}

export interface PitfallStatsPayload {
  version: number
  pits: Record<string, PitfallStatEntry>
}

export interface IntentInboxDraft {
  draft_id: string
  title: string
  priority?: string
  paths: string[]
  body: string
  status: string
  source_conversation: string | null
  created_at: string
}

export interface IntentListItem {
  object_uid: string
  fact_type_key: string
  file: string
  fingerprint: string
  title: string
  status: string
  raw_status?: string
  priority?: string
  paths?: string[]
  created_at: string
}

export interface OtherBranchIntentItem {
  object_uid: string
  title: string
  status: string
  priority?: string
  paths?: string[]
  created_at: string
  branch_badge: string
  file: string
}

type OpResult<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string; details?: Record<string, unknown> } }

interface DataPathsModule {
  createDataPathResolver: (override?: string) => (...segments: string[]) => string
}

interface PitfallStatsModule {
  readPitfallStats: (opts?: { dataPath?: (...segments: string[]) => string; projectId?: string }) => Promise<PitfallStatsPayload>
}

interface IntentInboxModule {
  listInboxDrafts: (opts?: { dataPath?: (...segments: string[]) => string; projectId?: string; includeDismissed?: boolean }) => Promise<IntentInboxDraft[]>
  getInboxDraft: (opts?: { dataPath?: (...segments: string[]) => string; projectId?: string; draftId?: string }) => Promise<IntentInboxDraft | null>
  dismissInboxDraft: (opts?: { dataPath?: (...segments: string[]) => string; projectId?: string; draftId?: string }) => Promise<OpResult<{ draft: IntentInboxDraft }>>
  takeInboxDraft: (opts?: { dataPath?: (...segments: string[]) => string; projectId?: string; draftId?: string }) => Promise<OpResult<{ draft: IntentInboxDraft }>>
}

interface IntentWriterModule {
  createIntentObject: (args: Record<string, unknown>) => Promise<OpResult<{ object_uid: string; file: string; fingerprint: string; status: string }>>
  readIntentObject: (args: Record<string, unknown>) => Promise<OpResult<{ object_uid: string; file: string; fingerprint: string; frontmatter: Record<string, unknown>; body: string }>>
  updateIntentObject: (args: Record<string, unknown>) => Promise<OpResult<{ object_uid: string; file: string; fingerprint: string; status: string; transition: string }>>
  listIntentObjects: (args: Record<string, unknown>) => Promise<OpResult<{ items: IntentListItem[]; all_uids?: string[]; total: number; complete: boolean; invalid: Array<{ file: string; reason: string }> }>>
  listOtherBranchIntents: (args?: { projectRoot?: string; currentUids?: string[] }) => Promise<OtherBranchIntentItem[]>
}

interface SignatureChannelModule {
  authoritativeSignature: (opts: { provider: string; model: string }) => unknown
}

async function importRootLib<T>(fileName: string): Promise<T> {
  const url = pathToFileURL(path.join(LDVH_ROOT, 'lib', fileName)).href
  return (await import(url)) as T
}

export async function getDataPathResolver(): Promise<(...segments: string[]) => string> {
  const mod = await importRootLib<DataPathsModule>('data-paths.js')
  return mod.createDataPathResolver()
}

export async function loadPitfallStats(projectId: string): Promise<PitfallStatsPayload> {
  const dataPath = await getDataPathResolver()
  const mod = await importRootLib<PitfallStatsModule>('pitfall-stats.js')
  return mod.readPitfallStats({ dataPath, projectId })
}

export async function loadIntentModules(): Promise<{
  dataPath: (...segments: string[]) => string
  inbox: IntentInboxModule
  writer: IntentWriterModule
  authoritativeSignature: SignatureChannelModule['authoritativeSignature']
}> {
  const [dataPath, inbox, writer, sig] = await Promise.all([
    getDataPathResolver(),
    importRootLib<IntentInboxModule>('intent-inbox.js'),
    importRootLib<IntentWriterModule>('intent-writer.js'),
    importRootLib<SignatureChannelModule>('signature-channel.js'),
  ])
  return { dataPath, inbox, writer, authoritativeSignature: sig.authoritativeSignature }
}
