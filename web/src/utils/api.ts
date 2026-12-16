import type { FactCarrier, FactReadStatus } from '@/utils/factReadMeta';
import type { GateCorrelation, GateCorrelationFields } from '@/shared/gateCorrelation';
const API_BASE = `${import.meta.env?.BASE_URL ?? '/'}api`;
const inFlightRequests = new Map<string, Promise<unknown>>();

let currentProjectId = '';
let currentWorktreePath = '';
export function setCurrentProjectScope(projectId: string, worktreePath: string): void {
  currentProjectId = projectId || '';
  currentWorktreePath = worktreePath || '';
}

function withProjectScope(url: string): string {
  const [pathname, rawQuery = ''] = url.split('?', 2);
  const search = new URLSearchParams(rawQuery);
  if (currentProjectId && !search.has('projectId')) search.set('projectId', currentProjectId);
  if (currentWorktreePath && !search.has('worktreePath')) search.set('worktreePath', currentWorktreePath);
  const query = search.toString();
  return `${pathname}${query ? `?${query}` : ''}`;
}

export interface ObjectItem {
  id: string;
  type: string;
  title: string;
  title_en?: string;
  title_zh?: string;
  status: string;
  has_result_draft?: boolean;
  pre_audit_passed?: boolean;
  path: string;
  created?: string;
  updated: string;
  priority?: string;
  paths?: string[];
  symbols?: string[];
  hit_count?: number;
  last_hit_at?: string | null;
  dead_paths?: boolean;
  independentSubagentUnavailable?: boolean;
  decision?: string;
  trigger_signal?: string;
  retirement_reason?: string;
  retired_at?: string;
  superseded_by?: string;
  when_to_read?: string;
  direction_key?: string;
  order?: number;
  parent_goal?: string;
  criterion?: string;
  criterion_kind?: string;
  alignment?: string;
  evolution?: Array<Record<string, unknown>>;
  question?: string;
  scope_boundary?: string;
  purpose?: string;
  disposition?: string;
  factAssociations?: FactCardAssociation[];
  factRefs?: FactCardAssociation[];
  factRefSources?: FactRefSource[];
  object_uid?: string;
  object_id?: string;
  fact_type_key?: string;
  canonical_path?: string;
  absolute_path?: string;
  carrier?: FactCarrier;
  read_status?: FactReadStatus;
  yaml_source?: string;
  field_issues?: FieldIssue[];
  unparsed_structures?: UnparsedStructure[];
  read_issues?: Array<Record<string, unknown>>;
  created_at?: string;
  updated_at?: string;
  change_log?: unknown;
  disposition_summary?: string;
  relations?: Array<Record<string, unknown>>;
  report_form?: 'research' | 'summary' | 'reference';
  report_kind?: 'external_research' | 'internal_audit' | 'technical_assessment' | 'comparison';
  input_refs?: Array<Record<string, unknown>>;
  sourceBranch?: string;
  mainWorktreeDiffers?: boolean;
  research_intent?: string;
  research_question?: string;
  research_purpose?: string;
  stopping_reason?: string;
  abstract?: string;
  recommendation_summary?: string;
  summary?: string;
  conclusion?: string;
  urls?: Array<string | UrlItem>;
  report_body?: string;
  symptoms?: string;
  trigger_conditions?: string;
  scope_of_impact?: string;
  resolution?: string;
  avoidance?: string;
  validation_summary?: string;
  applicability?: string;
}

export interface FactRefSource {
  objectUid: string;
  available: boolean;
  resolvedTarget?: {
    governedProjectId: string;
    factTypeKey: string;
    objectId: string;
  };
  title?: string;
  title_en?: string;
  title_zh?: string;
  status?: string;
}

export type FactCardAssociationTarget =
  | {
    objectUid: string;
  }
  | {
    governedProjectId: string;
    factTypeKey: string;
    objectId: string;
  }
  | {
    commit: string;
  };

