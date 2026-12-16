export const SUMMARY_TEXT_FIELDS = [
  'description', 'source', 'context', 'consequences', 'success_criteria', 'constraints',
  'rationale', 'observation', 'analysis', 'mitigation', 'resolution', 'decision',
  'symptoms', 'trigger_conditions', 'root_cause', 'avoidance', 'applicability',
  'governance_scope', 'notes',
  'user_intent', 'conclusion', 'report_body',
  'reason',
  'scope', 'summary', 'details', 'outcome', 'next_steps',
  'lessons', 'background', 'motivation',
];

export const CHECKLIST_COMPAT_FIELDS = [
  'success_criteria', 'constraints', 'verification',
  'trigger_conditions', 'avoidance', 'next_steps',
];

export const EVIDENCE_FIELDS = ['verification', 'evidence'];

export const REFERENCE_FIELDS: string[] = [];

export const DOC_LINK_FIELDS = ['urls'];

export const PATH_TEXT_FIELDS = ['project_path', 'ldvh_base_path', 'docs_path', 'rules_path', 'skills_path'];

export const COLLAPSIBLE_FIELDS = ['urls'];

export function getPreviewableDocPath(value: string) {
  const trimmed = value.trim();
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) return trimmed;

  const markdownPath = trimmed.match(/^((?:docs|specs|web\/docs)\/.+?\.(?:md|mdx))(?:\s.*)?$/i);
  return markdownPath?.[1] || trimmed;
}

export function isPreviewableDocPath(value: string) {
  const docPath = getPreviewableDocPath(value);
  return docPath.startsWith('http://') || docPath.startsWith('https://') || /^(docs\/|specs\/|web\/docs\/)/.test(docPath);
}

export function isAffectedDocPath(value: string) {
  return /\.(md|mdx)$/i.test(value) && /^(docs\/|specs\/|web\/docs\/)/.test(value);
}

export function isPreviewablePathForField(_fieldKey: string, value: string) {
  return isPreviewableDocPath(value);
}

export function hasChecklist(value: string) {
  return /^\s*- \[[ xX]\]/m.test(value);
}

const OBJECT_REF_PATTERN = /^(pitfall|intent|norm)-(?:[0-9a-f]{8}(?:-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?|\d+|[0-7][0-9A-HJKMNP-TV-Z]{25})$/i;

export function parseObjectRefType(refId: string): 'pitfall' | 'intent' | 'norm' | null {
  const match = OBJECT_REF_PATTERN.exec(String(refId ?? '').trim());
  return match ? (match[1].toLowerCase() as 'pitfall' | 'intent' | 'norm') : null;
}

export function isObjectRef(refId: string) {
  return parseObjectRefType(refId) !== null;
}