export interface FactCardAssociation {
  relationKey?: string;
  target: FactCardAssociationTarget;
  resolvedTarget?: {
    governedProjectId: string;
    factTypeKey: string;
    objectId: string;
  };
  title?: string;
  title_en?: string;
  title_zh?: string;
  status?: string;

  available: boolean;
}

export interface UrlItem {
  ref: string;
  title?: string;
  summary?: string;
}

export interface ObjectStatusOption {
  status: string;
  count: number;
}

export type FactCoverageStatus = 'complete' | 'partial' | 'unavailable' | 'type_not_integrated';

export interface FactListProblem {
  code?: string;
  message?: string;
  path?: string;
  error?: string;
  object_ref?: {
    governed_project_id?: string;
    fact_type_key?: string;
    object_id?: string;
  };
  read_status?: string;
}

export interface FieldIssue {
  path: string;
  reason: 'missing' | 'type_mismatch' | 'identity_mismatch';
  expected: string;
  raw_value?: unknown;
}

export interface UnparsedStructure {
  path: string;
  reason: string;
  raw_value?: unknown;
}

export interface ObjectDetail<TData extends Record<string, unknown> = Record<string, unknown>> {
  ok: boolean;
  action: string;
  target: string;
  summary: { id: string; type: string; status?: string; read_status?: FactReadStatus };
  data: TData;
}

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const fullUrl = `${API_BASE}${withProjectScope(url)}`;
  const cacheKey = init ? `${init.method ?? 'GET'} ${fullUrl}` : fullUrl;
  const existing = !init || init.method === undefined || init.method === 'GET' ? inFlightRequests.get(cacheKey) : undefined;
  if (existing) return existing as Promise<T>;

  const promise = fetch(fullUrl, init)
    .then(async (res) => {
      const body = await res.json().catch(() => null) as Record<string, unknown> | null;
      if (!res.ok) {
        const message = typeof body?.error === 'string' && body.error.trim()
          ? body.error
          : `API error: ${res.status} ${res.statusText}`;
        const code = typeof body?.exitCode === 'string' ? body.exitCode : undefined;
        throw new ApiRequestError(res.status, message, code);
      }
      return body as T;
    })
    .finally(() => {
      inFlightRequests.delete(cacheKey);
    });

  if (!init || init.method === undefined || init.method === 'GET') inFlightRequests.set(cacheKey, promise);
  return promise;
}


export type CognitionRecentActivityWindow = '1d' | '3d' | '7d';
export type CognitionRecentActivityKind = 'created' | 'updated';

export interface CognitionRecentActivityItem {
  id: string;
  object_uid?: string;
  type: string;
  title: string;
  title_en?: string;
  title_zh?: string;
  activity: CognitionRecentActivityKind;
  occurredAt: string;
  signature?: CommitSignature;
  activityCount: number;
  relativeTime: string;
  typeColor: string;
  priority?: string;
  status?: string;
  pre_audit_passed?: boolean;
  read_status: string;
  field_issues?: FieldIssue[];
  unparsed_structures?: UnparsedStructure[];
}

export interface CognitionRecentActivityAttributionUsage {
  value: string;
  count: number;
}

export interface CognitionIntentHealthItem {
  type: 'intent';
  id: string;
  object_uid?: string;
  title: string;
  title_en?: string;
  title_zh?: string;
  priority?: string;
  updatedAt: string;
  signature?: CommitSignature;
  activityCount: number;
  silentDays: number;
  typeColor: string;
  read_status: string;
  field_issues?: FieldIssue[];
  unparsed_structures?: UnparsedStructure[];
}

export interface CognitionIntentHealth {
  total: number;
  openTotal: number;
  terminalTotal: number;
  terminalByStatus: { implemented: number; discarded: number };
  openByPriority: Record<string, number>;
  openItems: CognitionIntentHealthItem[];
}

export interface CognitionIssue {
  section: string;
  code: string;
  message: string;
  object_ref?: string;
}

export interface CognitionData {
  generatedAt: string;
  scope: { governedProjectId: string };
  recentActivity: {
    window: CognitionRecentActivityWindow;
    windowStart: string;
    items: CognitionRecentActivityItem[];
    total: number;
    eventTotal: number;
    modelUsage: CognitionRecentActivityAttributionUsage[];
    environmentUsage: CognitionRecentActivityAttributionUsage[];
  };
  intentHealth?: CognitionIntentHealth;
  issues?: CognitionIssue[];
}

export interface CognitionGoalData {
  ok: boolean;
  goal?: {
    goal_key: string;
    title: string;
    status: string;
    statement: string;
    created_at?: string;
    change_log?: unknown;
    canonical_path?: string;
    yaml_source?: string;
    carrier?: FactCarrier;
    read_status?: FactReadStatus;
    field_issues?: FieldIssue[];
    unparsed_structures?: UnparsedStructure[];
    read_issues?: Array<Record<string, unknown>>;
  };
  error?: string;
  code?: string;
}

export async function fetchCognitionGoal(): Promise<CognitionGoalData> {
  return request<CognitionGoalData>(`/objects/goal`);
}

export interface IntentInboxDraft {
  draft_id: string;
  title: string;
  priority?: string;
  paths: string[];
  body: string;
  status: string;
  source_conversation: string | null;
  created_at: string;
}

export interface IntentBoardItem {
  object_uid: string;
  fact_type_key: string;
  file: string;
  fingerprint: string;
  title: string;
  status: 'active' | 'parked' | 'idea' | 'done' | 'dropped' | string;
  raw_status?: string;
  priority?: string;
  paths?: string[];
  created_at: string;
}

export interface OtherBranchIntentItem {
  object_uid: string;
  title: string;
  status: string;
  priority?: string;
  paths?: string[];
  created_at: string;
  branch_badge: string;
  file: string;
}

export interface IntentBoardData {
  ok: boolean;
  project: { id: string; path: string };
  items: IntentBoardItem[];
  inbox: IntentInboxDraft[];
  otherBranches: OtherBranchIntentItem[];
  counts: {
    active: number;
    parked: number;
    idea: number;
    done: number;
    dropped: number;
    inbox: number;
    otherBranches: number;
  };
  invalid?: Array<{ file: string; reason: string }>;
}

export async function fetchIntentBoard(includeTerminal = false): Promise<IntentBoardData> {
  const qs = includeTerminal ? '?status=all' : '';
  return request<IntentBoardData>(`/intents/board${qs}`);
}

export async function promoteInboxDraft(
  draftId: string,
  payload: { status?: 'active' | 'parked' | 'idea'; priority?: string; title?: string; paths?: string[]; body?: string } = {},
): Promise<{ ok: boolean; intent: { object_uid: string; file: string; status: string } }> {
  return request(`/intents/inbox/${encodeURIComponent(draftId)}/promote`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function dismissInboxDraft(draftId: string): Promise<{ ok: boolean }> {
  return request(`/intents/inbox/${encodeURIComponent(draftId)}/dismiss`, {
    method: 'POST',
  });
}

export async function updateIntentBoardStatus(
  uid: string,
  status: 'active' | 'parked' | 'idea' | 'done' | 'dropped',
  disposition?: string,
): Promise<{ ok: boolean; intent: { object_uid: string; status: string } }> {
  return request(`/intents/${encodeURIComponent(uid)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status, ...(disposition ? { disposition } : {}) }),
  });
}

export async function fetchObjects(
  type: string,
  status?: string,
  lifecycle?: string,
  priority?: string,
  form?: string,
): Promise<{
  ok: boolean;
  summary: { count: number; coverage_status?: FactCoverageStatus };
  data: {
    items: ObjectItem[];
    coverage_status?: FactCoverageStatus;
    observed_at?: string;
    collection_issues?: FactListProblem[];
    statusOptions?: ObjectStatusOption[];
    formOptions?: ObjectStatusOption[];
    formTotal?: number;
    priorityOptions?: ObjectStatusOption[];
    priorityTotal?: number;
    statusTotal?: number;
    statusDisplayTotal?: number;
  };
}> {
  const params = new URLSearchParams();
  if (status) params.set('status', status);
  if (lifecycle) params.set('lifecycle', lifecycle);
  if (priority) params.set('priority', priority);
  if (form) params.set('form', form);
  const qs = params.toString();
  return request(`/objects/${type}${qs ? `?${qs}` : ''}`);
}

export async function fetchObjectDetail<TData extends Record<string, unknown> = Record<string, unknown>>(
  type: string,
  id: string,
): Promise<ObjectDetail<TData>> {
  return request<ObjectDetail<TData>>(`/objects/${type}/${encodeURIComponent(id)}`);
}


export interface ChangelogEntry {
  hash: string;
  shortHash: string;
  author: string;
  date: string;
  message: string;
  body: string;
  category: string;
  scope: string;
  description: string;
  isBreaking: boolean;
  relativeTime: string;
  pushStatus: GitPushStatus;
  signature?: CommitSignature;
}

export type GitPushStatus = 'pushed' | 'unpushed' | 'incoming' | 'unknown';

export interface CommitSignature {
  productName?: string;
  modelName?: string;
  provider?: string;
  model?: string;
}

export interface CommitDetailPanelData {
  entry: ChangelogEntry;
  stat: string;
}

export async function fetchChangelog(count?: number, locale?: string): Promise<ChangelogEntry[]> {
  const params = new URLSearchParams();
  if (count) params.set('count', String(count));
  if (locale) params.set('locale', locale);
  const qs = params.toString();
  return request<ChangelogEntry[]>(`/changelog${qs ? `?${qs}` : ''}`);
}

export async function fetchCommitDetail(
  hash: string,
  locale?: string,
): Promise<{ hash: string; stat: string; body: string; entry?: ChangelogEntry }> {
  const params = new URLSearchParams();
  if (locale) params.set('locale', locale);
  const qs = params.toString();
  return request<{ hash: string; stat: string; body: string; entry?: ChangelogEntry }>(`/changelog/${hash}${qs ? `?${qs}` : ''}`);
}

export interface DocContent {
  path: string;
  content: string;
  truncated: boolean;
}

export async function fetchDocContent(docPath: string): Promise<DocContent> {
  return request<DocContent>(`/docs?path=${encodeURIComponent(docPath)}`);
}

export interface GovernedProject {
  id: string;
  name: string;
  description: string;
  path: string;
  color?: string;
  docsPath: string;
  ldvhBasePath: string;
  worktrees: ProjectWorktree[];
}

export interface ProjectWorktree {
  path: string;
  branch?: string;
  head?: string;
  isMain: boolean;
  status?: WorkspaceWorktreeStatusSummary;
}

export interface ProjectFilesProjectsData {
  ok: boolean;
  workspaceRoot: string;
  defaultProjectId: string;
  projects: GovernedProject[];
}

export interface ProjectFileEntry {
  name: string;
  path: string;
  absolutePath: string;
  type: 'directory' | 'file';
  kind: 'directory' | 'markdown' | 'yaml' | 'svg' | 'text' | 'binary';
  size: number;
  updated: string;
}

export interface ProjectFileEntriesData {
  ok: boolean;
  project: GovernedProject;
  dir: string;
  parent: string;
  showHidden: boolean;
  truncated: boolean;
  entries: ProjectFileEntry[];
}

export interface ProjectFileContentData {
  ok: boolean;
  project: GovernedProject;
  path: string;
  absolutePath: string;
  kind: 'markdown' | 'yaml' | 'svg' | 'text' | 'binary';
  size: number;
  content: string;
  truncated: boolean;
}

export interface ProjectGitStatusEntry {
  projectId: string;
  status: string;
  path: string;
  absolutePath: string;
  staged: boolean;
  unstaged: boolean;
}

export interface ProjectGitStatusData {
  ok: boolean;
  entries: ProjectGitStatusEntry[];
}

export interface ProjectGitDiffData {
  ok: boolean;
  project: GovernedProject;
  hash?: string;
  path: string;
  absolutePath: string;
  status: string;
  diff: string;
}

export interface ProjectGitCommitEntry {
  hash: string;
  shortHash: string;
  parents: string[];
  author: string;
  date: string;
  message: string;
  body: string;
  category: string;
  scope: string;
  description: string;
  isBreaking: boolean;
  pushStatus: GitPushStatus;
  isMerge: boolean;
}

export interface ProjectGitCommitFile {
  status: string;
  path: string;
  absolutePath: string;
}

export interface ProjectGitCommitDetail extends ProjectGitCommitEntry {
  files: ProjectGitCommitFile[];
}

export interface ProjectGitCommitsData {
  ok: boolean;
  project: GovernedProject;
  entries: ProjectGitCommitEntry[];
}

export interface ProjectGitCommitDetailData {
  ok: boolean;
  project: GovernedProject;
  commit: ProjectGitCommitDetail;
}

export async function fetchProjectFilesProjects(): Promise<ProjectFilesProjectsData> {
  return request<ProjectFilesProjectsData>('/project-files/projects');
}

export interface GovernedProjectSetting { id: string; path: string; name?: string; color?: string }
export interface GovernedProjectsSettingsData {
  ok: boolean;
  workspaceRoot: string;
  configPath: string;
  fingerprint: string;
  defaultProjectId: string;
  hasExplicitDefault: boolean;
  projects: GovernedProjectSetting[];
}

export interface WorkspaceWorktreeStatusSummary {
  staged: number;
  unstaged: number;
  untracked: number;
  conflicted: number;
}

export interface WorkspaceWorktree {
  path: string;
  branch?: string;
  head?: string;
  isMain: boolean;
  status?: WorkspaceWorktreeStatusSummary;
  registeredProjectId?: string;
  governedProjectId?: string;
}

export interface WorkspaceWorktreesData {
  ok: boolean;
  workspaceRoot: string;
  items: WorkspaceWorktree[];
}

export async function fetchGovernedProjectsSettings(): Promise<GovernedProjectsSettingsData> {
  return request<GovernedProjectsSettingsData>('/settings/governed-projects');
}

export async function fetchWorkspaceWorktrees(): Promise<WorkspaceWorktreesData> {
  return request<WorkspaceWorktreesData>('/settings/workspace-worktrees');
}

export async function verifyGovernedProjectsSettings(): Promise<void> {
  await request<{ ok: true }>('/settings/governed-projects/verify', { method: 'POST' });
}

export async function saveGovernedProjectsSettings(
  projects: GovernedProjectSetting[],
  expectedFingerprint: string,
  defaultProjectId: string,
): Promise<GovernedProjectsSettingsData> {
  return request<GovernedProjectsSettingsData>('/settings/governed-projects', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projects, expectedFingerprint, defaultProjectId }),
  });
}

export async function fetchProjectFileEntries(projectId: string, dir = '', showHidden = false): Promise<ProjectFileEntriesData> {
  const params = new URLSearchParams({ projectId });
  if (dir) params.set('dir', dir);
  if (showHidden) params.set('showHidden', 'true');
  return request<ProjectFileEntriesData>(`/project-files/entries?${params.toString()}`);
}

export async function fetchProjectFileContent(projectId: string, filePath: string, showHidden = false): Promise<ProjectFileContentData> {
  const params = new URLSearchParams({ projectId, path: filePath });
  if (showHidden) params.set('showHidden', 'true');
  return request<ProjectFileContentData>(`/project-files/content?${params.toString()}`);
}

export async function fetchProjectGitStatus(projectId?: string): Promise<ProjectGitStatusData> {
  const params = new URLSearchParams();
  if (projectId) params.set('projectId', projectId);
  const qs = params.toString();
  return request<ProjectGitStatusData>(`/project-files/git/status${qs ? `?${qs}` : ''}`);
}

export async function fetchProjectWorktreeGitStatus(
  projectId: string,
  worktreePath: string,
): Promise<ProjectGitStatusData> {
  const params = new URLSearchParams({ projectId, worktreePath });
  return request<ProjectGitStatusData>(`/project-files/git/status?${params.toString()}`);
}

export async function fetchProjectGitDiff(projectId: string, filePath: string, status: string): Promise<ProjectGitDiffData> {
  const params = new URLSearchParams({ projectId, path: filePath, status });
  return request<ProjectGitDiffData>(`/project-files/git/diff?${params.toString()}`);
}

export async function fetchProjectGitCommits(projectId: string, count = 50): Promise<ProjectGitCommitsData> {
  const params = new URLSearchParams({ projectId, count: String(count) });
  return request<ProjectGitCommitsData>(`/project-files/git/commits?${params.toString()}`);
}

export async function fetchProjectGitCommitDetail(projectId: string, hash: string): Promise<ProjectGitCommitDetailData> {
  const params = new URLSearchParams({ projectId });
  return request<ProjectGitCommitDetailData>(`/project-files/git/commit/${encodeURIComponent(hash)}?${params.toString()}`);
}

export async function fetchProjectGitCommitFileDiff(projectId: string, hash: string, filePath: string): Promise<ProjectGitDiffData> {
  const params = new URLSearchParams({ projectId, path: filePath });
  return request<ProjectGitDiffData>(`/project-files/git/commit/${encodeURIComponent(hash)}/diff?${params.toString()}`);
}

export async function setProjectColor(projectId: string, color: string | null): Promise<GovernedProjectsSettingsData> {
  return request<GovernedProjectsSettingsData>('/settings/governed-projects/color', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId, color }),
  });
}


export type GateEventSeverity = 'ok' | 'pending' | 'error';

export interface DiagnosticsScope {
  workspaceRoot?: string;
  sessionDir?: string;
  sessionDirExists?: boolean;
  sessionsScanned?: number;
  zstdAvailable?: boolean;
  limits?: string[];
  cachedAt?: string;
  projectScope?: 'all' | 'current';
  sourceFilter?: string;
  activeProjectId?: string | null;
  totalUnfiltered?: number;
}

export interface GateSourceRow {
  source: string;
  calls: number;
  completed: number;
  pending: number;
  errors: number;
  failed: number;
}

export interface GateToolRow {
  tool: string;
  calls: number;
  completed: number;
  pending: number;
  errors: number;
  failed: number;
  sources: string[];
}

export interface GateFailureRow extends GateCorrelationFields {
  tool: string;
  status: string;
  codes?: string[];
  detail?: string;
  sessionId?: string;
  at?: string | null;
  source?: string;
  cwd?: string;
  projectName?: string;
  durationMs?: number;
  category?: string;
  severity?: GateEventSeverity;
}

export interface GateReport {
  ok: boolean;
  generatedAt: string;
  scope: DiagnosticsScope;
  totals: {
    calls: number;
    completed: number;
    failed: number;
    pending: number;
    errors: number;
  };
  bySource: GateSourceRow[];
  byStatus: { status: string; count: number; severity?: GateEventSeverity }[];
  byTool: GateToolRow[];
  byCategory: { category: string; count: number; severity?: 'pending' | 'error' }[];
  byCode: { code: string; count: number }[];
  recentFailures: GateFailureRow[];
  recentEvents?: GateFailureRow[];
}

export async function fetchGateReport(params?: {
  projectScope?: 'all' | 'current';
  source?: string;
  correlation?: GateCorrelation | null;
}): Promise<GateReport> {
  const search = new URLSearchParams();
  if (params?.projectScope) search.set('projectScope', params.projectScope);
  if (params?.source && params.source !== 'all') search.set('source', params.source);
  if (params?.correlation) {
    search.set('relationField', params.correlation.field);
    search.set('relationId', params.correlation.value);
  }
  const query = search.toString();
  return request<GateReport>(`/diagnostics/gate${query ? `?${query}` : ''}`);
}

export async function clearGateDiagnostics(): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>('/diagnostics/gate/clear', { method: 'POST' });
}
